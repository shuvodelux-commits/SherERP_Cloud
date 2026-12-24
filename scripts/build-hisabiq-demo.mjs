#!/usr/bin/env node
/**
 * Builds the isolated Gated Interactive HisabIQ Demo Preview bundle
 * into `.wrangler/hisabiq-demo-dist/` (gitignored) with
 * `VITE_HISABIQ_INTEGRATION_MODE=preview`.
 *
 * Strictly isolated from production `shererp` (`dist-owner/hisabiq`),
 * production Control/Shop D1 databases, KV, and `wrangler.preview.jsonc` (`dist/`).
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  isValidClarityProjectId,
  isValidPosthogHost,
  isValidPosthogPublicKey,
} from '../src/runtime/ux-analytics-config.ts';

const execFileAsync = promisify(execFile);

const ALLOWED_DEMO_CONFIG_KEYS = new Set([
  'name',
  'main',
  'compatibility_date',
  'workers_dev',
  'preview_urls',
  'keep_vars',
  'assets',
  'ratelimits',
  'vars',
  'd1_databases',
]);
const ALLOWED_DEMO_ASSET_KEYS = new Set([
  'directory',
  'binding',
  'run_worker_first',
  'not_found_handling',
]);
const ALLOWED_DEMO_VAR_KEYS = new Set([
  'EMAIL_PROVIDER',
  'EMAIL_FROM',
  'EMAIL_FROM_NAME',
  'TURNSTILE_SITE_KEY',
  'DEMO_SIGNUP_URL',
  'DEMO_UX_ANALYTICS_ENABLED',
  'UX_CLARITY_PROJECT_ID',
  'UX_POSTHOG_PUBLIC_KEY',
  'UX_POSTHOG_HOST',
]);
const FORBIDDEN_DEMO_WORKER_NAMES = new Set([
  'shererp',
  'shererp-cloud',
  'shererp-cloud-staging',
  'admin',
  'admin-hisabiq',
  'hisabiq',
]);
const FORBIDDEN_PROD_DB_RE = /^(?:shererp-|hisabiq-control|hisabiq-shop-)/i;

/**
 * Validates that `wrangler.demo.jsonc` remains strictly isolated from production
 * Workers, production Control/Shop D1s, KV namespaces, and plaintext secrets.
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

  if (config.vars !== undefined) {
    if (!config.vars || typeof config.vars !== 'object' || Array.isArray(config.vars)) {
      throw new Error('Invalid demo vars object');
    }
    for (const [k, v] of Object.entries(config.vars)) {
      if (!ALLOWED_DEMO_VAR_KEYS.has(k) || typeof v !== 'string') {
        throw new Error(`Unexpected demo var field: ${k}`);
      }
      if (k === 'DEMO_UX_ANALYTICS_ENABLED' && v !== 'true' && v !== 'false') {
        throw new Error('Invalid DEMO_UX_ANALYTICS_ENABLED value');
      }
      if (k === 'UX_CLARITY_PROJECT_ID' && v !== '' && !isValidClarityProjectId(v)) {
        throw new Error('Invalid UX_CLARITY_PROJECT_ID value');
      }
      if (k === 'UX_POSTHOG_PUBLIC_KEY' && v !== '' && !isValidPosthogPublicKey(v)) {
        throw new Error('Invalid UX_POSTHOG_PUBLIC_KEY value');
      }
      if (k === 'UX_POSTHOG_HOST' && v !== '' && !isValidPosthogHost(v)) {
        throw new Error('Invalid UX_POSTHOG_HOST value');
      }
    }
  }

  if (config.ratelimits !== undefined) {
    if (!Array.isArray(config.ratelimits) || config.ratelimits.some((r) => r?.name !== 'DEMO_OTP_LIMITER')) {
      throw new Error('Demo ratelimits may only bind DEMO_OTP_LIMITER');
    }
  }

  if (config.d1_databases !== undefined) {
    if (!Array.isArray(config.d1_databases) || config.d1_databases.length > 1) {
      throw new Error('Demo Worker may bind at most one isolated DEMO_DB');
    }
    for (const db of config.d1_databases) {
      if (db?.binding !== 'DEMO_DB' || typeof db?.database_name !== 'string' || FORBIDDEN_PROD_DB_RE.test(db.database_name)) {
        throw new Error('Demo Worker must never bind production Control or Shop D1 databases');
      }
    }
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
        gated: 'gmail-otp-bd-mobile-single-category',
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
