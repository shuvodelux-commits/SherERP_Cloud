#!/usr/bin/env node
/**
 * M03 Admin Control Center Cloudflare Workers Builds release generator.
 *
 * Generates `.wrangler/admin-control-deploy.jsonc` and
 * `.wrangler/admin-control-entry.mjs` (gitignored) during Cloudflare Workers
 * Builds on `main` using Build Environment Variables so operators can deploy
 * `admin` directly from GitHub with zero PC CLI:
 *
 * - Entrypoint: `.wrangler/admin-control-entry.mjs` wrapping
 *   `src/m03-platform-control-center-worker.js` and injecting the bundled
 *   `SHOP_BOOTSTRAP_MIGRATION_SQL` statements so approving a pool shop
 *   automatically initializes its Shop D1 schema in-Worker without manual SQL.
 * - `keep_vars: true` + omitted `vars`: preserves 100% of Cloudflare Dashboard
 *   runtime environment variables (feature flags, origins, Brevo/Resend config,
 *   `SHOP_POOL_INVENTORY`) and secrets (`BREVO_API_KEY`, `PLATFORM_TOTP_SECRET`).
 * - Declaratively attaches `CONTROL_DB`, optional `PLATFORM_PILOT_DB`, and
 *   optional `SHOP_POOL_01..09` D1 bindings so Wrangler never wipes Dashboard
 *   D1 bindings on re-deploy.
 *
 * Zero network calls, zero remote D1 writes, zero secrets in output or errors.
 */
import { lstat, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCloudflarePreviewConfig } from './check-cloudflare-preview.mjs';
import { OWNER_READY_SHOP_MIGRATION_PLAN } from '../src/db/m03-owner-ready-shop-migrations.ts';
import { splitSqlStatements } from '../src/provisioning/shop-pool-bootstrap.ts';
import {
  buildPortableAdminConfig,
  parsePortableAccountConfigJson,
} from './portable-account-config.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const TARGET_RELATIVE_PATH = '.wrangler/admin-control-deploy.jsonc';
export const ENTRY_RELATIVE_PATH = '.wrangler/admin-control-entry.mjs';
export const APPROVAL_TOKEN = 'ADMIN_CONTROL_MVP_APPROVED';

const ACCOUNT_RE = /^[a-f0-9]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SLUG_RE = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DB_NAME_RE = /^[a-z](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;
const NAMESPACE_RE = /^[1-9][0-9]{0,15}$/;
const EXTRA_SHOP_MIGRATION_RE = /^(?:001[0-9]|002[0-9]|003[0-9]|004[0-9])_[a-z0-9_]+\.sql$/;
const ADDITIVE_UPGRADE_MIGRATION_RE = /^(?:003[1-9]|004[0-9])_[a-z0-9_]+\.sql$/;
const FORBIDDEN_WORKER_NAMES = new Set(['hisabiq', 'shererp', 'shererp-cloud', 'shererp-cloud-staging']);

function fail(code) {
  const err = new TypeError(`Admin Control Center deployment blocked: ${code}`);
  err.code = code;
  throw err;
}

function isNonZeroUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value) && !/^0+-0+-0+-0+-0+$/.test(value);
}

/**
 * Loads the complete Shop D1 SQL bootstrap statements from checked-in repo
 * migrations: `identitySql` (`0001_shop_identity.sql`) + `schemaSql`
 * (remaining 12 `OWNER_READY_SHOP_MIGRATION_PLAN` files + `0010`..`0039` in
 * `staging-migrations/shop-owner-write/`) + `upgradeSql` (idempotent `0031`..`0039`
 * additive upgrades for already-initialized shops).
 */
