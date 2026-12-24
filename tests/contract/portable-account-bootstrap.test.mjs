import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  buildPortableAdminConfig,
  buildPortableOwnerConfig,
  CONTROL_D1_MIGRATIONS,
  DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE,
  DEFAULT_OWNER_SMS_RATE_LIMIT_NAMESPACE,
  parsePortableAccountConfigJson,
  PORTABLE_CONFIG_VERSION,
  PORTABLE_OWNER_DISABLED_FLAGS,
  PORTABLE_OWNER_ENABLED_FLAGS,
  serializeDeployConfig,
  validatePortableAccountConfig,
} from '../../scripts/portable-account-config.mjs';
import { buildAdminControlDeployment } from '../../scripts/build-admin-control-deploy.mjs';
import { buildShopUserDeployment } from '../../scripts/build-shop-user-deploy.mjs';
import {
  parseDotEnv,
  resolveSetupOptions,
  runAccountSetup,
} from '../../scripts/setup-cloudflare-account.mjs';

const wdev = (worker, sub) => ['https://', worker, '.', sub, '.workers', '.dev'].join('');
const gClient = prefix => [prefix, '.apps.', 'googleusercontent', '.com'].join('');
const customHost = sub => [sub, '.', 'example', '.com'].join('');
const customOrigin = sub => 'https://' + customHost(sub);
const testEmail = user => [user, '@', 'example', '.com'].join('');

const samplePortableConfig = () => ({
  formatVersion: PORTABLE_CONFIG_VERSION,
  accountId: 'abcdef0123456789abcdef0123456789',
  workersSubdomain: 'newtenant',
  workers: { admin: 'admin', owner: 'shererp' },
  origins: {
    admin: wdev('admin', 'newtenant'),
    owner: wdev('shererp', 'newtenant'),
  },
  googleClientId: gClient('9988776655-newaccount'),
  d1: {
    control: { name: 'hisabiq-control-db', id: '11111111-1111-4111-8111-111111111111' },
    pilot: {
      name: 'hisabiq-shop-001',
      id: '22222222-2222-4222-8222-222222222222',
      shopId: '33333333-3333-4333-8333-333333333333',
      marker: '44444444-4444-4444-8444-444444444444',
    },
    pool: [
      { binding: 'SHOP_POOL_01', database_name: 'hisabiq-shop-pool-01', database_id: '55555555-5555-4555-8555-555555555551' },
      { binding: 'SHOP_POOL_02', database_name: 'hisabiq-shop-pool-02', database_id: '55555555-5555-4555-8555-555555555552' },
      { binding: 'SHOP_POOL_03', database_name: 'hisabiq-shop-pool-03', database_id: '55555555-5555-4555-8555-555555555553' },
    ],
  },
  rateLimits: { adminNamespaceId: '658957', ownerNamespaceId: '658960' },
  email: { provider: 'brevo', from: testEmail('owner'), fromName: 'HisabIQ' },
  provisioningMode: 'pool',
  smsProvider: 'disabled',
});

