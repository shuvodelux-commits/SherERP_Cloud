// M13-DB1 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 6 active V2 Owner DB leaf/settings/customer modules under src/db/.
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
import * as dhakaDateTs from '../src/db/m03-owner-dhaka-date.ts';
import * as recordIdTs from '../src/db/m03-owner-record-id.ts';
import * as sqlAuthTs from '../src/db/m03-owner-sql-auth.ts';
import * as writeGrantTs from '../src/db/shop-owner-write-grant.ts';
import * as settingsTs from '../src/db/m03-owner-settings.ts';
import * as customerTs from '../src/db/m03-owner-customer.ts';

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

test('M13-DB1 RED/GREEN: tsconfig.json includes all 6 DB1 Owner DB modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/db/m03-owner-dhaka-date.ts',
    'src/db/m03-owner-record-id.ts',
    'src/db/m03-owner-sql-auth.ts',
    'src/db/shop-owner-write-grant.ts',
    'src/db/m03-owner-settings.ts',
    'src/db/m03-owner-customer.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-DB1 RED/GREEN: all 6 DB1 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    ['src/db/m03-owner-dhaka-date', dhakaDateTs, ['dhakaStampIso', 'dhakaTodayIso']],
    ['src/db/m03-owner-record-id', recordIdTs, ['nextOwnerRecordId', 'nextOwnerRecordSuffix']],
    ['src/db/m03-owner-sql-auth', sqlAuthTs, ['OWNER_WRITE_AUTH_SQL', 'STAFF_WRITE_AUTH_SQL', 'resolveOwnerOrStaffAuthContext']],
    ['src/db/shop-owner-write-grant', writeGrantTs, ['fenceOwnerWriteGrant', 'publishOwnerWriteGrant', 'withdrawOwnerWriteGrant']],
    [
      'src/db/m03-owner-settings',
      settingsTs,
      [
        'BUSINESS_PROFILE_V1_KEY',
        'DASHBOARD_LAYOUT_V1_KEY',
        'INVOICE_DESIGN_V2_KEY',
        'isPremiumHisabiqInvoiceDesign',
        'normalizeHisabiqBusinessProfileV1',
        'normalizeHisabiqDashboardLayoutV1',
        'normalizeHisabiqInvoiceDesignV2',
        'readOwnerInvoiceDesignBootstrap',
        'readOwnerSettingsBootstrap',
        'removeOwnerInvoiceLogo',
        'saveOwnerBusinessProfileV1',
        'saveOwnerDashboardLayoutV1',
        'saveOwnerInvoiceDesignV2',
        'updateOwnerSettings',
        'uploadOwnerInvoiceLogo',
      ],
    ],
    ['src/db/m03-owner-customer', customerTs, ['createOwnerCustomer', 'readOwnerCustomerBootstrap', 'readOwnerPosCustomers']],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-DB1 RED/GREEN: all 6 migrated DB1 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. m03-owner-dhaka-date.ts (UTC 2026-12-21T20:30:00Z => Asia/Dhaka 2026-12-22T02:30:00)
  const sampleMs = Date.UTC(2026, 11, 21, 20, 30, 0);
  assert.equal(dhakaDateTs.dhakaTodayIso(sampleMs), '2026-12-22');
  assert.equal(dhakaDateTs.dhakaStampIso(sampleMs), '2026-12-22T02:30:00');

  // 2. m03-owner-record-id.ts
  const suffix = recordIdTs.nextOwnerRecordSuffix(sampleMs);
  assert.match(suffix, /^[0-9]{16}$/);
  assert.match(recordIdTs.nextOwnerRecordId('INV-', sampleMs), /^INV-[0-9]{16}$/);

  // 3. m03-owner-sql-auth.ts
  assert.match(sqlAuthTs.OWNER_WRITE_AUTH_SQL, /shop_owner_write_grant/);
  assert.match(sqlAuthTs.STAFF_WRITE_AUTH_SQL, /owner_staff_sessions/);
  assert.equal(await sqlAuthTs.resolveOwnerOrStaffAuthContext(null, 'a'.repeat(64)), null);
  assert.equal(
    await sqlAuthTs.resolveOwnerOrStaffAuthContext(
      { shopDb: { batch: async () => [] }, shopId: 's1', databaseId: 'd1', databaseMarker: 'm1' },
      'short-token',
    ),
    null,
  );

  // 4. shop-owner-write-grant.ts
  const dummyScope = { shopId: 's1', databaseId: 'd1', databaseMarker: 'm1' };
  await assert.rejects(
    () => writeGrantTs.publishOwnerWriteGrant(null, dummyScope, 'bad', 0, 0),
    /Invalid Owner write grant/,
  );
  assert.equal(await writeGrantTs.withdrawOwnerWriteGrant(null, dummyScope, 'bad'), false);
  assert.equal(await writeGrantTs.fenceOwnerWriteGrant(null, dummyScope, 'not-hex', 1), false);

  // 5. m03-owner-settings.ts
  assert.equal(settingsTs.INVOICE_DESIGN_V2_KEY, 'HisabIQ Invoice Design v2');
  assert.equal(settingsTs.DASHBOARD_LAYOUT_V1_KEY, 'HisabIQ Dashboard Layout v1');
  assert.equal(settingsTs.normalizeHisabiqInvoiceDesignV2(null).ok, false);
  assert.equal(settingsTs.normalizeHisabiqDashboardLayoutV1([]).ok, false);
  assert.equal(
    settingsTs.isPremiumHisabiqInvoiceDesign({ design: 'standard', paper: 'a4', accent: '#0d7c74' }),
    false,
  );
  assert.equal(
    settingsTs.isPremiumHisabiqInvoiceDesign({ design: 'modern', paper: 'a4', accent: '#0d7c74' }),
    true,
  );
  assert.equal(
    (await settingsTs.uploadOwnerInvoiceLogo(null, { token: 'a'.repeat(64), base64: 'AA==', mimeType: 'image/svg+xml' })).status,
    'invalid',
  );
  assert.deepEqual(await settingsTs.removeOwnerInvoiceLogo(null, { token: 'bad' }), { status: 'denied' });

  // 6. m03-owner-customer.ts
  assert.deepEqual(await customerTs.createOwnerCustomer(null, { token: 'a'.repeat(64), ownerSubject: 'sub', input: null }), { status: 'invalid' });
  assert.deepEqual(
    await customerTs.createOwnerCustomer(null, {
      token: 'a'.repeat(64),
      ownerSubject: 'sub',
      input: {
        operationId: '11111111-1111-4111-8111-111111111111',
        name: 'Test Customer',
        phone: '01711000000',
      },
    }),
    { status: 'denied' },
  );
});

test('M13-DB1 RED/GREEN (M13-F02, M13-F06 & M13-DB-F01): 70+ backend .ts files pass Node 22 strip + GAS audit, and Run2 D1 audit covers all 6 src/db/*.ts files', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 70, `Expected at least 70 migrated backend .ts files, found ${tsFiles.length}`);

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

  // Verify M13-DB0 Run2 D1 terminal await-safety audit covers all 6 newly migrated src/db/*.ts files
  const privateSources = await readM03PrivateRuntimeSources();
  for (const relPath of [
    'src/db/m03-owner-dhaka-date.ts',
    'src/db/m03-owner-record-id.ts',
    'src/db/m03-owner-sql-auth.ts',
    'src/db/shop-owner-write-grant.ts',
    'src/db/m03-owner-settings.ts',
    'src/db/m03-owner-customer.ts',
  ]) {
    assert.ok(Object.hasOwn(privateSources, relPath), `Run2 audit must include ${relPath}`);
  }
  const run2Audit = auditM03PrivateD1Terminals(privateSources);
  assert.equal(run2Audit.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(run2Audit.violations, 0);
});