export async function loadShopBootstrapSql(sourceRoot = ROOT) {
  const resolved = resolve(sourceRoot);
  const identityFile = OWNER_READY_SHOP_MIGRATION_PLAN[0]?.name;
  if (!identityFile) fail('ADMIN_BUILD_SOURCE_MISSING');
  const identityRaw = await readFile(join(resolved, identityFile), 'utf8');
  const identitySql = splitSqlStatements(identityRaw);

  const schemaFiles = OWNER_READY_SHOP_MIGRATION_PLAN.slice(1).map(step => step.name);
  const ownerWriteDir = join(resolved, 'staging-migrations', 'shop-owner-write');
  const allExtraNames = (await readdir(ownerWriteDir))
    .filter(name => EXTRA_SHOP_MIGRATION_RE.test(name))
    .sort();
  const extraFiles = allExtraNames.map(name => `staging-migrations/shop-owner-write/${name}`);

  const seen = new Set([identityFile, ...schemaFiles]);
  for (const rel of extraFiles) {
    if (!seen.has(rel)) {
      seen.add(rel);
      schemaFiles.push(rel);
    }
  }

  const schemaSql = [];
  const upgradeSql = [];
  for (const rel of schemaFiles) {
    const raw = await readFile(join(resolved, rel), 'utf8');
    const stmts = splitSqlStatements(raw);
    schemaSql.push(...stmts);
    const base = rel.split('/').pop() || '';
    if (ADDITIVE_UPGRADE_MIGRATION_RE.test(base)) {
      upgradeSql.push(...stmts);
    }
  }

  if (identitySql.length === 0 || schemaSql.length === 0) {
    fail('ADMIN_BUILD_SOURCE_MISSING');
  }
  return { identitySql, schemaSql, upgradeSql };
}

function parsePoolBindings(raw, usedBindings, usedDbNames, usedDbIds) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return [];
  if (typeof raw !== 'string' || raw.length > 8192) fail('ADMIN_SHOP_POOL_INVALID');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('ADMIN_SHOP_POOL_INVALID');
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 9) {
    fail('ADMIN_SHOP_POOL_INVALID');
  }
  const out = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('ADMIN_SHOP_POOL_INVALID');
    const binding = typeof item.binding === 'string' ? item.binding.trim() : '';
    const dbName = typeof item.database_name === 'string'
      ? item.database_name.trim()
      : (typeof item.databaseName === 'string' ? item.databaseName.trim() : '');
    const dbId = typeof item.database_id === 'string'
      ? item.database_id.trim().toLowerCase()
      : (typeof item.databaseId === 'string' ? item.databaseId.trim().toLowerCase() : '');

    if (!POOL_BINDING_RE.test(binding) || !DB_NAME_RE.test(dbName) || !isNonZeroUuid(dbId)) {
      fail('ADMIN_SHOP_POOL_INVALID');
    }
    if (usedBindings.has(binding) || usedDbNames.has(dbName) || usedDbIds.has(dbId)) {
      fail('ADMIN_SHOP_POOL_DUPLICATE');
    }
    usedBindings.add(binding);
    usedDbNames.add(dbName);
    usedDbIds.add(dbId);
    out.push({
      binding,
      database_name: dbName,
      database_id: dbId,
      remote: false,
    });
  }
  return out;
}