test('validatePortableAccountConfig builds full Admin & Owner Wrangler configs for any account or custom domain and rejects embedded secrets', () => {
  const cfg = validatePortableAccountConfig(samplePortableConfig());
  const adminCfg = buildPortableAdminConfig(cfg, { configInWranglerDir: true });
  const ownerCfg = buildPortableOwnerConfig(cfg, { configInWranglerDir: false });

  assert.equal(adminCfg.name, 'admin');
  assert.equal(adminCfg.account_id, cfg.accountId);
  assert.equal(adminCfg.main, 'admin-control-entry.mjs');
  assert.equal(adminCfg.keep_vars, true);
  assert.equal(adminCfg.workers_dev, true);
  assert.equal(adminCfg.vars.PLATFORM_AUTH_ORIGIN, wdev('admin', 'newtenant'));
  assert.equal(adminCfg.vars.OWNER_AUTH_ORIGIN, wdev('shererp', 'newtenant'));
  assert.equal(adminCfg.vars.PLATFORM_SIGNUP_APPROVALS_ENABLED, 'true');
  assert.equal(adminCfg.vars.PLATFORM_OWNER_RECOVERY_ENABLED, 'true');
  assert.equal(adminCfg.vars.PLATFORM_HOSTED_SUPPORT_ENABLED, undefined);
  assert.equal(adminCfg.vars.D1_PROVISION_MODE, 'pool');
  assert.equal(adminCfg.vars.EMAIL_PROVIDER, 'brevo');
  assert.ok(
    CONTROL_D1_MIGRATIONS.some(
      m => m.path === 'staging-migrations/platform-onboarding/0016_platform_support_grants_and_events.sql' &&
        m.table === 'm03_local_support_grants',
    ),
    'CONTROL_D1_MIGRATIONS must register idempotent 0016_platform_support_grants_and_events.sql',
  );
  assert.ok(
    CONTROL_D1_MIGRATIONS.some(
      m => m.path === 'staging-migrations/platform-onboarding/0018_platform_signup_funnel_metadata.sql' &&
        m.table === 'platform_signup_funnel_metadata',
    ),
    'CONTROL_D1_MIGRATIONS must register idempotent 0018_platform_signup_funnel_metadata.sql',
  );
  for (const [path, table] of [
    ['staging-migrations/platform-onboarding/0017_owner_recovery_subject_rotation.sql', 'platform_owner_recovery_overrides'],
    ['staging-migrations/platform-onboarding/0019_control_saas_core.sql', 'saas_shop_feature_quota_events'],
    ['staging-migrations/platform-onboarding/0020_control_saas_ops.sql', 'saas_sms_sender_requests'],
    ['staging-migrations/platform-onboarding/0021_platform_admin_team.sql', 'platform_staff_login_attempts'],
    ['staging-migrations/platform-onboarding/0022_control_shop_delete_and_crm.sql', 'saas_admin_notification_reads'],
  ]) {
    assert.ok(
      CONTROL_D1_MIGRATIONS.some(m => m.path === path && m.table === table),
      `CONTROL_D1_MIGRATIONS must register ${path} (${table})`,
    );
  }

  // Explicit opt-in enables PLATFORM_HOSTED_SUPPORT_ENABLED while non-boolean fails closed
  const supportOnCfg = validatePortableAccountConfig({
    ...samplePortableConfig(),
    hostedSupportEnabled: true,
  });
  assert.equal(buildPortableAdminConfig(supportOnCfg).vars.PLATFORM_HOSTED_SUPPORT_ENABLED, 'true');
  assert.throws(
    () => validatePortableAccountConfig({ ...samplePortableConfig(), hostedSupportEnabled: 'true' }),
    err => err.code === 'PORTABLE_CONFIG_SUPPORT_INVALID',
  );
  assert.deepEqual(
    adminCfg.d1_databases.map(d => d.binding),
    ['CONTROL_DB', 'PLATFORM_PILOT_DB', 'SHOP_POOL_01', 'SHOP_POOL_02', 'SHOP_POOL_03'],
  );

  assert.equal(ownerCfg.name, 'shererp');
  assert.equal(ownerCfg.main, 'src/m03-owner-multi-shop-worker.js');
  assert.equal(ownerCfg.keep_vars, true);
  assert.equal(ownerCfg.vars.OWNER_AUTH_ORIGIN, wdev('shererp', 'newtenant'));
  assert.equal(ownerCfg.vars.PLATFORM_AUTH_ORIGIN, wdev('admin', 'newtenant'));
  for (const flag of PORTABLE_OWNER_ENABLED_FLAGS) {
    assert.equal(ownerCfg.vars[flag], 'true', flag);
  }
  for (const flag of PORTABLE_OWNER_DISABLED_FLAGS) {
    assert.equal(ownerCfg.vars[flag], 'false', flag);
  }

  // Owner Worker binds OWNER_INGRESS, OWNER_OTP_LIMITER, and OWNER_SMS_LIMITER with distinct namespace IDs
  assert.equal(ownerCfg.ratelimits.length, 3);
  assert.deepEqual(
    ownerCfg.ratelimits.map(r => r.name),
    ['OWNER_INGRESS', 'OWNER_OTP_LIMITER', 'OWNER_SMS_LIMITER'],
  );
  assert.equal(ownerCfg.ratelimits[1].namespace_id, DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE);
  assert.deepEqual(ownerCfg.ratelimits[1].simple, { limit: 5, period: 60 });
  assert.equal(ownerCfg.ratelimits[2].namespace_id, DEFAULT_OWNER_SMS_RATE_LIMIT_NAMESPACE);
  assert.deepEqual(ownerCfg.ratelimits[2].simple, { limit: 20, period: 60 });
  assert.equal(new Set(ownerCfg.ratelimits.map(r => r.namespace_id)).size, 3);

  // Explicit ownerSmsNamespaceId override is respected; collisions fail closed
  const customSmsLimitCfg = buildPortableOwnerConfig({
    ...samplePortableConfig(),
    rateLimits: { adminNamespaceId: '658957', ownerNamespaceId: '658960', ownerSmsNamespaceId: '659000' },
  });
  assert.equal(customSmsLimitCfg.ratelimits[2].namespace_id, '659000');
  assert.throws(
    () => validatePortableAccountConfig({
      ...samplePortableConfig(),
      rateLimits: { adminNamespaceId: '658957', ownerNamespaceId: '658960', ownerSmsNamespaceId: '658961' },
    }),
    err => err.code === 'PORTABLE_CONFIG_RATELIMIT_INVALID',
  );

  // Default portable Owner config omits r2_buckets, triggers, OWNER_R2_BACKUP_ENABLED, and OWNER_DELTA_SYNC_ENABLED
  assert.equal(ownerCfg.r2_buckets, undefined);
  assert.equal(ownerCfg.triggers, undefined);
  assert.equal(ownerCfg.vars.OWNER_R2_BACKUP_ENABLED, undefined);
  assert.equal(ownerCfg.vars.OWNER_R2_BACKUP_RETENTION_DAYS, undefined);
  assert.equal(ownerCfg.vars.OWNER_DELTA_SYNC_ENABLED, undefined);
  assert.equal(adminCfg.vars.OWNER_DELTA_SYNC_ENABLED, undefined);

  // P4-T1: Optional deltaSyncEnabled toggles OWNER_DELTA_SYNC_ENABLED on Owner Worker only (default-OFF)
  const deltaOnCfg = validatePortableAccountConfig({
    ...samplePortableConfig(),
    deltaSyncEnabled: true,
  });
  assert.equal(buildPortableOwnerConfig(deltaOnCfg).vars.OWNER_DELTA_SYNC_ENABLED, 'true');
  assert.equal(buildPortableAdminConfig(deltaOnCfg).vars.OWNER_DELTA_SYNC_ENABLED, undefined);

  const deltaOffCfg = validatePortableAccountConfig({
    ...samplePortableConfig(),
    deltaSyncEnabled: false,
  });
  assert.equal(buildPortableOwnerConfig(deltaOffCfg).vars.OWNER_DELTA_SYNC_ENABLED, 'false');
  assert.equal(buildPortableAdminConfig(deltaOffCfg).vars.OWNER_DELTA_SYNC_ENABLED, undefined);

  for (const badDelta of ['true', 'false', 1, 'SECRET_DELTA_CANARY']) {
    assert.throws(
      () => validatePortableAccountConfig({ ...samplePortableConfig(), deltaSyncEnabled: badDelta }),
      err => err.code === 'PORTABLE_CONFIG_DELTA_SYNC_INVALID' && !err.message.includes('SECRET_DELTA_CANARY'),
    );
  }

  // Optional r2Backup binds HISABIQ_SYNC_R2 + OWNER_R2_BACKUP_ENABLED + optional cron/retention on Owner Worker only
  const r2Cfg = validatePortableAccountConfig({
    ...samplePortableConfig(),
    r2Backup: { bucketName: 'hisabiq-shop-sync', enabled: true, cron: '0 21 * * *', retentionDays: 45 },
  });
  const r2Owner = buildPortableOwnerConfig(r2Cfg);
  const r2Admin = buildPortableAdminConfig(r2Cfg);
  assert.deepEqual(r2Owner.r2_buckets, [{ binding: 'HISABIQ_SYNC_R2', bucket_name: 'hisabiq-shop-sync' }]);
  assert.deepEqual(r2Owner.triggers, { crons: ['0 21 * * *'] });
  assert.equal(r2Owner.vars.OWNER_R2_BACKUP_ENABLED, 'true');
  assert.equal(r2Owner.vars.OWNER_R2_BACKUP_RETENTION_DAYS, '45');
  assert.equal(r2Admin.r2_buckets, undefined);
  assert.equal(r2Admin.triggers, undefined);
  assert.equal(r2Admin.vars.OWNER_R2_BACKUP_ENABLED, undefined);

  const r2BoundOff = buildPortableOwnerConfig({
    ...samplePortableConfig(),
    r2Backup: { bucketName: 'hisabiq-shop-sync', enabled: false },
  });
  assert.deepEqual(r2BoundOff.r2_buckets, [{ binding: 'HISABIQ_SYNC_R2', bucket_name: 'hisabiq-shop-sync' }]);
  assert.equal(r2BoundOff.triggers, undefined);
  assert.equal(r2BoundOff.vars.OWNER_R2_BACKUP_ENABLED, 'false');

  for (const badR2 of [
    'hisabiq-shop-sync',
    { bucketName: 'ab' },
    { bucketName: '-bad-bucket-' },
    { bucketName: 'has_underscore' },
    { bucketName: 'hisabiq-shop-sync', enabled: 'true' },
    { bucketName: 'hisabiq-shop-sync', cron: 'not-a-cron' },
    { bucketName: 'hisabiq-shop-sync', cron: '* * * *' },
    { bucketName: 'hisabiq-shop-sync', retentionDays: 3 },
    { bucketName: 'hisabiq-shop-sync', retentionDays: 500 },
    { bucketName: 'hisabiq-shop-sync', retentionDays: '30' },
  ]) {
    assert.throws(
      () => validatePortableAccountConfig({ ...samplePortableConfig(), r2Backup: badR2 }),
      err => err.code === 'PORTABLE_CONFIG_R2_BACKUP_INVALID',
    );
  }

  // Custom domains disable workers_dev and attach custom_domain routes automatically
  const customCfg = validatePortableAccountConfig({
    ...samplePortableConfig(),
    workersSubdomain: undefined,
    customDomains: { admin: customHost('admin'), owner: customHost('app') },
    origins: { admin: customOrigin('admin'), owner: customOrigin('app') },
  });
  const customAdmin = buildPortableAdminConfig(customCfg);
  const customOwner = buildPortableOwnerConfig(customCfg);
  assert.equal(customAdmin.workers_dev, false);
  assert.deepEqual(customAdmin.routes, [{ pattern: customHost('admin'), custom_domain: true }]);
  assert.equal(customOwner.workers_dev, false);
  assert.deepEqual(customOwner.routes, [{ pattern: customHost('app'), custom_domain: true }]);

  // Any secret/token/apiKey field is rejected fail-closed without leaking values
  for (const badSecret of [
    { BREVO_API_KEY: 'xkeysib-SECRET_CANARY' },
    { email: { ...samplePortableConfig().email, apiKey: 'SECRET_CANARY' } },
    { cloudflareApiToken: 'SECRET_CANARY' },
  ]) {
    assert.throws(
      () => validatePortableAccountConfig({ ...samplePortableConfig(), ...badSecret }),
      err => err.code === 'PORTABLE_CONFIG_SECRET_FORBIDDEN' && !err.message.includes('SECRET_CANARY'),
    );
  }

  // Forbidden worker names, duplicate D1 IDs, and bad email fail closed
  for (const [patch, code] of [
    [{ workers: { admin: 'hisabiq', owner: 'shererp' } }, 'PORTABLE_CONFIG_WORKERS_INVALID'],
    [{ email: { provider: 'brevo', from: 'not-an-email', fromName: 'HisabIQ' } }, 'PORTABLE_CONFIG_EMAIL_INVALID'],
    [{ origins: { admin: customOrigin('evil'), owner: wdev('shererp', 'newtenant') } }, 'PORTABLE_CONFIG_ORIGINS_INVALID'],
  ]) {
    assert.throws(
      () => validatePortableAccountConfig({ ...samplePortableConfig(), ...patch }),
      err => err.code === code,
      code,
    );
  }
});

