// M13-MOD1 RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 5 M03 support & cash-session lifecycle modules under src/modules/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as supportReadGrantsTs from '../src/modules/m03-local-support-read-grants.ts';
import * as supportShopDiagnosticsTs from '../src/modules/m03-local-support-shop-diagnostics.ts';
import * as supportHttpContractTs from '../src/modules/m03-local-support-http-contract.ts';
import * as supportWriteAuthorityTs from '../src/modules/m03-support-write-authority.ts';
import * as localCashSessionTs from '../src/modules/m03-local-cash-session-lifecycle.ts';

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

test('M13-MOD1 RED/GREEN: tsconfig.json includes all 5 M03 support & cash-session modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/modules/m03-local-support-read-grants.ts',
    'src/modules/m03-local-support-shop-diagnostics.ts',
    'src/modules/m03-local-support-http-contract.ts',
    'src/modules/m03-support-write-authority.ts',
    'src/modules/m03-local-cash-session-lifecycle.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-MOD1 RED/GREEN: all 5 MOD1 modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    [
      'src/modules/m03-local-support-read-grants',
      supportReadGrantsTs,
      [
        'LOCAL_SUPPORT_READ_DDL',
        'authorizeLocalSupportRead',
        'issueLocalSupportReadGrant',
        'revokeLocalSupportReadGrant',
      ],
    ],
    [
      'src/modules/m03-local-support-shop-diagnostics',
      supportShopDiagnosticsTs,
      ['inspectLocalSupportShop'],
    ],
    [
      'src/modules/m03-local-support-http-contract',
      supportHttpContractTs,
      ['handleLocalSupportHttpRequest'],
    ],
    [
      'src/modules/m03-support-write-authority',
      supportWriteAuthorityTs,
      ['authorizeSupportWriteIntent', 'requestSupportEditGrant'],
    ],
    [
      'src/modules/m03-local-cash-session-lifecycle',
      localCashSessionTs,
      ['createM03LocalCashSession'],
    ],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-MOD1 RED/GREEN: all 5 migrated MOD1 .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  const validUuid = '11111111-1111-4111-8111-111111111111';

  // 1. m03-local-support-read-grants.ts
  assert.ok(Array.isArray(supportReadGrantsTs.LOCAL_SUPPORT_READ_DDL));
  assert.equal(supportReadGrantsTs.LOCAL_SUPPORT_READ_DDL.length, 9);
  assert.deepEqual(
    await supportReadGrantsTs.issueLocalSupportReadGrant(null, null, {
      operationId: 'bad-id',
      reason: 'short',
      sessionToken: 'bad',
    }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await supportReadGrantsTs.issueLocalSupportReadGrant(null, null, {
      operationId: validUuid,
      reason: 'Valid support diagnostics reason',
      sessionToken: 'a'.repeat(64),
    }),
    { status: 'denied' },
  );
  assert.deepEqual(
    await supportReadGrantsTs.authorizeLocalSupportRead(null, null, { eventId: 'bad-id' }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await supportReadGrantsTs.revokeLocalSupportReadGrant(null, null, { operationId: validUuid }),
    { status: 'denied' },
  );

  // 2. m03-local-support-shop-diagnostics.ts
  assert.deepEqual(
    await supportShopDiagnosticsTs.inspectLocalSupportShop(null, null, { eventId: 'bad-id' }),
    { status: 'invalid' },
  );
  assert.deepEqual(
    await supportShopDiagnosticsTs.inspectLocalSupportShop(null, null, { eventId: validUuid }),
    { status: 'denied' },
  );

  // 3. m03-local-support-http-contract.ts
  const resOff = await supportHttpContractTs.handleLocalSupportHttpRequest(
    new Request('https://support.example.test/__m03_support_local__/start', { method: 'POST' }),
    {},
  );
  assert.equal(resOff.status, 404);
  const resBadOrigin = await supportHttpContractTs.handleLocalSupportHttpRequest(
    new Request('https://support.example.test/__m03_support_local__/start', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.test' },
    }),
    { SUPPORT_TEST_MODE_ENABLED: true, SUPPORT_TEST_ORIGIN: 'https://support.example.test' },
  );
  assert.equal(resBadOrigin.status, 403);

  // 4. m03-support-write-authority.ts
  assert.equal(
    await supportWriteAuthorityTs.requestSupportEditGrant({}, {
      readGrantOperationId: validUuid,
      writeGrantOperationId: validUuid,
      scope: 'products',
      reason: 'Valid support edit reason',
      otpCode: '123456',
      sessionToken: 'a'.repeat(64),
    }),
    null,
  );
  assert.deepEqual(
    await supportWriteAuthorityTs.authorizeSupportWriteIntent({}, {
      grantId: validUuid,
      action: 'products.add',
      intentId: validUuid,
      intentHash: 'a'.repeat(64),
      sessionToken: 'a'.repeat(64),
    }),
    { status: 'denied' },
  );

  // 5. m03-local-cash-session-lifecycle.ts
  assert.throws(
    () => localCashSessionTs.createM03LocalCashSession(null, {}),
    TypeError,
  );
  const cashApi = localCashSessionTs.createM03LocalCashSession(
    { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ success: false }), run: async () => ({ success: false }) }) }) },
    { serverNowMs: () => 1_700_000_000_000 },
  );
  assert.deepEqual(Object.keys(cashApi).sort(), ['cashIntent_', 'close_', 'start_', 'summary_']);
  await assert.rejects(
    () => cashApi.summary_({ token: 'bad-token' }),
    /Denied: local Cash Session authority unavailable/,
  );
});

test('M13-MOD1 RED/GREEN (M13-F02 & M13-F06): all 75+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 75, `Expected at least 75 migrated backend .ts files, found ${tsFiles.length}`);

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

  const auditRes = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(auditRes.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(auditRes.files, tsFiles.length);
  assert.equal(auditRes.violations, 0);
});
