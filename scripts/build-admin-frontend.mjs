#!/usr/bin/env node
/**
 * M14-W3: Builds the unified `dist-admin/` static asset bundle for `admin-hisabiq`:
 *   1. Copies `frontend/platform-auth/{index.html,platform-auth.css,platform-auth.js}`
 *      verbatim to `dist-admin/` so `/` Google+TOTP sign-in has zero regression.
 *   2. Builds the dedicated Admin Control Center React SPA (`vite.admin.config.ts`)
 *      into `dist-admin/control/` (`base: '/control/'`, zero inline script/style).
 *   3. Compiles read-only Support ERP (`owner-erp.html` + `m05-products/*`) via
 *      `scripts/build-support-owner-erp.mjs` so 1-click `/support/erp` works on `admin-hisabiq`.
 *
 * Never modifies frozen `legacy/source/` or Merchant ERP `dist-owner/`.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { buildSupportOwnerErp } from './build-support-owner-erp.mjs';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PLATFORM_AUTH_FILES = ['index.html', 'platform-auth.css', 'platform-auth.js'];

export async function buildAdminFrontend({
  rootDir = ROOT,
  frontendDir = 'frontend/hisabiq-ui',
  outputDir = 'dist-admin',
} = {}) {
  const repoRoot = resolve(rootDir);
  const srcUiRoot = resolve(repoRoot, frontendDir);
  const outRoot = resolve(repoRoot, outputDir);
  const controlOutDir = join(outRoot, 'control');

  await rm(outRoot, { recursive: true, force: true });
  await mkdir(outRoot, { recursive: true });

  // 1. Copy Google + TOTP platform-auth login files verbatim to dist-admin/
  for (const name of PLATFORM_AUTH_FILES) {
    await copyFile(join(repoRoot, 'frontend', 'platform-auth', name), join(outRoot, name));
  }

  // 2. Build dedicated Admin Control Center SPA into dist-admin/control/
  const viteBin = join(srcUiRoot, 'node_modules', '.bin', 'vite');
  await execFileAsync(
    viteBin,
    ['build', '--config', 'vite.admin.config.ts', `--outDir=${controlOutDir}`, '--emptyOutDir'],
    {
      cwd: srcUiRoot,
      env: {
        ...process.env,
        VITE_HISABIQ_ADMIN_MODE: 'live',
      },
      maxBuffer: 16 * 1024 * 1024,
    },
  );

  // Verify zero inline <script> or <style> in built dist-admin/control/index.html
  const controlIndexPath = join(controlOutDir, 'index.html');
  const controlHtml = await readFile(controlIndexPath, 'utf8');
  if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(controlHtml) || /<style\b/i.test(controlHtml)) {
    throw new Error('dist-admin/control/index.html contains forbidden inline <script> or <style>');
  }

  // Collect hashed control assets manifest
  const assetsDir = join(controlOutDir, 'assets');
  const assetFiles = (await readdir(assetsDir)).sort();
  if (assetFiles.length === 0) {
    throw new Error('Admin Control Center Vite build produced zero assets');
  }
  const hash = createHash('sha256');
  hash.update(controlHtml);
  for (const file of assetFiles) {
    hash.update(file);
    hash.update(await readFile(join(assetsDir, file)));
  }
  const buildVersion = hash.digest('hex').slice(0, 12);
  await writeFile(
    join(controlOutDir, 'asset-manifest.json'),
    JSON.stringify(
      {
        version: buildVersion,
        base: '/control/',
        entry: '/control/index.html',
        assets: assetFiles.map((f) => `/control/assets/${f}`),
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  // 3. Build read-only Support ERP (owner-erp.html + m05-products/*) into staging temp, copy only support assets
  const supportStage = await mkdtemp(join(tmpdir(), 'shererp-admin-support-'));
  try {
    await buildSupportOwnerErp({
      sourceDir: join(repoRoot, 'legacy', 'source'),
      outputDir: supportStage,
    });
    await copyFile(join(supportStage, 'owner-erp.html'), join(outRoot, 'owner-erp.html'));
    await cp(join(supportStage, 'm05-products'), join(outRoot, 'm05-products'), { recursive: true });
    await stat(join(outRoot, 'm05-products', 'm01-products-preview-controller.mjs'));
  } finally {
    await rm(supportStage, { recursive: true, force: true });
  }

  return {
    outputDir: outRoot,
    controlDir: controlOutDir,
    buildVersion,
    assetCount: assetFiles.length,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAdminFrontend()
    .then((res) => {
      process.stdout.write(
        `Built dist-admin/ (platform-auth + control SPA v${res.buildVersion}, ${res.assetCount} assets + read-only Support ERP)\n`,
      );
    })
    .catch((err) => {
      process.stderr.write(`Admin frontend build failed: ${err?.message || String(err)}\n`);
      process.exitCode = 1;
    });
}