test('both Workers Builds generators accept single HISABIQ_DEPLOY_CONFIG_JSON on any Cloudflare account and enforce account match', () => {
  const json = serializeDeployConfig(samplePortableConfig());
  assert.equal(parsePortableAccountConfigJson(json).accountId, 'abcdef0123456789abcdef0123456789');

  const ciEnv = {
    WORKERS_CI: '1',
    WORKERS_CI_BRANCH: 'main',
    CLOUDFLARE_ACCOUNT_ID: 'abcdef0123456789abcdef0123456789',
    HISABIQ_DEPLOY_CONFIG_JSON: json,
  };

  const adminBuild = buildAdminControlDeployment(ciEnv);
  const ownerBuild = buildShopUserDeployment(ciEnv);
  assert.equal(adminBuild.name, 'admin');
  assert.equal(adminBuild.keep_vars, true);
  assert.equal(adminBuild.vars.PLATFORM_AUTH_ORIGIN, wdev('admin', 'newtenant'));
  assert.equal(ownerBuild.name, 'shererp');
  assert.equal(ownerBuild.main, 'src/m03-owner-multi-shop-worker.js');
  assert.equal(ownerBuild.vars.OWNER_PUBLIC_SIGNUP_ENABLED, 'true');
  assert.equal(ownerBuild.vars.OWNER_AUTH_ORIGIN, wdev('shererp', 'newtenant'));

  // Mismatched Cloudflare account ID or malformed portable JSON fails closed
  assert.throws(
    () => buildAdminControlDeployment({ ...ciEnv, CLOUDFLARE_ACCOUNT_ID: '11111111111111111111111111111111' }),
    err => err.code === 'ADMIN_ACCOUNT_ID_MISMATCH',
  );
  assert.throws(
    () => buildShopUserDeployment({ ...ciEnv, CLOUDFLARE_ACCOUNT_ID: '11111111111111111111111111111111' }),
    err => err.code === 'RELEASE_CLOUDFLARE_ACCOUNT_MISMATCH',
  );
  assert.throws(
    () => buildAdminControlDeployment({ ...ciEnv, HISABIQ_DEPLOY_CONFIG_JSON: '{"broken":true}' }),
    err => err.code === 'ADMIN_PORTABLE_CONFIG_INVALID',
  );
  assert.throws(
    () => buildShopUserDeployment({ ...ciEnv, HISABIQ_DEPLOY_CONFIG_JSON: '{"broken":true}' }),
    err => err.code === 'RELEASE_PORTABLE_CONFIG_INVALID',
  );
});

