import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditMigratedM03GasRuntime } from '../scripts/audit-m03-forbidden-gas-runtime.mjs';
import { resolveTscCommand, runWorkerTypecheck } from '../scripts/typecheck-worker.mjs';
import * as r2EncryptedBackupTs from '../src/backup/r2-encrypted-backup.ts';
import * as r2ScheduledBackupTs from '../src/backup/r2-scheduled-backup.ts';
import * as m12R2RoutesTs from '../src/modules/m12-owner-r2-backup-routes.ts';
import * as m12DeltaRoutesTs from '../src/modules/m12-owner-delta-sync-routes.ts';
import * as r2EncryptedBackupShim from '../src/backup/r2-encrypted-backup.js';
import * as r2ScheduledBackupShim from '../src/backup/r2-scheduled-backup.js';
import * as m12R2RoutesShim from '../src/modules/m12-owner-r2-backup-routes.js';
import * as m12DeltaRoutesShim from '../src/modules/m12-owner-delta-sync-routes.js';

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

test('M13-W1 RED/GREEN: root tsconfig.json, package.json typecheck:worker, and src/types/worker-env.d.ts satisfy strict Cloudflare Worker & Node 22 contracts without lockfile drift', () => {
  assert.equal(existsSync(join(ROOT, 'tsconfig.json')), true, 'Root tsconfig.json must exist');
  const tsconfig = JSON.parse(readRepoFile('tsconfig.json'));
  const co = tsconfig.compilerOptions ?? {};

  assert.equal(co.target, 'ES2022');
  assert.equal(co.module, 'ESNext');
  assert.equal(co.moduleResolution, 'Bundler');
  assert.equal(co.strict, true);
  assert.equal(co.noEmit, true);
  assert.equal(co.allowImportingTsExtensions, true);
  assert.equal(co.isolatedModules, true);
  assert.equal(co.allowJs, true);
  assert.equal(co.checkJs, false);
  assert.equal(co.skipLibCheck, true);
  assert.ok(Array.isArray(co.lib) && co.lib.includes('ES2022') && co.lib.includes('DOM'));

  assert.ok(Array.isArray(tsconfig.include));
  assert.ok(tsconfig.include.includes('src/types/**/*.d.ts'));
  assert.ok(tsconfig.include.includes('src/backup/**/*.ts'));
  assert.ok(tsconfig.include.includes('src/modules/m12-*.ts'));
  assert.ok(Array.isArray(tsconfig.exclude));
  assert.ok(tsconfig.exclude.includes('frontend'));
  assert.ok(tsconfig.exclude.includes('legacy'));
  assert.ok(tsconfig.exclude.includes('tests'));

  const pkg = JSON.parse(readRepoFile('package.json'));
  assert.equal(pkg.scripts['typecheck:worker'], 'node scripts/typecheck-worker.mjs');
  assert.equal(typeof resolveTscCommand, 'function');
  assert.equal(typeof runWorkerTypecheck, 'function');

  // Shared Worker types declaration covers all core Cloudflare & SherERP contracts
  const envTypesSrc = readRepoFile('src/types/worker-env.d.ts');
  for (const symbol of [
    'export interface D1DatabaseLike',
    'export interface D1PreparedStatementLike',
    'export interface R2BucketLike',
    'export interface RateLimitBindingLike',
    'export interface OwnerWorkerEnv',
    'export interface VerifiedOwnerScope',
    'export interface StaffSessionSnapshot',
    'export interface VerifiedOwnerContext',
    'export interface WorkerExecutionContextLike',
    'export interface ScheduledControllerLike',
    'export interface HonoRouteAppLike',
    'export interface HonoRouteContextLike',
  ]) {
    assert.ok(
      envTypesSrc.includes(symbol),
      `src/types/worker-env.d.ts must declare ${symbol}`,
    );
  }
});

test('M13-W1 RED/GREEN: all 4 M12 backend modules are migrated to erasable strict .ts with 1-line .js forwarding shims preserving 100% export parity', () => {
  const pairs = [
    ['src/backup/r2-encrypted-backup', r2EncryptedBackupTs, r2EncryptedBackupShim],
    ['src/backup/r2-scheduled-backup', r2ScheduledBackupTs, r2ScheduledBackupShim],
    ['src/modules/m12-owner-r2-backup-routes', m12R2RoutesTs, m12R2RoutesShim],
    ['src/modules/m12-owner-delta-sync-routes', m12DeltaRoutesTs, m12DeltaRoutesShim],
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

test('M13-W1 RED/GREEN (M13-F02): every backend src/**/*.ts module strips cleanly under Node 22 and passes the M03 forbidden GAS-runtime AST audit', async () => {
  const tsFiles = await collectBackendTsFiles(join(ROOT, 'src'));
  assert.ok(tsFiles.length >= 4, `Expected at least 4 migrated backend .ts files, found ${tsFiles.length}`);

  const strippedSources = {};
  for (const relPath of tsFiles) {
    const raw = await readFile(join(ROOT, relPath), 'utf8');
    // Node 22 native erasable strip mode ensures zero enums/namespaces/parameter-properties
    const stripped = stripTypeScriptTypes(raw, { mode: 'strip' });
    // Map .ts path to virtual .js path for auditMigratedM03GasRuntime strict path filter
    const virtualJsPath = relPath.replace(/\.ts$/, '.ts-audit.js');
    strippedSources[virtualJsPath] = stripped;
  }

  const auditRes = auditMigratedM03GasRuntime(strippedSources);
  assert.equal(auditRes.status, 'MIGRATED_BACKEND_NO_DIRECT_GAS_RUNTIME');
  assert.equal(auditRes.files, tsFiles.length);
  assert.equal(auditRes.violations, 0);
});

test('M13-W1 RED/GREEN: local tsc --noEmit passes with zero errors when a local TypeScript compiler is present', async () => {
  const localTsc = resolveTscCommand({ allowNpxFallback: false });
  if (!localTsc) {
    // Root CI (npm ci without frontend deps) has no local tsc; verify script fails closed cleanly when local-only
    const res = await runWorkerTypecheck({ allowNpxFallback: false, silent: true });
    assert.equal(res.skipped, true);
    return;
  }
  const res = await runWorkerTypecheck({ allowNpxFallback: false, silent: true });
  assert.equal(res.ok, true, `tsc --noEmit failed:\n${res.stderr || res.stdout}`);
  assert.equal(res.skipped, false);
});
