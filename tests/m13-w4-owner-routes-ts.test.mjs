import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as partiesRoutesTs from '../src/modules/m03-owner-parties-routes.ts';
import * as quickPinRoutesTs from '../src/modules/m04-owner-quick-pin-routes.ts';
import * as staffAuthRoutesTs from '../src/modules/m04-owner-staff-auth-routes.ts';
import * as staffVendorsRoutesTs from '../src/modules/m04-owner-staff-vendors-routes.ts';
import * as importDraftsRoutesTs from '../src/modules/m05-owner-import-drafts-routes.ts';
import * as productsMasterRoutesTs from '../src/modules/m05-owner-products-master-routes.ts';
import * as warrantyRoutesTs from '../src/modules/m05-owner-warranty-routes.ts';
import * as returnsEditsRoutesTs from '../src/modules/m07-owner-returns-edits-routes.ts';
import * as partiesRoutesShim from '../src/modules/m03-owner-parties-routes.js';
import * as quickPinRoutesShim from '../src/modules/m04-owner-quick-pin-routes.js';
import * as staffAuthRoutesShim from '../src/modules/m04-owner-staff-auth-routes.js';
import * as staffVendorsRoutesShim from '../src/modules/m04-owner-staff-vendors-routes.js';
import * as importDraftsRoutesShim from '../src/modules/m05-owner-import-drafts-routes.js';
import * as productsMasterRoutesShim from '../src/modules/m05-owner-products-master-routes.js';
import * as warrantyRoutesShim from '../src/modules/m05-owner-warranty-routes.js';
import * as returnsEditsRoutesShim from '../src/modules/m07-owner-returns-edits-routes.js';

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

test('M13-W4 RED/GREEN: tsconfig.json includes all 8 Wave 4 modules and worker-env.d.ts declares Wave 4 flags & Hono middleware contracts', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/modules/m03-owner-parties-routes.ts',
    'src/modules/m04-owner-quick-pin-routes.ts',
    'src/modules/m04-owner-staff-auth-routes.ts',
    'src/modules/m04-owner-staff-vendors-routes.ts',
    'src/modules/m05-owner-import-drafts-routes.ts',
    'src/modules/m05-owner-products-master-routes.ts',
    'src/modules/m05-owner-warranty-routes.ts',
    'src/modules/m07-owner-returns-edits-routes.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'OWNER_PARTIES_ENABLED?: string;',
    'OWNER_CLEAN_PRODUCTS_ENABLED?: string;',
    'OWNER_QUICK_PIN_ENABLED?: string;',
    'OWNER_PUBLIC_SIGNUP_ENABLED?: string;',
    'OWNER_STAFF_LOGIN_ENABLED?: string;',
    'OWNER_STAFF_VENDORS_ENABLED?: string;',
    'OWNER_IMPORT_DRAFTS_ENABLED?: string;',
    'OWNER_PRODUCTS_MASTER_ENABLED?: string;',
    'OWNER_WARRANTY_ENABLED?: string;',
    'OWNER_RETURNS_EDITS_ENABLED?: string;',
    'OWNER_SIGNUP_INGRESS?: RateLimitBindingLike;',
    'readonly method?: string;',
    'readonly path?: string;',
    'res?: Response;',
    'use?(',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W4 RED/GREEN: all 8 Wave 4 Owner HTTP route modules are migrated to erasable strict .ts with 1-line .js shims preserving 100% export parity', () => {
  const pairs = [
    ['src/modules/m03-owner-parties-routes', partiesRoutesTs, partiesRoutesShim],
    ['src/modules/m04-owner-quick-pin-routes', quickPinRoutesTs, quickPinRoutesShim],
    ['src/modules/m04-owner-staff-auth-routes', staffAuthRoutesTs, staffAuthRoutesShim],
    ['src/modules/m04-owner-staff-vendors-routes', staffVendorsRoutesTs, staffVendorsRoutesShim],
    ['src/modules/m05-owner-import-drafts-routes', importDraftsRoutesTs, importDraftsRoutesShim],
    ['src/modules/m05-owner-products-master-routes', productsMasterRoutesTs, productsMasterRoutesShim],
    ['src/modules/m05-owner-warranty-routes', warrantyRoutesTs, warrantyRoutesShim],
    ['src/modules/m07-owner-returns-edits-routes', returnsEditsRoutesTs, returnsEditsRoutesShim],
  ];

  for (const [basePath, tsMod, jsShim] of pairs) {
    assert.equal(existsSync(join(ROOT, `${basePath}.ts`)), true, `Missing migrated ${basePath}.ts`);
    const shimSrc = readRepoFile(`${basePath}.js`).trim();
    const baseName = basePath.split('/').pop();
    assert.equal(
      shimSrc,
      `export * from './${baseName}.ts';`,
      `${basePath}.js must be a pure 1-line ESM forwarding shim to ${baseName}.ts`,
    );

    const tsExports = Object.keys(tsMod).sort();
    const shimExports = Object.keys(jsShim).sort();
    assert.ok(tsExports.length > 0, `${basePath}.ts must export symbols`);
    assert.deepEqual(shimExports, tsExports, `${basePath}.js shim must match ${basePath}.ts exports`);
    for (const key of tsExports) {
      assert.equal(jsShim[key], tsMod[key], `${basePath} export ${key} must be identical reference`);
    }
  }
});