test('runAccountSetup --plan, --apply (real SQLite D1 API mock), idempotent re-run, and --export-builds-config work end-to-end with zero secrets leaked', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shererp-portable-setup-test-'));
  const sqliteByDbId = new Map();
  t.after(async () => {
    for (const db of sqliteByDbId.values()) db.close();
    await rm(dir, { recursive: true, force: true });
  });

  const dotEnv = parseDotEnv([
    '# test credentials',
    'CLOUDFLARE_API_TOKEN="cf-token-canary"',
    'GOOGLE_CLIENT_ID=' + gClient('1234567890-portable'),
    'BREVO_API_KEY=xkeysib-secret-canary-999',
    'EMAIL_FROM=' + testEmail('noreply'),
    'POOL_SIZE=3',
  ].join('\n'));
  const opts = resolveSetupOptions(dotEnv);
  assert.equal(opts.emailProvider, 'brevo');
  assert.equal(opts.poolSize, 3);
  assert.equal(opts.secrets.BREVO_API_KEY, 'xkeysib-secret-canary-999');

  // 1. --plan performs zero network calls
  let fetchCount = 0;
  const plan = await runAccountSetup({
    mode: 'plan',
    env: dotEnv,
    root: dir,
    fetchImpl: async () => {
      fetchCount += 1;
      throw new Error('plan must not call network');
    },
  });
  assert.equal(fetchCount, 0);
  assert.equal(plan.mode, 'plan');
  assert.equal(plan.controlMigrationsCount, CONTROL_D1_MIGRATIONS.length);
  assert.deepEqual(plan.d1Databases.pool, ['hisabiq-shop-pool-01', 'hisabiq-shop-pool-02', 'hisabiq-shop-pool-03']);
  assert.deepEqual(plan.secretsToUpload, ['BREVO_API_KEY']);

  // 2. --apply against an in-memory Cloudflare REST + real SQLite D1 mock
  const accountId = 'fedcba9876543210fedcba9876543210';
  const dbMeta = [];
  const uploadedSecrets = [];
  const execCalls = [];
  let uuidCounter = 1;

  const mockFetch = async (url, init = {}) => {
    const parsed = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    assert.equal(init.headers?.Authorization, 'Bearer cf-token-canary');

    if (method === 'GET' && parsed.pathname === '/client/v4/accounts') {
      return Response.json({ success: true, result: [{ id: accountId, name: 'Test CF Account' }] });
    }
    if (method === 'GET' && parsed.pathname === `/client/v4/accounts/${accountId}/workers/subdomain`) {
      return Response.json({ success: true, result: { subdomain: 'brandnew' } });
    }
    if (method === 'GET' && parsed.pathname === `/client/v4/accounts/${accountId}/d1/database`) {
      return Response.json({ success: true, result: dbMeta });
    }
    if (method === 'POST' && parsed.pathname === `/client/v4/accounts/${accountId}/d1/database`) {
      const uuid = `10000000-0000-4000-8000-${String(uuidCounter++).padStart(12, '0')}`;
      const rec = { name: body.name, uuid };
      dbMeta.push(rec);
      const sqlite = new DatabaseSync(':memory:');
      sqlite.exec('PRAGMA foreign_keys = ON;');
      sqliteByDbId.set(uuid, sqlite);
      return Response.json({ success: true, result: rec });
    }
    const queryMatch = /^\/client\/v4\/accounts\/[^/]+\/d1\/database\/([^/]+)\/query$/.exec(parsed.pathname);
    if (method === 'POST' && queryMatch) {
      const dbId = queryMatch[1];
      const sqlite = sqliteByDbId.get(dbId);
      assert.ok(sqlite, `Unknown D1 ${dbId}`);
      const sql = body.sql;
      const params = Array.isArray(body.params) ? body.params : [];
      if (sql.trim() === 'PRAGMA quick_check; PRAGMA foreign_key_check;') {
        return Response.json({
          success: true,
          result: [
            { success: true, results: sqlite.prepare('PRAGMA quick_check').all() },
            { success: true, results: sqlite.prepare('PRAGMA foreign_key_check').all() },
          ],
        });
      }
      if (/^\s*SELECT\b/i.test(sql)) {
        const rows = sqlite.prepare(sql).all(...params);
        return Response.json({ success: true, result: [{ success: true, results: rows }] });
      }
      if (params.length > 0) {
        sqlite.prepare(sql).run(...params);
      } else {
        sqlite.exec(sql);
      }
      return Response.json({ success: true, result: [{ success: true, results: [] }] });
    }
    const secretMatch = /^\/client\/v4\/accounts\/[^/]+\/workers\/scripts\/([^/]+)\/secrets$/.exec(parsed.pathname);
    if (method === 'PUT' && secretMatch) {
      uploadedSecrets.push({ worker: secretMatch[1], name: body.name, text: body.text });
      return Response.json({ success: true, result: { name: body.name, type: 'secret_text' } });
    }
    throw new Error(`Unhandled Cloudflare mock route: ${method} ${parsed.pathname}`);
  };

  const mockExec = (cmd, args) => {
    execCalls.push(`${cmd} ${args.join(' ')}`);
    return 'ok';
  };

  const firstApply = await runAccountSetup({
    mode: 'apply',
    env: dotEnv,
    root: dir,
    fetchImpl: mockFetch,
    execImpl: mockExec,
  });

  assert.equal(firstApply.config.accountId, accountId);
  assert.equal(firstApply.config.origins.admin, wdev('admin', 'brandnew'));
  assert.equal(firstApply.config.origins.owner, wdev('shererp', 'brandnew'));
  assert.equal(firstApply.controlMigrations.applied.length, CONTROL_D1_MIGRATIONS.length);
  assert.equal(firstApply.controlMigrations.skipped.length, 0);
  assert.equal(firstApply.pilotBootstrap.bootstrapped, true);
  assert.equal(dbMeta.length, 5);
  assert.deepEqual(uploadedSecrets, [{ worker: 'admin', name: 'BREVO_API_KEY', text: 'xkeysib-secret-canary-999' }]);
  assert.deepEqual(execCalls.slice(0, 3), [
    'npm run build:admin-frontend',
    'npm run build:hisabiq-ui',
    'npm run build:owner-frontend',
  ]);
  assert.equal(execCalls.length, 5);
  assert.ok(
    execCalls[3].includes('deploy --config') && execCalls[3].includes('admin-control-deploy.jsonc'),
    `Expected Admin Worker deploy after build:admin-frontend, got: ${execCalls[3]}`,
  );
  assert.ok(
    execCalls[4].includes('deploy --config') && execCalls[4].includes('wrangler.shop-user.jsonc'),
    `Expected Owner Worker deploy after Owner frontend builds, got: ${execCalls[4]}`,
  );

  // State file and generated configs have 0600 permissions and ZERO secrets
  assert.equal((await stat(firstApply.statePath)).mode & 0o077, 0);
  const stateRaw = await readFile(firstApply.statePath, 'utf8');
  const adminCfgRaw = await readFile(firstApply.adminConfigPath, 'utf8');
  const ownerCfgRaw = await readFile(firstApply.ownerConfigPath, 'utf8');
  for (const text of [stateRaw, adminCfgRaw, ownerCfgRaw, firstApply.buildsConfigJson]) {
    assert.equal(text.includes('cf-token-canary'), false);
    assert.equal(text.includes('xkeysib-secret-canary-999'), false);
  }

  // 3. Re-running --apply is 100% idempotent (0 new D1s, all Control migrations skipped, same pilot shopId)
  const secondApply = await runAccountSetup({
    mode: 'apply',
    env: dotEnv,
    root: dir,
    fetchImpl: mockFetch,
    execImpl: mockExec,
  });
  assert.equal(dbMeta.length, 5);
  assert.equal(secondApply.controlMigrations.applied.length, 0);
  assert.equal(secondApply.controlMigrations.skipped.length, CONTROL_D1_MIGRATIONS.length);
  assert.equal(secondApply.pilotBootstrap.bootstrapped, false);
  assert.equal(secondApply.pilotBootstrap.shopId, firstApply.pilotBootstrap.shopId);

  // 4. --export-builds-config feeds directly into both Workers Builds generators
  const exported = await runAccountSetup({ mode: 'export', root: dir });
  assert.equal(exported.buildsConfigJson, firstApply.buildsConfigJson);
  const buildsEnv = {
    WORKERS_CI: '1',
    WORKERS_CI_BRANCH: 'main',
    CLOUDFLARE_ACCOUNT_ID: accountId,
    HISABIQ_DEPLOY_CONFIG_JSON: exported.buildsConfigJson,
  };
  assert.equal(buildAdminControlDeployment(buildsEnv).vars.PLATFORM_AUTH_ORIGIN, wdev('admin', 'brandnew'));
  assert.equal(buildShopUserDeployment(buildsEnv).main, 'src/m03-owner-multi-shop-worker.js');
});
