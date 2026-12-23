import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  APPROVAL_TOKEN,
  buildAdminControlDeployment,
  ENTRY_RELATIVE_PATH,
  loadShopBootstrapSql,
  TARGET_RELATIVE_PATH,
  writeAdminControlDeployment,
} from '../../scripts/build-admin-control-deploy.mjs';
import { bootstrapPoolShopDatabase } from '../../src/provisioning/shop-pool-bootstrap.ts';
import { createRealD1Adapter } from '../fixtures/m03-owner-real-sqlite-harness.mjs';

const baseEnv = () => ({
  WORKERS_CI: '1',
  WORKERS_CI_BRANCH: 'main',
  ADMIN_CONTROL_RELEASE: APPROVAL_TOKEN,
  ADMIN_WORKER_NAME: 'admin-hisabiq',
  ADMIN_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  ADMIN_CONTROL_DB_NAME: 'control-fixture',
  ADMIN_CONTROL_DB_ID: '11111111-1111-4111-8111-111111111111',
  ADMIN_RATE_LIMIT_NAMESPACE: '658957',
});

test('checked-in wrangler.admin-control-mvp.jsonc points to composed Control Center Worker with keep_vars and zero secrets', async () => {
  const cfg = JSON.parse(await readFile(new URL('../../wrangler.admin-control-mvp.jsonc', import.meta.url), 'utf8'));
  const preview = JSON.parse(await readFile(new URL('../../wrangler.preview.jsonc', import.meta.url), 'utf8'));
  assert.equal(cfg.name, 'admin-hisabiq');
  assert.equal(cfg.main, 'src/m03-platform-control-center-worker.js');
  assert.equal(cfg.keep_vars, true);
  assert.equal(cfg.workers_dev, false);
  assert.equal(cfg.preview_urls, false);
  assert.equal(cfg.account_id, undefined);
  assert.equal(cfg.vars, undefined);
  assert.equal(cfg.routes, undefined);
  assert.deepEqual(cfg.assets, {
    directory: 'frontend/platform-auth',
    binding: 'ASSETS',
    run_worker_first: true,
    html_handling: 'none',
  });
  assert.equal(cfg.d1_databases.length, 1);
  assert.equal(cfg.d1_databases[0].binding, 'CONTROL_DB');
  assert.equal(cfg.d1_databases[0].remote, false);
  assert.equal(cfg.ratelimits[0].name, 'PLATFORM_INGRESS');
  assert.equal(preview.d1_databases, undefined);
});

test('buildAdminControlDeployment preserves Dashboard vars via keep_vars and attaches CONTROL_DB, optional pilot DB, and SHOP_POOL_01..03', () => {
  const env = {
    ...baseEnv(),
    ADMIN_PILOT_DB_NAME: 'pilot-shop-fixture',
    ADMIN_PILOT_DB_ID: '22222222-2222-4222-8222-222222222222',
    ADMIN_SHOP_POOL_BINDINGS: JSON.stringify([
      { binding: 'SHOP_POOL_01', database_name: 'hisabiq-shop-pool-01', database_id: '33333333-3333-4333-8333-333333333331' },
      { binding: 'SHOP_POOL_02', databaseName: 'hisabiq-shop-pool-02', databaseId: '33333333-3333-4333-8333-333333333332' },
      { binding: 'SHOP_POOL_03', database_name: 'hisabiq-shop-pool-03', database_id: '33333333-3333-4333-8333-333333333333' },
    ]),
  };
  const cfg = buildAdminControlDeployment(env);
  assert.equal(cfg.name, 'admin-hisabiq');
  assert.equal(cfg.account_id, env.ADMIN_ACCOUNT_ID);
  assert.equal(cfg.main, 'admin-control-entry.mjs');
  assert.equal(cfg.workers_dev, true);
  assert.equal(cfg.preview_urls, false);
  assert.equal(cfg.keep_vars, true);
  assert.equal(cfg.vars, undefined, 'vars must be omitted so keep_vars preserves Dashboard values without conflict');
  assert.equal(cfg.routes, undefined);
  assert.equal(cfg.assets.directory, '../dist-admin');
  assert.equal(cfg.assets.run_worker_first, true);
  assert.deepEqual(
    cfg.d1_databases.map(d => d.binding),
    ['CONTROL_DB', 'PLATFORM_PILOT_DB', 'SHOP_POOL_01', 'SHOP_POOL_02', 'SHOP_POOL_03'],
  );
  assert.ok(cfg.d1_databases.every(d => d.remote === false));
  assert.equal(cfg.ratelimits[0].name, 'PLATFORM_INGRESS');
  assert.equal(cfg.ratelimits[0].namespace_id, '658957');
  assert.equal(JSON.stringify(cfg).includes(APPROVAL_TOKEN), false);
});

