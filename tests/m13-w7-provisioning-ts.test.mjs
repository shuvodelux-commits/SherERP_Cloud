import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as cloudflareD1ProviderTs from '../src/provisioning/cloudflare-d1-provider.ts';
import * as hostedShopCreateTs from '../src/provisioning/hosted-shop-create.ts';
import * as releasePublisherTs from '../src/provisioning/owner-worker-release-publisher.ts';
import * as shopPoolBootstrapTs from '../src/provisioning/shop-pool-bootstrap.ts';
import * as shopProvisioningRouterTs from '../src/provisioning/shop-provisioning-router.ts';
import * as shopSchemaInitializerTs from '../src/provisioning/shop-schema-initializer.ts';
import * as verifiedBindingRosterTs from '../src/provisioning/verified-binding-roster.ts';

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

test('M13-W7 RED/GREEN: tsconfig.json includes src/provisioning/**/*.ts and worker-env.d.ts declares provisioning env keys', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  assert.ok(
    tsconfig.include.includes('src/provisioning/**/*.ts'),
    'tsconfig.json include must contain "src/provisioning/**/*.ts"',
  );

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'D1_PROVISION_MODE?: string;',
    'SHOP_POOL_INVENTORY?: string | readonly unknown[];',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W7 RED/GREEN: all 7 src/provisioning/* modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  const modules = [
    ['src/provisioning/cloudflare-d1-provider', cloudflareD1ProviderTs, ['createCloudflareD1Provider']],
    ['src/provisioning/hosted-shop-create', hostedShopCreateTs, ['advanceHostedShopCreate', 'readHostedShopCreate', 'reserveHostedShop']],
    ['src/provisioning/owner-worker-release-publisher', releasePublisherTs, ['publishShopBinding']],
    ['src/provisioning/shop-pool-bootstrap', shopPoolBootstrapTs, ['bootstrapPoolShopDatabase', 'splitSqlStatements']],
    ['src/provisioning/shop-provisioning-router', shopProvisioningRouterTs, ['listAvailablePoolSlots', 'parsePoolInventory', 'resolveProvisioningMode', 'resolveShopDbBinding', 'runChunkedShopMigrations']],
    ['src/provisioning/shop-schema-initializer', shopSchemaInitializerTs, ['prepareVerifiedShop']],
    ['src/provisioning/verified-binding-roster', verifiedBindingRosterTs, ['composeCandidateBindingRoster', 'verifyCompleteBindingRoster', 'verifyReleaseRoster']],
  ];

  for (const [basePath, tsMod, expectedExports] of modules) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports);
  }
});

test('M13-W7 RED/GREEN: all 7 migrated provisioning .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  // 1. cloudflare-d1-provider.ts
  assert.throws(
    () => cloudflareD1ProviderTs.createCloudflareD1Provider({ accountId: 'bad', apiToken: 'short', maxDatabases: 10 }),
    /D1_PROVIDER_DENIED/,
  );
  const validAccount = 'a'.repeat(32);
  const validUuid = '11111111-1111-4111-8111-111111111111';
  const d1Provider = cloudflareD1ProviderTs.createCloudflareD1Provider({
    accountId: validAccount,
    apiToken: 'token-1234567890',
    maxDatabases: 5,
    fetchFn: async () => new Response(JSON.stringify({ success: true, result: [], result_info: { total_count: 0 } })),
  });
  assert.equal(
    await d1Provider.findCreation({
      accountId: validAccount,
      name: `shererp-shop-${'b'.repeat(32)}`,
      attemptId: `${validUuid}:shop-create`,
    }),
    null,
  );

  // 2. hosted-shop-create.ts
  assert.deepEqual(await hostedShopCreateTs.readHostedShopCreate(null, 'tok', 'bad-uuid'), { code: 400 });
  assert.deepEqual(await hostedShopCreateTs.reserveHostedShop(null, 'tok', {}, { accountId: 'bad' }), { code: 400 });
  assert.deepEqual(await hostedShopCreateTs.advanceHostedShopCreate(null, 'tok', 'bad-uuid', null), { code: 400 });

  // 3. owner-worker-release-publisher.ts
  await assert.rejects(
    () => releasePublisherTs.publishShopBinding({}),
    /PUBLISH_DENIED/,
  );

  // 4. shop-pool-bootstrap.ts
  const stmts = shopPoolBootstrapTs.splitSqlStatements(
    `CREATE TABLE t(a TEXT DEFAULT 'a;b');
     CREATE TRIGGER trg AFTER INSERT ON t BEGIN
       SELECT CASE WHEN 1=1 THEN 1 ELSE 0 END;
     END;
     CREATE INDEX idx_t ON t(a);`,
  );
  assert.equal(stmts.length, 3);
  assert.match(stmts[1], /CREATE TRIGGER trg[\s\S]*END$/);
  await assert.rejects(
    () => shopPoolBootstrapTs.bootstrapPoolShopDatabase({}),
    /SHOP_DB_BINDING_REQUIRED/,
  );

  // 5. shop-provisioning-router.ts
  assert.equal(shopProvisioningRouterTs.resolveProvisioningMode({}), 'pool');
  assert.equal(shopProvisioningRouterTs.resolveProvisioningMode({ D1_PROVISION_MODE: 'DYNAMIC' }), 'dynamic');
  const dummyDb = { prepare: () => ({}), batch: async () => [] };
  const inv = shopProvisioningRouterTs.parsePoolInventory({
    SHOP_POOL_01: dummyDb,
    SHOP_POOL_INVENTORY: JSON.stringify([{ binding: 'SHOP_POOL_01', databaseId: validUuid }]),
  });
  assert.deepEqual(inv, [{ binding: 'SHOP_POOL_01', databaseId: validUuid }]);
  assert.equal(shopProvisioningRouterTs.resolveShopDbBinding({ SHOP_POOL_01: dummyDb }, { binding: 'SHOP_POOL_01' }), dummyDb);
  assert.equal(shopProvisioningRouterTs.resolveShopDbBinding({ SHOP_POOL_01: dummyDb }, { binding: 'constructor' }), null);
  await assert.rejects(() => shopProvisioningRouterTs.runChunkedShopMigrations(null, []), TypeError);

  // 6. shop-schema-initializer.ts
  await assert.rejects(
    () => shopSchemaInitializerTs.prepareVerifiedShop({}),
    /SHOP_SCHEMA_NOT_READY/,
  );

  // 7. verified-binding-roster.ts
  const pilotShopId = '22222222-2222-4222-8222-222222222222';
  const pilotDbId = '33333333-3333-4333-8333-333333333333';
  const controlDbId = '44444444-4444-4444-8444-444444444444';
  const versionId = '55555555-5555-4555-8555-555555555555';
  const marker1 = '66666666-6666-4666-8666-666666666666';
  const newShopId = '77777777-7777-4777-8777-777777777777';
  const newDbId = '88888888-8888-4888-8888-888888888888';
  const newMarker = '99999999-9999-4999-8999-999999999999';
  const codeSha = 'c'.repeat(40);
  const receiptDigest = 'd'.repeat(64);
  const activeRelease = {
    accountId: validAccount,
    workerName: 'shererp',
    versionId,
    codeSha,
    bindings: [
      { binding: 'CONTROL_DB', databaseId: controlDbId },
      { binding: 'PLATFORM_PILOT_DB', databaseId: pilotDbId },
    ],
    shops: [
      { shopId: pilotShopId, binding: 'PLATFORM_PILOT_DB', databaseId: pilotDbId, databaseMarker: marker1 },
    ],
  };
  assert.equal(verifiedBindingRosterTs.verifyReleaseRoster(activeRelease), true);
  const candidate = verifiedBindingRosterTs.composeCandidateBindingRoster({
    activeRelease,
    approvedCodeSha: codeSha,
    placement: {
      accountId: validAccount,
      shopId: newShopId,
      databaseId: newDbId,
      databaseMarker: newMarker,
      schemaRevision: 'owner-ready-v1',
      receiptDigest,
      verifiedIdentity: true,
      verifiedMigrations: 13,
    },
  });
  assert.equal(candidate.shops.length, 2);
  assert.equal(verifiedBindingRosterTs.verifyCompleteBindingRoster(activeRelease, candidate), true);
  assert.throws(() => verifiedBindingRosterTs.verifyReleaseRoster({}), /ROSTER_DENIED/);
});

test('M13-W7 RED/GREEN (M13-F02 & M13-F06): all 46+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 46, `Expected at least 46 migrated backend .ts files, found ${tsFiles.length}`);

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
    const virtualJsPath = relPath.replace(/\.ts$/, '.ts-audit.js');
    strippedSources[virtualJsPath] = stripped;
  }

  const auditRes = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(auditRes.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(auditRes.files, tsFiles.length);
  assert.equal(auditRes.violations, 0);
});
