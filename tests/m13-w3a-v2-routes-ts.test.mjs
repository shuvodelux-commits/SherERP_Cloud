import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import * as fullTxV2RoutesTs from '../src/modules/m06-owner-full-transactions-v2-routes.ts';
import * as posDraftsRoutesTs from '../src/modules/m06-owner-pos-drafts-routes.ts';
import * as deleteEngineRoutesTs from '../src/modules/m08-owner-delete-engine-routes.ts';
import * as analyticsRoutesTs from '../src/modules/m09-owner-analytics-routes.ts';
import * as auditAlertsRoutesTs from '../src/modules/m09-owner-audit-recycle-alerts-routes.ts';
import * as fullTxV2RoutesShim from '../src/modules/m06-owner-full-transactions-v2-routes.js';
import * as posDraftsRoutesShim from '../src/modules/m06-owner-pos-drafts-routes.js';
import * as deleteEngineRoutesShim from '../src/modules/m08-owner-delete-engine-routes.js';
import * as analyticsRoutesShim from '../src/modules/m09-owner-analytics-routes.js';
import * as auditAlertsRoutesShim from '../src/modules/m09-owner-audit-recycle-alerts-routes.js';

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

test('M13-W3a RED/GREEN: tsconfig.json includes all 5 Wave 3a V2 route modules and worker-env.d.ts declares json/param & route flags', () => {
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  assert.ok(Array.isArray(tsconfig.include));
  for (const pattern of [
    'src/modules/m06-owner-full-transactions-v2-routes.ts',
    'src/modules/m06-owner-pos-drafts-routes.ts',
    'src/modules/m08-owner-delete-engine-routes.ts',
    'src/modules/m09-owner-analytics-routes.ts',
    'src/modules/m09-owner-audit-recycle-alerts-routes.ts',
  ]) {
    assert.ok(
      tsconfig.include.includes(pattern),
      `tsconfig.json include must contain "${pattern}"`,
    );
  }

  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'json<T = unknown>(): Promise<T>;',
    'param(name: string): string;',
    'OWNER_CATALOG_ENABLED?: string;',
    'OWNER_MVP_POS_CASH_ENABLED?: string;',
    'OWNER_POS_DRAFTS_ENABLED?: string;',
    'OWNER_FULL_TRANSACTIONS_V2_ENABLED?: string;',
    'OWNER_DELETE_ENGINE_ENABLED?: string;',
    'OWNER_ANALYTICS_ENABLED?: string;',
    'OWNER_AUDIT_ALERTS_ENABLED?: string;',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W3a RED/GREEN: all 5 active V2 Owner route modules are migrated to erasable strict .ts with 1-line .js forwarding shims preserving 100% export parity', () => {
  const pairs = [
    ['src/modules/m06-owner-full-transactions-v2-routes', fullTxV2RoutesTs, fullTxV2RoutesShim],
    ['src/modules/m06-owner-pos-drafts-routes', posDraftsRoutesTs, posDraftsRoutesShim],
    ['src/modules/m08-owner-delete-engine-routes', deleteEngineRoutesTs, deleteEngineRoutesShim],
    ['src/modules/m09-owner-analytics-routes', analyticsRoutesTs, analyticsRoutesShim],
    ['src/modules/m09-owner-audit-recycle-alerts-routes', auditAlertsRoutesTs, auditAlertsRoutesShim],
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

test('M13-W3a RED/GREEN: all 5 migrated V2 route installers enforce fail-closed dependency checks, default-OFF 404, and 401 when unauthenticated', async () => {
  const installers = [
    [fullTxV2RoutesTs.registerOwnerFullTransactionsV2Routes, 'GET', '/api/owner/v2/sales', { OWNER_FULL_TRANSACTIONS_V2_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [posDraftsRoutesTs.registerOwnerPosDraftsRoutes, 'POST', '/api/owner/pos/drafts', { OWNER_POS_DRAFTS_ENABLED: 'true', OWNER_MVP_POS_CASH_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [deleteEngineRoutesTs.registerOwnerDeleteEngineRoutes, 'GET', '/api/owner/delete-engine/modules', { OWNER_DELETE_ENGINE_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
    [analyticsRoutesTs.registerOwnerAnalyticsRoutes, 'GET', '/api/owner/dashboard', { OWNER_ANALYTICS_ENABLED: 'true', OWNER_CATALOG_ENABLED: 'true', OWNER_MVP_PURCHASE_ENABLED: 'true' }],
    [auditAlertsRoutesTs.registerOwnerAuditRecycleAlertsRoutes, 'GET', '/api/owner/audit/ledger', { OWNER_AUDIT_ALERTS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }],
  ];

  for (const [registerFn, method, path, onEnv] of installers) {
    assert.throws(() => registerFn({}, {}), TypeError, `${path} installer must reject missing dependencies`);

    const routes = new Map();
    const app = {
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

test('M13-W3a RED/GREEN (M13-F02 & M13-F06): all 14+ backend src/**/*.ts modules pass Node 22 strip + GAS audit, and src/modules/*.ts has zero c.req.query calls', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 14, `Expected at least 14 migrated backend .ts files, found ${tsFiles.length}`);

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