test('buildAdminControlDeployment works without ADMIN_ACCOUNT_ID and defaults worker name to admin-hisabiq', () => {
  const env = baseEnv();
  delete env.ADMIN_ACCOUNT_ID;
  delete env.ADMIN_WORKER_NAME;
  delete env.ADMIN_RATE_LIMIT_NAMESPACE;
  const cfg = buildAdminControlDeployment(env);
  assert.equal(cfg.name, 'admin-hisabiq');
  assert.equal(cfg.account_id, undefined);
  assert.equal(cfg.keep_vars, true);
  assert.equal(cfg.d1_databases.length, 1);
  assert.equal(cfg.ratelimits[0].namespace_id, '658957');
});

test('buildAdminControlDeployment fails closed on wrong branch, missing approval, forbidden names, or bad/duplicate D1 bindings', () => {
  const cases = [
    [{ WORKERS_CI: '0' }, 'ADMIN_BUILD_CI_REQUIRED'],
    [{ WORKERS_CI_BRANCH: 'feat/test' }, 'ADMIN_BUILD_BRANCH_NOT_MAIN'],
    [{ ADMIN_CONTROL_RELEASE: 'yes' }, 'ADMIN_BUILD_APPROVAL_REQUIRED'],
    [{ ADMIN_WORKER_NAME: 'hisabiq' }, 'ADMIN_WORKER_NAME_INVALID'],
    [{ ADMIN_WORKER_NAME: 'shererp' }, 'ADMIN_WORKER_NAME_INVALID'],
    [{ ADMIN_ACCOUNT_ID: 'not-hex' }, 'ADMIN_ACCOUNT_ID_INVALID'],
    [{ CLOUDFLARE_ACCOUNT_ID: 'ffffffffffffffffffffffffffffffff' }, 'ADMIN_ACCOUNT_ID_MISMATCH'],
    [{ ADMIN_CONTROL_DB_ID: '00000000-0000-0000-0000-000000000000' }, 'ADMIN_CONTROL_DB_INVALID'],
    [{ ADMIN_PILOT_DB_NAME: 'only-name' }, 'ADMIN_PILOT_DB_INVALID'],
    [{ ADMIN_PILOT_DB_NAME: 'control-fixture', ADMIN_PILOT_DB_ID: '22222222-2222-4222-8222-222222222222' }, 'ADMIN_PILOT_DB_INVALID'],
    [{ ADMIN_SHOP_POOL_BINDINGS: 'not-json' }, 'ADMIN_SHOP_POOL_INVALID'],
    [{ ADMIN_SHOP_POOL_BINDINGS: JSON.stringify([{ binding: 'SHOP_POOL_10', database_name: 'p10', database_id: '33333333-3333-4333-8333-333333333333' }]) }, 'ADMIN_SHOP_POOL_INVALID'],
    [{
      ADMIN_SHOP_POOL_BINDINGS: JSON.stringify([
        { binding: 'SHOP_POOL_01', database_name: 'pool-1', database_id: '11111111-1111-4111-8111-111111111111' },
      ]),
    }, 'ADMIN_SHOP_POOL_DUPLICATE'],
    [{ ADMIN_RATE_LIMIT_NAMESPACE: '0' }, 'ADMIN_RATE_LIMIT_INVALID'],
  ];

  for (const [patch, expectedCode] of cases) {
    assert.throws(
      () => buildAdminControlDeployment({ ...baseEnv(), ...patch }),
      err => err.code === expectedCode && !err.message.includes('11111111-1111-4111-8111-111111111111'),
      expectedCode,
    );
  }
});