export function buildAdminControlDeployment(env) {
  if (!env || typeof env !== 'object') fail('ADMIN_BUILD_CI_REQUIRED');
  if (env.WORKERS_CI !== '1') fail('ADMIN_BUILD_CI_REQUIRED');
  if (env.WORKERS_CI_BRANCH !== 'main') fail('ADMIN_BUILD_BRANCH_NOT_MAIN');

  // Portable single-variable mode: one secret-free HISABIQ_DEPLOY_CONFIG_JSON
  // replaces all per-binding and per-flag Build/Dashboard settings on any account.
  if (typeof env.HISABIQ_DEPLOY_CONFIG_JSON === 'string' && env.HISABIQ_DEPLOY_CONFIG_JSON.trim()) {
    let portable;
    try {
      portable = parsePortableAccountConfigJson(env.HISABIQ_DEPLOY_CONFIG_JSON);
    } catch {
      fail('ADMIN_PORTABLE_CONFIG_INVALID');
    }
    if (
      typeof env.CLOUDFLARE_ACCOUNT_ID === 'string' &&
      env.CLOUDFLARE_ACCOUNT_ID.trim() &&
      env.CLOUDFLARE_ACCOUNT_ID.trim().toLowerCase() !== portable.accountId
    ) {
      fail('ADMIN_ACCOUNT_ID_MISMATCH');
    }
    return buildPortableAdminConfig(portable, { configInWranglerDir: true });
  }

  if (env.ADMIN_CONTROL_RELEASE !== APPROVAL_TOKEN) fail('ADMIN_BUILD_APPROVAL_REQUIRED');

  const workerName = typeof env.ADMIN_WORKER_NAME === 'string' && env.ADMIN_WORKER_NAME.trim()
    ? env.ADMIN_WORKER_NAME.trim()
    : 'admin-hisabiq';
  if (!SLUG_RE.test(workerName) || FORBIDDEN_WORKER_NAMES.has(workerName)) {
    fail('ADMIN_WORKER_NAME_INVALID');
  }

  let accountId;
  if (typeof env.ADMIN_ACCOUNT_ID === 'string' && env.ADMIN_ACCOUNT_ID.trim()) {
    const candidate = env.ADMIN_ACCOUNT_ID.trim().toLowerCase();
    if (!ACCOUNT_RE.test(candidate) || /^0+$/.test(candidate)) fail('ADMIN_ACCOUNT_ID_INVALID');
    if (typeof env.CLOUDFLARE_ACCOUNT_ID === 'string' && env.CLOUDFLARE_ACCOUNT_ID.trim() &&
        env.CLOUDFLARE_ACCOUNT_ID.trim().toLowerCase() !== candidate) {
      fail('ADMIN_ACCOUNT_ID_MISMATCH');
    }
    accountId = candidate;
  }

  const controlDbName = typeof env.ADMIN_CONTROL_DB_NAME === 'string' ? env.ADMIN_CONTROL_DB_NAME.trim() : '';
  const controlDbId = typeof env.ADMIN_CONTROL_DB_ID === 'string' ? env.ADMIN_CONTROL_DB_ID.trim().toLowerCase() : '';
  if (!DB_NAME_RE.test(controlDbName) || !isNonZeroUuid(controlDbId)) {
    fail('ADMIN_CONTROL_DB_INVALID');
  }

  const usedBindings = new Set(['CONTROL_DB']);
  const usedDbNames = new Set([controlDbName]);
  const usedDbIds = new Set([controlDbId]);

  const d1Databases = [
    {
      binding: 'CONTROL_DB',
      database_name: controlDbName,
      database_id: controlDbId,
      migrations_dir: '../staging-migrations/platform-onboarding',
      remote: false,
    },
  ];

  const hasPilotName = typeof env.ADMIN_PILOT_DB_NAME === 'string' && env.ADMIN_PILOT_DB_NAME.trim().length > 0;
  const hasPilotId = typeof env.ADMIN_PILOT_DB_ID === 'string' && env.ADMIN_PILOT_DB_ID.trim().length > 0;
  if (hasPilotName !== hasPilotId) fail('ADMIN_PILOT_DB_INVALID');
  if (hasPilotName && hasPilotId) {
    const pilotName = env.ADMIN_PILOT_DB_NAME.trim();
    const pilotId = env.ADMIN_PILOT_DB_ID.trim().toLowerCase();
    if (!DB_NAME_RE.test(pilotName) || !isNonZeroUuid(pilotId) ||
        usedDbNames.has(pilotName) || usedDbIds.has(pilotId)) {
      fail('ADMIN_PILOT_DB_INVALID');
    }
    usedBindings.add('PLATFORM_PILOT_DB');
    usedDbNames.add(pilotName);
    usedDbIds.add(pilotId);
    d1Databases.push({
      binding: 'PLATFORM_PILOT_DB',
      database_name: pilotName,
      database_id: pilotId,
      migrations_dir: '../staging-migrations/shop-identity',
      remote: false,
    });
  }

  const hasDemoName = typeof env.ADMIN_DEMO_DB_NAME === 'string' && env.ADMIN_DEMO_DB_NAME.trim().length > 0;
  const hasDemoId = typeof env.ADMIN_DEMO_DB_ID === 'string' && env.ADMIN_DEMO_DB_ID.trim().length > 0;
  if (hasDemoName !== hasDemoId) fail('ADMIN_DEMO_DB_INVALID');
  if (hasDemoName && hasDemoId) {
    const demoName = env.ADMIN_DEMO_DB_NAME.trim();
    const demoId = env.ADMIN_DEMO_DB_ID.trim().toLowerCase();
    if (!DB_NAME_RE.test(demoName) || !isNonZeroUuid(demoId) ||
        usedDbNames.has(demoName) || usedDbIds.has(demoId)) {
      fail('ADMIN_DEMO_DB_INVALID');
    }
    usedBindings.add('DEMO_DB');
    usedDbNames.add(demoName);
    usedDbIds.add(demoId);
    d1Databases.push({
      binding: 'DEMO_DB',
      database_name: demoName,
      database_id: demoId,
      remote: false,
    });
  }

  const poolBindings = parsePoolBindings(
    env.ADMIN_SHOP_POOL_BINDINGS,
    usedBindings,
    usedDbNames,
    usedDbIds,
  );
  d1Databases.push(...poolBindings);

  const rateLimitNamespace = typeof env.ADMIN_RATE_LIMIT_NAMESPACE === 'string' &&
      env.ADMIN_RATE_LIMIT_NAMESPACE.trim()
    ? env.ADMIN_RATE_LIMIT_NAMESPACE.trim()
    : '658957';
  if (!NAMESPACE_RE.test(rateLimitNamespace)) fail('ADMIN_RATE_LIMIT_INVALID');

  const config = {
    name: workerName,
    ...(accountId ? { account_id: accountId } : {}),
    main: 'admin-control-entry.mjs',
    compatibility_date: '2026-11-14',
    workers_dev: true,
    preview_urls: false,
    keep_vars: true,
    observability: {
      enabled: true,
      logs: { enabled: true, invocation_logs: true },
      traces: { enabled: true },
    },
    assets: {
      directory: '../dist-admin',
      binding: 'ASSETS',
      run_worker_first: true,
      html_handling: 'none',
    },
    d1_databases: d1Databases,
    ratelimits: [
      {
        name: 'PLATFORM_INGRESS',
        namespace_id: rateLimitNamespace,
        simple: {
          limit: 20,
          period: 60,
        },
      },
    ],
  };

  return config;
}

