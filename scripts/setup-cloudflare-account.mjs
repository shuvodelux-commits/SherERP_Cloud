#!/usr/bin/env node
/**
 * M03 Portable Cloudflare Account Bootstrapper — 1-Command Account Setup.
 *
 * Provisions an entire Cloudflare account for SherERP / HisabIQ automatically
 * from a minimal `.env.account` containing ONLY human-owned credentials
 * (`CLOUDFLARE_API_TOKEN`, `GOOGLE_CLIENT_ID`, and optional email/SMS keys):
 *
 *   npm run setup:account -- --plan                 # Read-only preview (no writes)
 *   npm run setup:account -- --apply                # Full idempotent provision & deploy
 *   npm run setup:account -- --export-builds-config # Print 1-var HISABIQ_DEPLOY_CONFIG_JSON
 *
 * Automated steps on `--apply`:
 *   1. Auto-discovers Cloudflare Account ID & `*.workers.dev` subdomain
 *   2. Creates missing D1 databases (`CONTROL_DB`, `PLATFORM_PILOT_DB`, `SHOP_POOL_01..0N`)
 *   3. Idempotently runs all Control D1 migrations (`CONTROL_D1_MIGRATIONS`) + PRAGMA integrity checks
 *   4. Idempotently bootstraps Pilot Shop D1 (`shop_identity` + Shop ERP migrations)
 *   5. Saves secret-free state to gitignored `.wrangler/account-deploy-config.json` (0600)
 *   6. Builds Admin & Owner frontends (`build:admin-frontend` + `build:hisabiq-ui` + `build:owner-frontend`)
 *   7. Writes Admin & Owner Wrangler configs + bundled Shop bootstrap SQL entry
 *   8. Deploys both `admin` and `shererp` Workers with all bindings & runtime vars
 *   9. Uploads provided secrets (`BREVO_API_KEY`, `RESEND_API_KEY`, `SMS_API_KEY`) via stdin
 *  10. Prints the single `HISABIQ_DEPLOY_CONFIG_JSON` variable for GitHub Workers Builds
 */
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitSqlStatements } from '../src/provisioning/shop-pool-bootstrap.ts';
import { loadShopBootstrapSql } from './build-admin-control-deploy.mjs';
import {
  buildPortableAdminConfig,
  buildPortableOwnerConfig,
  CONTROL_D1_MIGRATIONS,
  DEFAULT_ADMIN_RATE_LIMIT_NAMESPACE,
  DEFAULT_OWNER_RATE_LIMIT_NAMESPACE,
  PORTABLE_CONFIG_VERSION,
  serializeDeployConfig,
  validatePortableAccountConfig,
} from './portable-account-config.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const WRANGLER_SPEC = 'wrangler@4.161.0';
const STATE_FILE_REL = '.wrangler/account-deploy-config.json';

/** Parses a dotenv-style file without printing or evaluating shell expressions. */
export function parseDotEnv(content) {
  const out = {};
  if (typeof content !== 'string') return out;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Z0-9_]+$/i.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