test('loadShopBootstrapSql bundles the entire Shop ERP migration chain cleanly and passes real SQLite FK & integrity checks', async () => {
  const sqlBundle = await loadShopBootstrapSql();
  assert.ok(sqlBundle.identitySql.length >= 4);
  assert.ok(sqlBundle.schemaSql.length >= 50);

  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  try {
    const shopDb = createRealD1Adapter(sqlite);
    const shopId = crypto.randomUUID();
    const databaseId = crypto.randomUUID();
    const databaseMarker = crypto.randomUUID();

    const first = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...sqlBundle,
    });
    assert.equal(first.status, 'bootstrapped');
    assert.ok(first.batches <= 20, `expected <= 20 D1 batches for Free tier safety, got ${first.batches}`);

    // Idempotent second call succeeds without re-running DDL
    const second = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...sqlBundle,
    });
    assert.equal(second.status, 'already-initialized');
    assert.equal(second.executedStatements, 0);

    // Integrity & FK verification
    const quick = sqlite.prepare('PRAGMA quick_check').get();
    assert.equal(quick.quick_check, 'ok');
    const fkErrors = sqlite.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(fkErrors, []);

    // Different shop ID on same DB fails closed
    await assert.rejects(
      () => bootstrapPoolShopDatabase({
        shopDb,
        shopId: crypto.randomUUID(),
        databaseId,
        databaseMarker,
        ...sqlBundle,
      }),
      /SHOP_IDENTITY_CONFLICT/,
    );
  } finally {
    sqlite.close();
  }
});

test('writeAdminControlDeployment writes private 0600 gitignored config + bundled bootstrap entry idempotently and refuses symlinks or conflicting overwrites', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'shererp-admin-build-'));
  try {
    const outPath = await writeAdminControlDeployment(baseEnv(), dir);
    const entryPath = join(dir, ENTRY_RELATIVE_PATH);
    assert.equal(outPath, join(dir, TARGET_RELATIVE_PATH));
    assert.equal((await stat(outPath)).mode & 0o077, 0);
    assert.equal((await stat(entryPath)).mode & 0o077, 0);

    const written = JSON.parse(await readFile(outPath, 'utf8'));
    assert.equal(written.keep_vars, true);
    assert.equal(resolve(dirname(outPath), written.main), entryPath);
    assert.equal(resolve(dirname(outPath), written.assets.directory), join(dir, 'dist-admin'));

    const entrySrc = await readFile(entryPath, 'utf8');
    assert.match(entrySrc, /\.\.\/src\/m03-platform-control-center-worker\.js/);
    assert.match(entrySrc, /SHOP_BOOTSTRAP_MIGRATION_SQL/);

    // Idempotent repeat succeeds
    assert.equal(await writeAdminControlDeployment(baseEnv(), dir), outPath);

    // Altered config refuses overwrite
    await assert.rejects(
      () => writeAdminControlDeployment({ ...baseEnv(), ADMIN_WORKER_NAME: 'admin-other' }, dir),
      /Refusing to overwrite/,
    );

    // Symlink target refused
    const symDir = await mkdtemp(join(tmpdir(), 'shererp-admin-sym-'));
    try {
      const target = join(symDir, 'victim.txt');
      await writeFile(target, 'keep');
      await mkdir(join(symDir, '.wrangler'), { recursive: true });
      await symlink(target, join(symDir, TARGET_RELATIVE_PATH));
      await assert.rejects(() => writeAdminControlDeployment(baseEnv(), symDir), /Refusing to overwrite/);
      assert.equal(await readFile(target, 'utf8'), 'keep');
    } finally {
      await rm(symDir, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('M14 Cloudflare cutover RED/GREEN: enables Workers Logs and Traces observability on Admin Control Center deploy config', () => {
  const cfg = buildAdminControlDeployment(baseEnv());
  assert.deepEqual(cfg.observability, {
    enabled: true,
    logs: { enabled: true, invocation_logs: true },
    traces: { enabled: true },
  });
});
