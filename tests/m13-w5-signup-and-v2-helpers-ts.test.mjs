import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as publicSignupRoutesTs from '../src/modules/m03-public-signup-routes.ts';
import * as platformSignupAdminRoutesTs from '../src/modules/m03-platform-signup-admin-routes.ts';
import * as businessTypePresetsTs from '../src/modules/business-type-presets.ts';
import * as ownerTileCalculatorTs from '../src/modules/m05-owner-tile-calculator.ts';
import * as publicSignupRoutesShim from '../src/modules/m03-public-signup-routes.js';
import * as platformSignupAdminRoutesShim from '../src/modules/m03-platform-signup-admin-routes.js';
import * as businessTypePresetsShim from '../src/modules/business-type-presets.js';
import * as ownerTileCalculatorShim from '../src/modules/m05-owner-tile-calculator.js';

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

test('M13-W5 RED/GREEN: tsconfig.json includes all 4 Wave 5 modules and worker-env.d.ts declares signup/platform-admin contracts', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/modules/m03-public-signup-routes.ts',
    'src/modules/m03-platform-signup-admin-routes.ts',
    'src/modules/business-type-presets.ts',
    'src/modules/m05-owner-tile-calculator.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'OWNER_LOGIN_ENABLED?: string;',
    'OWNER_AUTH_ORIGIN?: string;',
    'PLATFORM_OWNER_CLIENT_ID?: string;',
    'PLATFORM_SIGNUP_APPROVALS_ENABLED?: string;',
    'PLATFORM_OWNER_RECOVERY_ENABLED?: string;',
    'PILOT_SHOP_DB?: D1DatabaseLike;',
    'readonly raw?: Request;',
    'redirect?(location: string, status?: number): Response;',
    'export interface PlatformAdminRouteInstallerDeps',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W5 RED/GREEN: all 4 Wave 5 signup/admin & V2 helper modules are migrated to erasable strict .ts with 1-line .js shims preserving 100% export parity', () => {
  const pairs = [
    ['src/modules/m03-public-signup-routes', publicSignupRoutesTs, publicSignupRoutesShim],
    ['src/modules/m03-platform-signup-admin-routes', platformSignupAdminRoutesTs, platformSignupAdminRoutesShim],
    ['src/modules/business-type-presets', businessTypePresetsTs, businessTypePresetsShim],
    ['src/modules/m05-owner-tile-calculator', ownerTileCalculatorTs, ownerTileCalculatorShim],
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

test('M13-W5 RED/GREEN: Wave 5 routes & V2 helpers preserve exact runtime contracts under Node 22 strip-types', async () => {
  // 1. business-type-presets.ts
  assert.equal(businessTypePresetsTs.BUSINESS_PROFILE_V1_KEY, 'HisabIQ Business Profile v1');
  assert.equal(businessTypePresetsTs.BD_BUSINESS_CATEGORIES.length, 15);
  assert.equal(businessTypePresetsTs.getBusinessTypePreset('Fabric & Cloth Shop').products.defaultUnit, 'Gira');
  const seed = businessTypePresetsTs.buildInitialBusinessProfileV1('Tiles & Ceramics');
  assert.equal(seed.products.tileByDefault, true);
  assert.equal(businessTypePresetsTs.normalizeHisabiqBusinessProfileV1(seed).ok, true);
  assert.equal(businessTypePresetsTs.normalizeHisabiqBusinessProfileV1({ businessCategory: 'Nope' }).ok, false);

  // 2. m05-owner-tile-calculator.ts (BigInt exact wastage + line calc)
  assert.equal(ownerTileCalculatorTs.applyWastageExact('100', '10'), '110');
  const spec = ownerTileCalculatorTs.normalizeOwnerTileSpec({
    length: '24',
    width: '24',
    dimensionUnit: 'in',
    piecesPerBox: 4,
    sellingSqftPrice: 120,
  });
  assert.equal(spec.piecesPerBox, 4);
  const stockProj = ownerTileCalculatorTs.projectOwnerTileStock('PRD-1', spec, 8_000_000);
  assert.equal(stockProj.boxes, 2);
  assert.equal(stockProj.displaySqft, '32.00');
  const line = ownerTileCalculatorTs.computeOwnerTileLine('PRD-1', spec, {
    mode: 'area',
    requestedSqft: '32',
    wastagePct: '0',
    fulfillment: 'box-only',
  });
  assert.equal(line.pieces, 8);
  assert.equal(line.lineTotalPaisa, 384000);

  // 3. m03-public-signup-routes.ts fail-closed checks
  assert.throws(() => publicSignupRoutesTs.registerPublicSignupRoutes({}, {}), TypeError);
  const approvalMissing = await publicSignupRoutesTs.lookupOwnerApprovalStatus(null, 'nobody@gmail.com');
  assert.equal(approvalMissing.status, 'NOT_REGISTERED');

  const pubRoutes = new Map();
  const pubApp = {
    get(p, ...h) { pubRoutes.set('GET ' + p, h); },
    post(p, ...h) { pubRoutes.set('POST ' + p, h); },
  };
  const noop = async (_c, next) => next();
  publicSignupRoutesTs.registerPublicSignupRoutes(pubApp, { protectLogin: noop, limitBody: noop });
  const runHandlers = async (handlers, env) => {
    const c = {
      env,
      req: {
        url: 'https://owner.example.test/signup',
        header: () => 'application/json',
        text: async () => '{}',
        json: async () => ({}),
        param: () => 'ID-1',
      },
      header() {},
      notFound: () => ({ status: 404 }),
      redirect: (loc, status = 302) => ({ status, loc }),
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
  assert.equal((await runHandlers(pubRoutes.get('GET /signup'), {})).status, 404);
  assert.equal((await runHandlers(pubRoutes.get('GET /api/owner/signup/categories'), {})).status, 404);

  // 4. m03-platform-signup-admin-routes.ts fail-closed checks
  assert.equal(platformSignupAdminRoutesTs.PLATFORM_SESSION_COOKIE, '__Host-shererp-platform-session');
  assert.throws(() => platformSignupAdminRoutesTs.registerPlatformSignupAdminRoutes({}), TypeError);
  const adminRoutes = new Map();
  const adminApp = {
    get(p, ...h) { adminRoutes.set('GET ' + p, h); },
    post(p, ...h) { adminRoutes.set('POST ' + p, h); },
  };
  platformSignupAdminRoutesTs.registerPlatformSignupAdminRoutes(adminApp);
  assert.equal((await runHandlers(adminRoutes.get('GET /api/platform/signups'), {})).status, 404);
  assert.equal((await runHandlers(adminRoutes.get('POST /api/platform/shops/freeze'), {})).status, 404);
});

test('M13-W5 RED/GREEN (M13-F02 & M13-F06): all 34+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 34, `Expected at least 34 migrated backend .ts files, found ${tsFiles.length}`);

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