async function writeFilePrivateIdempotent(targetPath, contents, errorLabel) {
  try {
    const st = await lstat(targetPath);
    if (!st.isFile() || st.isSymbolicLink() || (await readFile(targetPath, 'utf8')) !== contents) {
      throw new Error(errorLabel);
    }
    return targetPath;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    await writeFile(targetPath, contents, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST' || (await readFile(targetPath, 'utf8')) !== contents) {
      throw new Error(errorLabel);
    }
  }
  return targetPath;
}

export async function writeAdminControlDeployment(env, root = ROOT, { sourceRoot = ROOT } = {}) {
  const config = buildAdminControlDeployment(env);
  const bootstrapSql = await loadShopBootstrapSql(sourceRoot);
  const resolvedRoot = resolve(root);
  const targetPath = join(resolvedRoot, TARGET_RELATIVE_PATH);
  const entryPath = join(resolvedRoot, ENTRY_RELATIVE_PATH);
  const contents = JSON.stringify(config, null, 2) + '\n';
  const entryContents = [
    '// Generated by scripts/build-admin-control-deploy.mjs (gitignored).',
    "import controlCenterWorker from '../src/m03-platform-control-center-worker.js';",
    `const SHOP_BOOTSTRAP_MIGRATION_SQL = Object.freeze(${JSON.stringify(bootstrapSql)});`,
    'export default {',
    '  fetch(request, env, ctx) {',
    '    return controlCenterWorker.fetch(request, { ...env, SHOP_BOOTSTRAP_MIGRATION_SQL }, ctx);',
    '  },',
    '};',
    '',
  ].join('\n');

  await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
  await writeFilePrivateIdempotent(entryPath, entryContents, 'Refusing to overwrite existing admin-control entry');
  await writeFilePrivateIdempotent(targetPath, contents, 'Refusing to overwrite existing admin-control configuration');
  return targetPath;
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--generate') {
    fail('ADMIN_BUILD_USAGE_INVALID');
  }
  const preview = JSON.parse(await readFile(join(ROOT, 'wrangler.preview.jsonc'), 'utf8'));
  validateCloudflarePreviewConfig(preview);

  for (const rel of [
    'src/m03-platform-control-center-worker.js',
    'frontend/platform-auth/index.html',
    'frontend/platform-auth/platform-auth.css',
    'frontend/platform-auth/platform-auth.js',
  ]) {
    const info = await stat(join(ROOT, rel)).catch(() => null);
    if (!info?.isFile()) fail('ADMIN_BUILD_SOURCE_MISSING');
  }

  await writeAdminControlDeployment(process.env);
  process.stdout.write(
    `Admin Control Center deploy config written to ${TARGET_RELATIVE_PATH} (keep_vars: true; Shop D1 bootstrap SQL bundled)\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const code = typeof error?.code === 'string' ? error.code : 'ADMIN_BUILD_FAILED';
    process.stderr.write(`Admin Control Center build blocked (${code}; private values withheld)\n`);
    process.exitCode = 1;
  });
}