test('M13-W4 RED/GREEN: all 8 migrated Wave 4 route installers enforce fail-closed deps, default-OFF 404, unauthenticated 401, and exported cookie constants', async () => {
  assert.equal(quickPinRoutesTs.TRUSTED_DEVICE_COOKIE, '__Host-shererp-trusted-device');
  assert.equal(quickPinRoutesTs.OWNER_SESSION_COOKIE, '__Host-shererp-owner-session');
  assert.equal(staffAuthRoutesTs.STAFF_SESSION_COOKIE, '__Host-shererp-staff-session');
  assert.equal(staffAuthRoutesTs.STAFF_SHOP_COOKIE, '__Host-shererp-staff-shop');

  const installers = [
    [partiesRoutesTs.registerOwnerPartiesRoutes, 'GET', '/api/owner/parties/:partyId', { OWNER_PARTIES_ENABLED: 'true', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [quickPinRoutesTs.registerOwnerQuickPinRoutes, 'GET', '/api/owner/trusted-devices', { OWNER_QUICK_PIN_ENABLED: 'true' }],
    [staffAuthRoutesTs.registerOwnerStaffAuthRoutes, 'POST', '/api/owner/users/invite', { OWNER_STAFF_VENDORS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [staffVendorsRoutesTs.registerOwnerStaffVendorsRoutes, 'GET', '/api/owner/roles', { OWNER_STAFF_VENDORS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [importDraftsRoutesTs.registerOwnerImportDraftsRoutes, 'GET', '/api/owner/import/batches', { OWNER_IMPORT_DRAFTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [productsMasterRoutesTs.registerOwnerProductsMasterRoutes, 'GET', '/api/owner/products/lots', { OWNER_PRODUCTS_MASTER_ENABLED: 'true', OWNER_CLEAN_PRODUCTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [warrantyRoutesTs.registerOwnerWarrantyRoutes, 'GET', '/api/owner/warranty/bootstrap', { OWNER_WARRANTY_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [returnsEditsRoutesTs.registerOwnerReturnsEditsRoutes, 'GET', '/api/owner/returns/history', { OWNER_RETURNS_EDITS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
  ];

  for (const [registerFn, method, path, onEnv] of installers) {
    assert.throws(() => registerFn({}, {}), TypeError, `${path} installer must reject missing dependencies`);

    const routes = new Map();
    const app = {
      use() {},
      get(p, ...handlers) { routes.set('GET ' + p, handlers); },
      post(p, ...handlers) { routes.set('POST ' + p, handlers); },
    };
    const noop = async (_c, next) => next();
    registerFn(app, {
      protectLogin: noop,
      limitBody: noop,
      currentOwnerContext: async () => null,
    });

    const handlers = routes.get(`${method} ${path}`);
    assert.ok(handlers, `Expected ${method} ${path} to be registered`);

    const runRoute = async (env) => {
      const c = {
        env,
        req: {
          method,
          path,
          url: `https://owner.example.test${path}`,
          header: () => 'application/json',
          text: async () => '{}',
          json: async () => ({}),
          param: () => 'ID-1',
        },
        header() {},
        notFound: () => ({ status: 404, body: null }),
        json: (body, status = 200) => ({ status, body }),
        body: (data, status = 200) => ({ status, data }),
      };
      let idx = 0;
      const next = async () => {
        const fn = handlers[idx++];
        return fn ? fn(c, next) : undefined;
      };
      return next();
    };

    const offRes = await runRoute({});
    assert.equal(offRes.status, 404, `${method} ${path} must stay 404 when default-OFF`);

    const unauthRes = await runRoute(onEnv);
    assert.equal(unauthRes.status, 401, `${method} ${path} must return 401 when unauthenticated`);
  }
});

test('M13-W4 RED/GREEN (M13-F02 & M13-F06): all 30+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 30, `Expected at least 30 migrated backend .ts files, found ${tsFiles.length}`);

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