export function resolveSetupOptions(rawEnv = {}) {
  const get = (key, fallback = '') => {
    const val = rawEnv[key];
    return typeof val === 'string' && val.trim() ? val.trim() : fallback;
  };

  const apiToken = get('CLOUDFLARE_API_TOKEN');
  const googleClientId = get('GOOGLE_CLIENT_ID') || get('PLATFORM_OWNER_CLIENT_ID');
  const brevoApiKey = get('BREVO_API_KEY');
  const resendApiKey = get('RESEND_API_KEY');
  const smsApiKey = get('SMS_API_KEY');
  const smsSenderId = get('SMS_SENDER_ID');

  const explicitEmailProvider = get('EMAIL_PROVIDER').toLowerCase();
  const emailProvider = explicitEmailProvider ||
    (resendApiKey ? 'resend' : (brevoApiKey ? 'brevo' : 'disabled'));
  const emailFrom = get('EMAIL_FROM');
  const emailFromName = get('EMAIL_FROM_NAME', 'HisabIQ');

  const rawPoolSize = Number.parseInt(get('POOL_SIZE', '3'), 10);
  const poolSize = Number.isSafeInteger(rawPoolSize) && rawPoolSize >= 0 && rawPoolSize <= 8
    ? rawPoolSize
    : 3;

  return {
    apiToken,
    googleClientId,
    accountId: get('CLOUDFLARE_ACCOUNT_ID').toLowerCase(),
    workersSubdomain: get('WORKERS_SUBDOMAIN').toLowerCase(),
    adminWorkerName: get('ADMIN_WORKER_NAME', 'admin').toLowerCase(),
    ownerWorkerName: get('OWNER_WORKER_NAME', 'shererp').toLowerCase(),
    adminCustomDomain: get('ADMIN_CUSTOM_DOMAIN').toLowerCase(),
    ownerCustomDomain: get('OWNER_CUSTOM_DOMAIN').toLowerCase(),
    controlDbName: get('CONTROL_DB_NAME', 'hisabiq-control-db').toLowerCase(),
    pilotDbName: get('PILOT_DB_NAME', 'hisabiq-shop-001').toLowerCase(),
    poolDbPrefix: get('POOL_DB_PREFIX', 'hisabiq-shop-pool').toLowerCase(),
    poolSize,
    provisioningMode: get('D1_PROVISION_MODE', 'pool').toLowerCase(),
    emailProvider,
    emailFrom,
    emailFromName,
    smsProvider: get('SMS_PROVIDER', 'disabled').toLowerCase(),
    adminRateLimitNamespace: get('ADMIN_RATE_LIMIT_NAMESPACE', DEFAULT_ADMIN_RATE_LIMIT_NAMESPACE),
    ownerRateLimitNamespace: get('OWNER_RATE_LIMIT_NAMESPACE', DEFAULT_OWNER_RATE_LIMIT_NAMESPACE),
    secrets: {
      ...(brevoApiKey ? { BREVO_API_KEY: brevoApiKey } : {}),
      ...(resendApiKey ? { RESEND_API_KEY: resendApiKey } : {}),
      ...(smsApiKey ? { SMS_API_KEY: smsApiKey } : {}),
      ...(smsSenderId ? { SMS_SENDER_ID: smsSenderId } : {}),
    },
  };
}

