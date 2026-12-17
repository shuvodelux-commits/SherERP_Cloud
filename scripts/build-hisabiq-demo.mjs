#!/usr/bin/env node
/**
 * Builds the zero-D1 public interactive HisabIQ Demo Preview bundle
 * into `.wrangler/hisabiq-demo-dist/` (gitignored) with
 * `VITE_HISABIQ_INTEGRATION_MODE=preview`.
 *
 * Strictly isolated from production `shererp` (`dist-owner/hisabiq`) and
 * `wrangler.preview.jsonc` (`dist/`). Zero D1, zero KV, zero secrets.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ALLOWED_DEMO_CONFIG_KEYS = new Set([
  'name',
  'main',
  'compatibility_date',
  'workers_dev',
  'preview_urls',
  'assets',
]);
const ALLOWED_DEMO_ASSET_KEYS = new Set([
  'directory',
  'binding',
  'run_worker_first',
  'not_found_handling',
]);
const FORBIDDEN_DEMO_WORKER_NAMES = new Set([
  'shererp',
  'shererp-cloud',
  'shererp-cloud-staging',
  'admin',
  'admin-hisabiq',
  'hisabiq',
]);

/**
 * Validates that `wrangler.demo.jsonc` remains strictly DB-free, KV-free,
 * secret-free, and isolated from production Workers.
 */
export function validateDemoWorkerConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Invalid demo config');
  }
  for (const key of Object.keys(config)) {
    if (!ALLOWED_DEMO_CONFIG_KEYS.has(key)) {
      throw new Error(`Unexpected demo config field: ${key}`);
    }
  }
  if (
    typeof config.name !== 'string' ||
    !/^[a-z][a-z0-9-]{1,62}$/.test(config.name) ||
    FORBIDDEN_DEMO_WORKER_NAMES.has(config.name)
  ) {
    throw new Error('Unexpected demo Worker name');
  }
  if (config.main !== 'src/demo-preview-worker.js') {
    throw new Error('Unexpected demo Worker entry point');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date || '')) {
    throw new Error('Invalid demo compatibility date');
  }
  if (config.workers_dev !== true) {
    throw new Error('Demo workers_dev must be true');
  }
  if (config.preview_urls !== false) {
    throw new Error('Demo preview_urls must be false');
  }

  const assets = config.assets;
  if (!assets || typeof assets !== 'object' || Array.isArray(assets)) {
    throw new Error('Missing demo assets config');
  }
  for (const key of Object.keys(assets)) {
    if (!ALLOWED_DEMO_ASSET_KEYS.has(key)) {
      throw new Error(`Unexpected demo assets field: ${key}`);
    }
  }
  if (
    assets.directory !== './.wrangler/hisabiq-demo-dist' ||
    assets.binding !== 'ASSETS' ||
    assets.run_worker_first !== true ||
    assets.not_found_handling !== 'single-page-application'
  ) {
    throw new Error('Demo assets must serve ./.wrangler/hisabiq-demo-dist through ASSETS with run_worker_first');
  }
  return true;
}

async function listFilesRecursive(rootDir, prefix = '') {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort();
}

export async function buildHisabiqDemo({
  frontendDir = 'frontend/hisabiq-ui',
  outputDir = '.wrangler/hisabiq-demo-dist',
  configPath = 'wrangler.demo.jsonc',
  signupUrl = process.env.VITE_HISABIQ_DEMO_SIGNUP_URL || 'https://pos.myhisabiq.com/signup',
} = {}) {
  const cfg = JSON.parse(await readFile(resolve(configPath), 'utf8'));
  validateDemoWorkerConfig(cfg);

  const srcRoot = resolve(frontendDir);
  const outRoot = resolve(outputDir);
  await rm(outRoot, { recursive: true, force: true });
  await mkdir(outRoot, { recursive: true });

  const viteBin = join(srcRoot, 'node_modules', '.bin', 'vite');
  await execFileAsync(viteBin, ['build', '--base=/', `--outDir=${outRoot}`, '--emptyOutDir'], {
    cwd: srcRoot,
    env: {
      ...process.env,
      VITE_HISABIQ_INTEGRATION_MODE: 'preview',
      VITE_HISABIQ_DEMO_SIGNUP_URL: signupUrl,
    },
    maxBuffer: 16 * 1024 * 1024,
  });

  const relFiles = await listFilesRecursive(outRoot);
  const hash = createHash('sha256');
  for (const rel of relFiles) {
    hash.update(rel);
    hash.update(await readFile(join(outRoot, rel)));
  }
  const version = hash.digest('hex').slice(0, 12);

  await writeFile(
    join(outRoot, 'demo-manifest.json'),
    JSON.stringify(
      {
        version,
        mode: 'preview',
        database: 'none-browser-only',
        assetCount: relFiles.length,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  return { version, outputDir: outRoot, assetCount: relFiles.length };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildHisabiqDemo()
    .then(res => {
      process.stdout.write(
        `HisabIQ Interactive Demo built (${res.version}): ${res.assetCount} assets -> ${res.outputDir}\n`,
      );
    })
    .catch(err => {
      process.stderr.write(`HisabIQ Interactive Demo build failed: ${err?.message || err}\n`);
      process.exitCode = 1;
    });
}
