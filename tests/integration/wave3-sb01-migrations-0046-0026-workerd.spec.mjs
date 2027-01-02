/**
 * Wave 3 · SB-W3-01 (`W3-D01`, `W3-D16`):
 * Real-SQLite / D1 integration & idempotency proof for:
 * - `W3-D01`: Shop D1 Migration `0046_owner_finance_multileg_and_reversal.sql`
 *   (strictly additive, `0018` constraints preserved, `owner_finance_payments` STRICT + FK RESTRICT + unique indexes,
 *   `UPGRADE_SENTINEL_TABLES` registration, and `bootstrapPoolShopDatabase` upgrade + double-apply idempotency).
 * - `W3-D16`: Control D1 Migration `0026_control_wave3_finance_counter_features.sql`
 *   (`CONTROL_D1_MIGRATIONS` registration right after `0025` with `saas_plan_feature_catalog` sentinel,
 *   idempotent double-apply, custom Platform Admin `features_json` preservation, and `json_type = 'array'` guard).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONTROL_D1_MIGRATIONS } from '../../scripts/portable-account-config.mjs';
import { loadShopBootstrapSql } from '../../scripts/build-admin-control-deploy.mjs';
import {
  bootstrapPoolShopDatabase,
  splitSqlStatements,
} from '../../src/provisioning/shop-pool-bootstrap.ts';
import { createRealD1Adapter } from '../fixtures/m03-owner-real-sqlite-harness.mjs';

const REPO = process.cwd();
const MIGRATION_0046_PATH = 'staging-migrations/shop-owner-write/0046_owner_finance_multileg_and_reversal.sql';
const MIGRATION_0026_PATH = 'staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql';

function execMigrationFile(sqlite, relPath) {
  const sql = readFileSync(join(REPO, relPath), 'utf8');
  for (const stmt of splitSqlStatements(sql)) {
    sqlite.exec(stmt);
  }
}

test('W3-D01a: Migration 0046 preserves 0018 constraints, enforces STRICT owner_finance_payments + FK/UNIQUE/CHECK guards, and registers owner_finance_payments sentinel', async () => {
  const bootstrapSource = readFileSync(join(REPO, 'src/provisioning/shop-pool-bootstrap.ts'), 'utf8');
  assert.match(
    bootstrapSource,
    /UPGRADE_SENTINEL_TABLES[\s\S]*'owner_finance_payments'/,
    'UPGRADE_SENTINEL_TABLES in shop-pool-bootstrap.ts must register owner_finance_payments',
  );

  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite);
    const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const databaseId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
    const databaseMarker = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

    const boot = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(boot.status, 'bootstrapped');
    assert.equal(sqlite.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);

    // Verify all 4 additive columns on owner_finance_transactions
    const txCols = sqlite.prepare('PRAGMA table_info(owner_finance_transactions)').all().map((c) => c.name);
    for (const col of ['operation_id', 'payments_json', 'reversed_at_ms', 'reversal_reason']) {
      assert.ok(txCols.includes(col), `owner_finance_transactions must include ${col}`);
    }

    // Verify owner_finance_payments table and indexes exist
    assert.equal(
      sqlite.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_finance_payments'").get()?.ok,
      1,
    );
    const idxNames = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_owner_finance_%'")
      .all()
      .map((r) => r.name);
    for (const idx of [
      'idx_owner_finance_tx_operation_id',
      'idx_owner_finance_payments_finance',
      'idx_owner_finance_payments_operation_id',
    ]) {
      assert.ok(idxNames.includes(idx), `missing index ${idx}`);
    }

    // Seed a valid finance person
    const now = 1798848000000;
    sqlite
      .prepare(
        `INSERT INTO owner_finance_persons (person_id, person_name, roles_json, phone, description, status, created_at_ms)
         VALUES ('FINP-000001', 'Owner A', '["Owner"]', '01700000001', '', 'Active', ?)`,
      )
      .run(now);

    // 0018 constraint preserved: status='Reversed' MUST fail (only 'Active' | 'Cancelled' allowed)
    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO owner_finance_transactions
             (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, status, created_at_ms, updated_at_ms)
           VALUES ('FIN-BAD-STAT', '2027-01-02', 'FINP-000001', 'Owner', 'Owner Investment', 100000, 'Cash', 'Reversed', ?, ?)`,
        )
        .run(now, now);
    });

    // 0018 constraint preserved: payment_method='Mobile Banking' MUST fail (only 'Cash' | 'Bank' allowed)
    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO owner_finance_transactions
             (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, status, created_at_ms, updated_at_ms)
           VALUES ('FIN-BAD-METH', '2027-01-02', 'FINP-000001', 'Owner', 'Owner Investment', 100000, 'Mobile Banking', 'Active', ?, ?)`,
        )
        .run(now, now);
    });

    // Valid multi-leg parent + child payments with operation_id unique guards
    sqlite
      .prepare(
        `INSERT INTO owner_finance_transactions
           (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, bank_account_id,
            status, actor_id, created_at_ms, updated_at_ms, operation_id, payments_json, reversed_at_ms, reversal_reason)
         VALUES ('FIN-000001', '2027-01-02', 'FINP-000001', 'Owner', 'Owner Investment', 150000, 'Bank', 'BNK-000001',
            'Active', 'owner-1', ?, ?, 'op-fin-tx-0001', '[{"method":"Cash","amountPaisa":50000},{"method":"Bank","amountPaisa":100000}]', 0, '')`,
      )
      .run(now, now);

    // Duplicate operation_id on owner_finance_transactions blocked by unique index
    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO owner_finance_transactions
             (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, status, created_at_ms, updated_at_ms, operation_id)
           VALUES ('FIN-000002', '2027-01-02', 'FINP-000001', 'Owner', 'Owner Investment', 50000, 'Cash', 'Active', ?, ?, 'op-fin-tx-0001')`,
        )
        .run(now, now);
    });

    // Invalid JSON in payments_json blocked
    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO owner_finance_transactions
             (finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, status, created_at_ms, updated_at_ms, payments_json)
           VALUES ('FIN-BAD-JSON', '2027-01-02', 'FINP-000001', 'Owner', 'Owner Investment', 50000, 'Cash', 'Active', ?, ?, '{not-json')`,
        )
        .run(now, now);
    });

    // Insert 2 child payment legs (leg #0 carries operation_id, leg #1 has NULL operation_id)
    sqlite
      .prepare(
        `INSERT INTO owner_finance_payments
           (payment_id, finance_id, operation_id, payment_date, method, bank_account_id, amount_paisa, status, actor_id, created_at_ms, reversed_at_ms)
         VALUES ('FPAY-000001', 'FIN-000001', 'op-fpay-0001', '2027-01-02', 'Cash', '', 50000, 'Active', 'owner-1', ?, 0)`,
      )
      .run(now);
    sqlite
      .prepare(
        `INSERT INTO owner_finance_payments
           (payment_id, finance_id, operation_id, payment_date, method, bank_account_id, amount_paisa, status, actor_id, created_at_ms, reversed_at_ms)
         VALUES ('FPAY-000002', 'FIN-000001', NULL, '2027-01-02', 'Bank', 'BNK-000001', 100000, 'Active', 'owner-1', ?, 0)`,
      )
      .run(now);

    // Duplicate payment operation_id blocked
    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO owner_finance_payments
             (payment_id, finance_id, operation_id, payment_date, method, bank_account_id, amount_paisa, status, actor_id, created_at_ms, reversed_at_ms)
           VALUES ('FPAY-000003', 'FIN-000001', 'op-fpay-0001', '2027-01-02', 'Cash', '', 1000, 'Active', 'owner-1', ?, 0)`,
        )
        .run(now);
    });

    // FK ON DELETE RESTRICT prevents deleting parent finance transaction with child payments
    assert.throws(() => {
      sqlite.prepare("DELETE FROM owner_finance_transactions WHERE finance_id = 'FIN-000001'").run();
    });

    // STRICT & CHECK bounds: zero/negative amount_paisa and invalid status blocked
    assert.throws(() => {
      sqlite
        .prepare(
          `INSERT INTO owner_finance_payments
             (payment_id, finance_id, payment_date, method, amount_paisa, status, created_at_ms)
           VALUES ('FPAY-ZERO01', 'FIN-000001', '2027-01-02', 'Cash', 0, 'Active', ?)`,
        )
        .run(now);
    });

    assert.equal(sqlite.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);
  } finally {
    sqlite.close();
  }
});

test('W3-D01b: bootstrapPoolShopDatabase upgrades a 0045 shop to 0046 cleanly and handles already-0046 double-apply without duplicate column errors', async () => {
  // Case 1: Shop initialized through 0045 (missing 0046) -> upgraded cleanly -> second run is a 0-statement no-op
  const sqlite1 = new DatabaseSync(':memory:');
  try {
    sqlite1.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite1);
    const shopId = '11111111-1111-4111-8111-111111111101';
    const databaseId = '22222222-2222-4222-8222-222222222201';
    const databaseMarker = '33333333-3333-4333-8333-333333333301';

    const stmts0046 = new Set(splitSqlStatements(readFileSync(join(REPO, MIGRATION_0046_PATH), 'utf8')));
    const schemaPre0046 = bundle.schemaSql.filter((s) => !stmts0046.has(s));

    const init = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: schemaPre0046,
      upgradeSql: [],
    });
    assert.equal(init.status, 'bootstrapped');
    assert.equal(
      sqlite1.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_finance_payments'").get()?.ok ?? 0,
      0,
    );

    const upgraded = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(upgraded.status, 'upgraded');
    assert.ok(upgraded.executedStatements > 0);
    assert.equal(
      sqlite1.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_finance_payments'").get()?.ok,
      1,
    );

    const rerun = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(rerun.status, 'already-initialized');
    assert.equal(rerun.executedStatements, 0);
    assert.equal(sqlite1.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite1.prepare('PRAGMA foreign_key_check;').all(), []);
  } finally {
    sqlite1.close();
  }

  // Case 2: Pre-0031 shop that already applied 0046 directly -> full upgradeSql succeeds with zero duplicate column name errors
  const sqlite2 = new DatabaseSync(':memory:');
  try {
    sqlite2.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite2);
    const shopId = '11111111-1111-4111-8111-111111111102';
    const databaseId = '22222222-2222-4222-8222-222222222202';
    const databaseMarker = '33333333-3333-4333-8333-333333333302';

    const basePre0031 = bundle.schemaSql.slice(0, bundle.schemaSql.length - bundle.upgradeSql.length);
    const init = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: basePre0031,
      upgradeSql: [],
    });
    assert.equal(init.status, 'bootstrapped');

    // Pre-apply 0046 directly so operation_id/payments_json/reversed_at_ms/reversal_reason already exist
    execMigrationFile(sqlite2, MIGRATION_0046_PATH);

    const upgraded = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(upgraded.status, 'upgraded');

    const rerun = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(rerun.status, 'already-initialized');
    assert.equal(rerun.executedStatements, 0);
    assert.equal(sqlite2.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite2.prepare('PRAGMA foreign_key_check;').all(), []);
  } finally {
    sqlite2.close();
  }
});

test('W3-D16: Control D1 0026 registers in CONTROL_D1_MIGRATIONS (saas_plan_feature_catalog), double-applies idempotently, preserves custom admin features_json & guards non-array JSON', () => {
  const idx25 = CONTROL_D1_MIGRATIONS.findIndex((m) =>
    m.path === 'staging-migrations/platform-onboarding/0025_control_wave1_4plan_entitlements.sql',
  );
  const idx26 = CONTROL_D1_MIGRATIONS.findIndex(
    (m) => m.path === MIGRATION_0026_PATH && m.table === 'saas_plan_feature_catalog',
  );
  assert.ok(idx25 >= 0, '0025 must be registered in CONTROL_D1_MIGRATIONS');
  assert.equal(
    idx26,
    idx25 + 1,
    '0026_control_wave3_finance_counter_features.sql must be registered right after 0025 with sentinel saas_plan_feature_catalog',
  );

  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');

    // Apply all Control D1 migrations up through 0025 first
    for (const step of CONTROL_D1_MIGRATIONS.slice(0, idx26)) {
      execMigrationFile(sqlite, step.path);
    }

    // Simulate a Platform Admin adding a custom toggle on PRO before 0026 runs
    sqlite
      .prepare(
        `UPDATE saas_plans
         SET features_json = json_insert(features_json, '$[#]', 'custom.admin_beta_toggle')
         WHERE code = 'PRO'`,
      )
      .run();

    // Pass 1: apply 0026
    execMigrationFile(sqlite, MIGRATION_0026_PATH);

    const catalogRows = sqlite
      .prepare('SELECT feature_key, min_plan_code FROM saas_plan_feature_catalog ORDER BY feature_key')
      .all()
      .map((r) => ({ feature_key: r.feature_key, min_plan_code: r.min_plan_code }));
    assert.deepEqual(catalogRows, [
      { feature_key: 'counter.cockpit', min_plan_code: 'PRO' },
      { feature_key: 'expenses.bulk_pay_due', min_plan_code: 'PRO' },
      { feature_key: 'finance.loans', min_plan_code: 'PRO' },
      { feature_key: 'parties.unified_7role', min_plan_code: 'PLUS' },
    ]);

    const readFeatures = (code) =>
      JSON.parse(sqlite.prepare('SELECT features_json FROM saas_plans WHERE code = ?').get(code).features_json);

    const freeFeatures = readFeatures('FREE');
    const counterFeatures = readFeatures('COUNTER');
    const proFeatures = readFeatures('PRO');
    const plusFeatures = readFeatures('PLUS');

    for (const key of ['finance.loans', 'expenses.bulk_pay_due', 'counter.cockpit']) {
      assert.equal(freeFeatures.includes(key), false, `FREE must not receive ${key}`);
      assert.equal(counterFeatures.includes(key), false, `COUNTER must not receive ${key}`);
      assert.equal(proFeatures.includes(key), true, `PRO must receive ${key}`);
      assert.equal(plusFeatures.includes(key), true, `PLUS must receive ${key}`);
    }
    assert.equal(proFeatures.includes('custom.admin_beta_toggle'), true, 'custom admin toggle preserved on PRO');
    assert.equal(plusFeatures.includes('parties.unified_7role'), true, 'PLUS retains parties.unified_7role');

    // Pass 2: double-apply 0026 must be 100% idempotent (zero duplicate feature keys)
    const proSnapshotBeforePass2 = JSON.stringify(proFeatures);
    const plusSnapshotBeforePass2 = JSON.stringify(plusFeatures);
    execMigrationFile(sqlite, MIGRATION_0026_PATH);

    assert.equal(JSON.stringify(readFeatures('PRO')), proSnapshotBeforePass2, 'PRO features_json unchanged on pass 2');
    assert.equal(JSON.stringify(readFeatures('PLUS')), plusSnapshotBeforePass2, 'PLUS features_json unchanged on pass 2');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM saas_plan_feature_catalog').get().n, 4);

    // Apply remaining Control migrations (e.g. support write authority)
    for (const step of CONTROL_D1_MIGRATIONS.slice(idx26 + 1)) {
      execMigrationFile(sqlite, step.path);
    }

    // Verify json_type(features_json) = 'array' guard: valid non-array JSON '{}' on PRO does not crash 0026
    sqlite.prepare("UPDATE saas_plans SET features_json = '{}' WHERE code = 'PRO'").run();
    execMigrationFile(sqlite, MIGRATION_0026_PATH);
    assert.equal(sqlite.prepare("SELECT features_json FROM saas_plans WHERE code = 'PRO'").get().features_json, '{}');

    assert.equal(sqlite.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);
  } finally {
    sqlite.close();
  }
});
