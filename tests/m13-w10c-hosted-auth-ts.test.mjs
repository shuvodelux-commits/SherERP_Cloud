// M13-W10c RED/GREEN TDD suite: direct zero-shim strict TypeScript migration
// for the 8 Tier 2 hosted support, pilot/tenant routing & staff activation modules under src/auth/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as preboundPilotTs from '../src/auth/m03-hosted-prebound-pilot.ts';
import * as shopServiceBridgeTs from '../src/auth/m03-hosted-shop-service-bridge.ts';
import * as supportScopeTs from '../src/auth/m03-hosted-support-scope.ts';
import * as hostedSupportTs from '../src/auth/m03-hosted-support.ts';
import * as hostedSupportErpTs from '../src/auth/m03-hosted-support-erp.ts';
import * as tenantRouterTs from '../src/auth/m03-owner-tenant-router.ts';
import * as supportOwnerAuditTs from '../src/auth/m03-support-owner-audit.ts';
import * as staffActivationTs from '../src/auth/m04-shop-staff-activation.ts';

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

const W10C_MODULES = [
  [
    'src/auth/m03-hosted-prebound-pilot',
    preboundPilotTs,
    ['attachHostedPilot', 'verifiedPreboundPilot'],
  ],
  [
    'src/auth/m03-hosted-shop-service-bridge',
    shopServiceBridgeTs,
    [
      'hostedShopOperation',
      'hostedShopServiceEnabled',
      'listHostedShopSetups',
      'readHostedShopSetup',
    ],
  ],
  [
    'src/auth/m03-hosted-support-scope',
    supportScopeTs,
    ['hostedSupportEnabled', 'resolveVerifiedSupportShopScope'],
  ],
  [
    'src/auth/m03-hosted-support',
    hostedSupportTs,
    ['hostedSupportEnabled', 'hostedSupportRequest'],
  ],
  [
    'src/auth/m03-hosted-support-erp',
    hostedSupportErpTs,
    [
      'SUPPORT_ERP_PREFIX',
      'activeAdminSupportVisit',
      'auditedAdminSupportVisit',
      'readSupportErpData',
    ],
  ],
  [
    'src/auth/m03-owner-tenant-router',
    tenantRouterTs,
    ['resolveAuthorizedOwnerShop'],
  ],
  [
    'src/auth/m03-support-owner-audit',
    supportOwnerAuditTs,
    ['readOwnerSupportAudit'],
  ],
  [
    'src/auth/m04-shop-staff-activation',
    staffActivationTs,
    [
      'activateInvitedStaffForShop',
      'issueStaffInviteForShop',
      'reissueStaffInviteForShop',
    ],
  ],
];

test('M13-W10c RED/GREEN: tsconfig.json includes all 8 Tier 2 hosted support, routing & staff activation modules', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const [basePath] of W10C_MODULES) {
    const pattern = `${basePath}.ts`;
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }
});

test('M13-W10c RED/GREEN: all 8 W10c auth modules are migrated directly to strict erasable .ts with zero legacy .js files', () => {
  for (const [basePath, tsMod, expectedExports] of W10C_MODULES) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    assert.equal(existsSync(join(ROOT, `${basePath}.js`)), false, `Legacy ${basePath}.js must be removed`);
    assert.deepEqual(Object.keys(tsMod).sort(), expectedExports.slice().sort());
  }
});

test('M13-W10c RED/GREEN: all 8 migrated W10c auth .ts modules preserve exact fail-closed runtime contracts under Node 22 strip-types', async () => {
  const emptyEnv = {};

  // 1. m03-hosted-prebound-pilot.ts
  assert.equal(await preboundPilotTs.verifiedPreboundPilot(emptyEnv), null);
  assert.equal(await preboundPilotTs.verifiedPreboundPilot(null), null);
  assert.equal(await preboundPilotTs.attachHostedPilot(emptyEnv), emptyEnv);

  // 2. m03-hosted-shop-service-bridge.ts
  assert.equal(shopServiceBridgeTs.hostedShopServiceEnabled(emptyEnv), false);
  assert.equal(shopServiceBridgeTs.hostedShopServiceEnabled(null), false);
  assert.deepEqual(await shopServiceBridgeTs.readHostedShopSetup(emptyEnv, '', ''), { code: 503 });
  assert.deepEqual(await shopServiceBridgeTs.hostedShopOperation(emptyEnv, '', 'reserve', {}), { code: 503 });
  assert.deepEqual(await shopServiceBridgeTs.listHostedShopSetups(emptyEnv, ''), { code: 503 });

  // 3. m03-hosted-support-scope.ts
  assert.equal(supportScopeTs.hostedSupportEnabled(emptyEnv), false);
  assert.equal(supportScopeTs.hostedSupportEnabled(null), false);
  assert.equal(await supportScopeTs.resolveVerifiedSupportShopScope(emptyEnv, 'bad'), null);

  // 4. m03-hosted-support.ts
  assert.equal(hostedSupportTs.hostedSupportEnabled(emptyEnv), false);
  assert.deepEqual(await hostedSupportTs.hostedSupportRequest(emptyEnv, 'unknown', {}, ''), {
    status: 404,
    body: { error: 'Not found' },
  });
  assert.deepEqual(await hostedSupportTs.hostedSupportRequest(emptyEnv, 'start', {}, ''), {
    status: 400,
    body: { error: 'Invalid support request' },
  });
  assert.deepEqual(
    await hostedSupportTs.hostedSupportRequest(
      emptyEnv,
      'start',
      { shopId: '', operationId: '', reason: '' },
      '',
    ),
    { status: 401, body: { error: 'Sign in to use Support Mode' } },
  );

  // 5. m03-hosted-support-erp.ts
  assert.equal(hostedSupportErpTs.SUPPORT_ERP_PREFIX, '/api/platform/support/erp/');
  assert.equal(await hostedSupportErpTs.activeAdminSupportVisit(emptyEnv, ''), null);
  assert.equal(await hostedSupportErpTs.auditedAdminSupportVisit(emptyEnv, ''), null);
  assert.deepEqual(await hostedSupportErpTs.readSupportErpData(emptyEnv, '', 'session'), {
    status: 403,
    body: { error: 'Read-only support access unavailable' },
  });

  // 6. m03-owner-tenant-router.ts
  assert.deepEqual(await tenantRouterTs.resolveAuthorizedOwnerShop(emptyEnv, ''), {
    status: 'unavailable',
  });
  assert.deepEqual(await tenantRouterTs.resolveAuthorizedOwnerShop(null, ''), {
    status: 'unavailable',
  });

  // 7. m03-support-owner-audit.ts
  assert.deepEqual(await supportOwnerAuditTs.readOwnerSupportAudit(emptyEnv, ''), {
    status: 'denied',
  });
  assert.deepEqual(await supportOwnerAuditTs.readOwnerSupportAudit(null, ''), {
    status: 'denied',
  });

  // 8. m04-shop-staff-activation.ts
  assert.deepEqual(await staffActivationTs.issueStaffInviteForShop(null, {}), { issued: false });
  assert.deepEqual(await staffActivationTs.reissueStaffInviteForShop(null, {}), { issued: false });
  assert.deepEqual(await staffActivationTs.activateInvitedStaffForShop(null, {}), {
    activated: false,
  });
});

test('M13-W10c RED/GREEN (M13-F02 & M13-F06): 141+ backend .ts files pass Node 22 strip + GAS audit and zero c.req.query in src/modules/*.ts', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 141, `Expected at least 141 migrated backend .ts files, found ${tsFiles.length}`);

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