function createCloudflareClient(apiToken, fetchImpl = globalThis.fetch) {
  if (!apiToken) throw new Error('CLOUDFLARE_API_TOKEN is required.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch implementation unavailable.');

  async function request(method, path, body) {
    const res = await fetchImpl(`${CF_API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok || payload?.success !== true) {
      const firstErr = payload?.errors?.[0]?.message || `HTTP ${res.status}`;
      throw new Error(`Cloudflare API ${method} ${path} failed: ${firstErr}`);
    }
    return payload.result;
  }

  return {
    async listAccounts() {
      const result = await request('GET', '/accounts?per_page=20');
      return Array.isArray(result) ? result : [];
    },
    async getWorkersSubdomain(accountId) {
      const result = await request('GET', `/accounts/${accountId}/workers/subdomain`);
      return typeof result?.subdomain === 'string' ? result.subdomain.trim().toLowerCase() : '';
    },
    async listD1Databases(accountId) {
      const result = await request('GET', `/accounts/${accountId}/d1/database?per_page=100`);
      return Array.isArray(result) ? result : [];
    },
    async createD1Database(accountId, name) {
      const result = await request('POST', `/accounts/${accountId}/d1/database`, { name });
      return { name: result.name || name, uuid: result.uuid };
    },
    async queryD1(accountId, databaseId, sql, params = []) {
      const result = await request(
        'POST',
        `/accounts/${accountId}/d1/database/${databaseId}/query`,
        params.length > 0 ? { sql, params } : { sql },
      );
      const rows = Array.isArray(result) ? result : [result];
      if (rows.some(r => r?.success === false)) {
        throw new Error(`D1 query failed on ${databaseId}`);
      }
      return rows;
    },
    async putWorkerSecret(accountId, workerName, secretName, secretValue) {
      await request('PUT', `/accounts/${accountId}/workers/scripts/${workerName}/secrets`, {
        name: secretName,
        text: secretValue,
        type: 'secret_text',
      });
    },
  };
}

function defaultExec(cmd, args, { cwd, env } = {}) {
  const res = spawnSync(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim().slice(0, 400);
    throw new Error(`Command failed (${cmd} ${args.join(' ')}): ${detail}`);
  }
  return res.stdout || '';
}

async function ensureD1Database(cf, accountId, existingByName, name) {
  const found = existingByName.get(name);
  if (found?.uuid) {
    return { name, id: found.uuid.toLowerCase(), created: false };
  }
  const created = await cf.createD1Database(accountId, name);
  if (!created?.uuid) throw new Error(`Cloudflare did not return UUID for D1 database ${name}`);
  const id = created.uuid.toLowerCase();
  existingByName.set(name, { name, uuid: id });
  return { name, id, created: true };
}

async function readExistingTableNames(cf, accountId, databaseId) {
  const res = await cf.queryD1(
    accountId,
    databaseId,
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  );
  const rows = res[0]?.results || [];
  return new Set(rows.map(r => r.name));
}

async function applyStatementsViaD1Api(cf, accountId, databaseId, statements, chunkSize = 20) {
  let executed = 0;
  for (let i = 0; i < statements.length; i += chunkSize) {
    const slice = statements.slice(i, i + chunkSize);
    const joined = slice.map(s => (s.endsWith(';') ? s : `${s};`)).join('\n');
    await cf.queryD1(accountId, databaseId, joined);
    executed += slice.length;
  }
  return executed;
}

async function migrateControlDatabase(cf, accountId, controlDbId, sourceRoot) {
  const tables = await readExistingTableNames(cf, accountId, controlDbId);
  const applied = [];
  const skipped = [];

  for (const step of CONTROL_D1_MIGRATIONS) {
    if (tables.has(step.table)) {
      skipped.push(step.path);
      continue;
    }
    const rawSql = await readFile(join(sourceRoot, step.path), 'utf8');
    const statements = splitSqlStatements(rawSql);
    await applyStatementsViaD1Api(cf, accountId, controlDbId, statements, 15);
    applied.push(step.path);
    tables.add(step.table);
  }

  const check = await cf.queryD1(accountId, controlDbId, 'PRAGMA quick_check; PRAGMA foreign_key_check;');
  const quickOk = check[0]?.results?.[0]?.quick_check === 'ok';
  const fkRows = check[1]?.results || [];
  if (!quickOk || fkRows.length > 0) {
    throw new Error('Control D1 integrity check failed after migration.');
  }
  return { applied, skipped };
}

async function bootstrapPilotShopDatabase(cf, accountId, pilotDbId, sourceRoot) {
  const sqlBundle = await loadShopBootstrapSql(sourceRoot);
  const tables = await readExistingTableNames(cf, accountId, pilotDbId);

  if (!tables.has('shop_identity')) {
    await applyStatementsViaD1Api(cf, accountId, pilotDbId, sqlBundle.identitySql, 15);
    tables.add('shop_identity');
  }

  const existingIdRes = await cf.queryD1(
    accountId,
    pilotDbId,
    'SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1 LIMIT 1',
  );
  const existingIdentity = existingIdRes[0]?.results?.[0] || null;

  let shopId;
  let marker;
  if (existingIdentity?.shop_id && existingIdentity?.database_marker) {
    if (existingIdentity.database_id && existingIdentity.database_id.toLowerCase() !== pilotDbId) {
      throw new Error('Existing pilot shop_identity database_id does not match target D1 UUID.');
    }
    shopId = existingIdentity.shop_id.toLowerCase();
    marker = existingIdentity.database_marker.toLowerCase();
  } else {
    shopId = crypto.randomUUID();
    marker = crypto.randomUUID();
    await cf.queryD1(
      accountId,
      pilotDbId,
      'INSERT INTO shop_identity (singleton, shop_id, database_id, database_marker) VALUES (1, ?, ?, ?)',
      [shopId, pilotDbId, marker],
    );
  }

  let bootstrapped = false;
  if (!tables.has('shop_owner_write_grant') || !tables.has('owner_staff_sessions')) {
    await applyStatementsViaD1Api(cf, accountId, pilotDbId, sqlBundle.schemaSql, 20);
    bootstrapped = true;
  }

  const check = await cf.queryD1(accountId, pilotDbId, 'PRAGMA quick_check; PRAGMA foreign_key_check;');
  const quickOk = check[0]?.results?.[0]?.quick_check === 'ok';
  const fkRows = check[1]?.results || [];
  if (!quickOk || fkRows.length > 0) {
    throw new Error('Pilot Shop D1 integrity check failed after bootstrap.');
  }

  return { shopId, marker, bootstrapped, sqlBundle };
}

/**
 * Executes the portable Cloudflare account setup (`plan`, `apply`, or `export`).
 * Injectable `fetchImpl` and `execImpl` make the entire orchestrator testable offline.
 */
export async function runAccountSetup({
  mode = 'plan',
  env = {},
  root = ROOT,
  sourceRoot = ROOT,
  fetchImpl = globalThis.fetch,
  execImpl = defaultExec,
  skipBuild = false,
  skipDeploy = false,
} = {}) {
  const resolvedRoot = resolve(root);
  const resolvedSource = resolve(sourceRoot);
  const statePath = join(resolvedRoot, STATE_FILE_REL);

  if (mode === 'export') {
    const raw = await readFile(statePath, 'utf8');
    const cfg = validatePortableAccountConfig(JSON.parse(raw));
    return {
      mode: 'export',
      statePath,
      config: cfg,
      buildsConfigJson: serializeDeployConfig(cfg),
    };
  }

  const opts = resolveSetupOptions(env);
  if (!opts.googleClientId) {
    throw new Error('GOOGLE_CLIENT_ID is required (your *.apps.googleusercontent.com OAuth Web Client ID).');
  }

  if (mode === 'plan') {
    const poolNames = Array.from(
      { length: opts.poolSize },
      (_, i) => `${opts.poolDbPrefix}-${String(i + 1).padStart(2, '0')}`,
    );
    return {
      mode: 'plan',
      accountId: opts.accountId || '(auto-discover from CLOUDFLARE_API_TOKEN)',
      workersSubdomain: opts.workersSubdomain || '(auto-discover from Cloudflare API)',
      workers: { admin: opts.adminWorkerName, owner: opts.ownerWorkerName },
      customDomains: {
        admin: opts.adminCustomDomain || null,
        owner: opts.ownerCustomDomain || null,
      },
      d1Databases: {
        control: opts.controlDbName,
        pilot: opts.pilotDbName,
        pool: poolNames,
      },
      controlMigrationsCount: CONTROL_D1_MIGRATIONS.length,
      emailProvider: opts.emailProvider,
      provisioningMode: opts.provisioningMode,
      smsProvider: opts.smsProvider,
      secretsToUpload: Object.keys(opts.secrets),
    };
  }

  if (mode !== 'apply') {
    throw new Error(`Unsupported setup mode: ${mode}`);
  }

  const cf = createCloudflareClient(opts.apiToken, fetchImpl);

  // 1. Resolve Cloudflare Account ID & workers.dev subdomain
  let accountId = opts.accountId;
  if (!accountId) {
    const accounts = await cf.listAccounts();
    if (accounts.length === 0) throw new Error('No Cloudflare accounts accessible with CLOUDFLARE_API_TOKEN.');
    if (accounts.length > 1) {
      throw new Error('Multiple Cloudflare accounts found; set CLOUDFLARE_ACCOUNT_ID in .env.account.');
    }
    accountId = String(accounts[0].id || '').trim().toLowerCase();
  }

  let workersSubdomain = opts.workersSubdomain;
  if (!workersSubdomain && (!opts.adminCustomDomain || !opts.ownerCustomDomain)) {
    workersSubdomain = await cf.getWorkersSubdomain(accountId);
    if (!workersSubdomain) {
      throw new Error('Could not auto-discover workers.dev subdomain; set WORKERS_SUBDOMAIN in .env.account.');
    }
  }

  // 2. Ensure all D1 databases exist (idempotent)
  const existingDbs = await cf.listD1Databases(accountId);
  const existingByName = new Map(existingDbs.map(db => [String(db.name || '').toLowerCase(), db]));

  const controlDb = await ensureD1Database(cf, accountId, existingByName, opts.controlDbName);
  const pilotDb = await ensureD1Database(cf, accountId, existingByName, opts.pilotDbName);

  const poolSlots = [];
  for (let i = 1; i <= opts.poolSize; i += 1) {
    const suffix = String(i).padStart(2, '0');
    const name = `${opts.poolDbPrefix}-${suffix}`;
    const db = await ensureD1Database(cf, accountId, existingByName, name);
    poolSlots.push({
      binding: `SHOP_POOL_${suffix}`,
      database_name: db.name,
      database_id: db.id,
      created: db.created,
    });
  }

  // 3. Apply all Control D1 migrations idempotently
  const controlMigrationSummary = await migrateControlDatabase(cf, accountId, controlDb.id, resolvedSource);

  // 4. Bootstrap Pilot Shop D1 idempotently (preserving existing shop_identity if present)
  const pilotBootstrap = await bootstrapPilotShopDatabase(cf, accountId, pilotDb.id, resolvedSource);

  // 5. Build and validate the secret-free portable config
  const adminOrigin = opts.adminCustomDomain
    ? `https://${opts.adminCustomDomain}`
    : `https://${opts.adminWorkerName}.${workersSubdomain}.workers.dev`;
  const ownerOrigin = opts.ownerCustomDomain
    ? `https://${opts.ownerCustomDomain}`
    : `https://${opts.ownerWorkerName}.${workersSubdomain}.workers.dev`;

  const portableConfig = validatePortableAccountConfig({
    formatVersion: PORTABLE_CONFIG_VERSION,
    accountId,
    ...(workersSubdomain ? { workersSubdomain } : {}),
    workers: { admin: opts.adminWorkerName, owner: opts.ownerWorkerName },
    origins: { admin: adminOrigin, owner: ownerOrigin },
    ...((opts.adminCustomDomain || opts.ownerCustomDomain)
      ? {
          customDomains: {
            ...(opts.adminCustomDomain ? { admin: opts.adminCustomDomain } : {}),
            ...(opts.ownerCustomDomain ? { owner: opts.ownerCustomDomain } : {}),
          },
        }
      : {}),
    googleClientId: opts.googleClientId,
    d1: {
      control: { name: controlDb.name, id: controlDb.id },
      pilot: {
        name: pilotDb.name,
        id: pilotDb.id,
        shopId: pilotBootstrap.shopId,
        marker: pilotBootstrap.marker,
      },
      pool: poolSlots.map(({ binding, database_name, database_id }) => ({
        binding,
        database_name,
        database_id,
      })),
    },
    rateLimits: {
      adminNamespaceId: opts.adminRateLimitNamespace,
      ownerNamespaceId: opts.ownerRateLimitNamespace,
    },
    email: {
      provider: opts.emailProvider,
      from: opts.emailFrom,
      fromName: opts.emailFromName,
    },
    provisioningMode: opts.provisioningMode,
    smsProvider: opts.smsProvider,
  });

  // 6. Write gitignored state, Admin bundled entry + config, and Owner config
  const adminConfigPath = join(resolvedRoot, '.wrangler/admin-control-deploy.jsonc');
  const adminEntryPath = join(resolvedRoot, '.wrangler/admin-control-entry.mjs');
  const ownerConfigPath = join(resolvedRoot, 'wrangler.shop-user.jsonc');

  const adminWranglerConfig = buildPortableAdminConfig(portableConfig, { configInWranglerDir: true });
  const ownerWranglerConfig = buildPortableOwnerConfig(portableConfig, { configInWranglerDir: false });

  const adminEntryCode = [
    '// Generated by scripts/setup-cloudflare-account.mjs (gitignored).',
    "import controlCenterWorker from '../src/m03-platform-control-center-worker.js';",
    `const SHOP_BOOTSTRAP_MIGRATION_SQL = Object.freeze(${JSON.stringify(pilotBootstrap.sqlBundle)});`,
    'export default {',
    '  fetch(request, env, ctx) {',
    '    return controlCenterWorker.fetch(request, { ...env, SHOP_BOOTSTRAP_MIGRATION_SQL }, ctx);',
    '  },',
    '};',
    '',
  ].join('\n');

  await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
  await writeFile(statePath, JSON.stringify(portableConfig, null, 2) + '\n', { mode: 0o600 });
  await writeFile(adminEntryPath, adminEntryCode, { mode: 0o600 });
  await writeFile(adminConfigPath, JSON.stringify(adminWranglerConfig, null, 2) + '\n', { mode: 0o600 });
  await writeFile(ownerConfigPath, JSON.stringify(ownerWranglerConfig, null, 2) + '\n', { mode: 0o600 });

  // 7. Build frontends & deploy both Workers with all bindings and runtime vars
  const deployEnv = {
    CLOUDFLARE_API_TOKEN: opts.apiToken,
    CLOUDFLARE_ACCOUNT_ID: accountId,
  };
  if (!skipBuild) {
    execImpl('npm', ['run', 'build:admin-frontend'], { cwd: resolvedRoot, env: deployEnv });
    execImpl('npm', ['run', 'build:hisabiq-ui'], { cwd: resolvedRoot, env: deployEnv });
    execImpl('npm', ['run', 'build:owner-frontend'], { cwd: resolvedRoot, env: deployEnv });
  }
  if (!skipDeploy) {
    execImpl('npx', ['--yes', WRANGLER_SPEC, 'deploy', '--config', adminConfigPath], {
      cwd: resolvedRoot,
      env: deployEnv,
    });
    execImpl('npx', ['--yes', WRANGLER_SPEC, 'deploy', '--config', ownerConfigPath], {
      cwd: resolvedRoot,
      env: deployEnv,
    });
  }

  // 8. Upload human-provided secrets to Admin Worker via Cloudflare Secrets API
  const uploadedSecrets = [];
  for (const [secretName, secretValue] of Object.entries(opts.secrets)) {
    await cf.putWorkerSecret(accountId, portableConfig.workers.admin, secretName, secretValue);
    uploadedSecrets.push(secretName);
  }

  return {
    mode: 'apply',
    statePath,
    adminConfigPath,
    ownerConfigPath,
    config: portableConfig,
    buildsConfigJson: serializeDeployConfig(portableConfig),
    databases: { control: controlDb, pilot: pilotDb, pool: poolSlots },
    controlMigrations: controlMigrationSummary,
    pilotBootstrap: {
      shopId: pilotBootstrap.shopId,
      bootstrapped: pilotBootstrap.bootstrapped,
    },
    uploadedSecrets,
  };
}

async function loadAccountEnv(envFilePath) {
  let fileEnv = {};
  try {
    const raw = await readFile(envFilePath, 'utf8');
    fileEnv = parseDotEnv(raw);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  return { ...fileEnv, ...process.env };
}

async function main() {
  const args = process.argv.slice(2);
  let mode = 'plan';
  let envFile = join(ROOT, '.env.account');
  let skipBuild = false;
  let skipDeploy = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--plan' || arg === '--dry-run') mode = 'plan';
    else if (arg === '--apply') mode = 'apply';
    else if (arg === '--export-builds-config') mode = 'export';
    else if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--skip-deploy') skipDeploy = true;
    else if (arg === '--env-file' && args[i + 1]) {
      envFile = resolve(args[i + 1]);
      i += 1;
    } else {
      throw new Error(
        'Usage: node scripts/setup-cloudflare-account.mjs [--plan|--apply|--export-builds-config] [--env-file .env.account]',
      );
    }
  }

  const combinedEnv = mode === 'export' ? {} : await loadAccountEnv(envFile);
  const result = await runAccountSetup({
    mode,
    env: combinedEnv,
    root: ROOT,
    sourceRoot: ROOT,
    skipBuild,
    skipDeploy,
  });

  if (mode === 'export') {
    process.stdout.write(result.buildsConfigJson + '\n');
    return;
  }

  if (mode === 'plan') {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  process.stdout.write([
    '',
    '=== SherERP / HisabIQ Portable Cloudflare Account Setup Complete ===',
    `Admin Worker : ${result.config.origins.admin}`,
    `Owner Worker : ${result.config.origins.owner}`,
    `Control D1   : ${result.databases.control.name} (${result.databases.control.id})`,
    `Pilot Shop D1: ${result.databases.pilot.name} (${result.databases.pilot.id})`,
    `Pool D1 Slots: ${result.databases.pool.map(p => `${p.binding}=${p.database_name}`).join(', ') || 'none'}`,
    `Control SQL  : ${result.controlMigrations.applied.length} applied, ${result.controlMigrations.skipped.length} already present`,
    `Secrets Set  : ${result.uploadedSecrets.join(', ') || 'none'}`,
    '',
    'Next (Human-Only Steps):',
    `1. Add these exact Authorized JavaScript Origins in Google Cloud OAuth:`,
    `   - ${result.config.origins.admin}`,
    `   - ${result.config.origins.owner}`,
    `2. For automatic GitHub Workers Builds deploys on BOTH Workers, add ONLY ONE Build variable:`,
    `   Name : HISABIQ_DEPLOY_CONFIG_JSON`,
    `   Value: ${result.buildsConfigJson}`,
    '',
  ].join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    process.stderr.write(`Account setup failed: ${err?.message || 'unknown error'}\n`);
    process.exitCode = 1;
  });
}
