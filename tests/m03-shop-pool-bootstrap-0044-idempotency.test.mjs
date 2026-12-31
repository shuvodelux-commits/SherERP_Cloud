/**
 * Shop Pool Bootstrap 0044 Column-Existence Guard Tests:
 * Verifies that `bootstrapPoolShopDatabase` safely filters already-applied
 * `ALTER TABLE <table> ADD [COLUMN] <col>` statements in `upgradeSql` via
 * `pragma_table_info(?)`, preventing `duplicate column name` failures when
 * upgrading shops that already have migration `0044` applied, while still
 * applying missing tables and missing columns cleanly.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';
import {
  bootstrapPoolShopDatabase,
  splitSqlStatements,
} from '../src/provisioning/shop-pool-bootstrap.ts';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';

test('BOOT-0044-01: upgradeSql succeeds idempotently on an initialized pre-0039 shop that already applied migration 0044 (no duplicate column name error)', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite);
    const shopId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const databaseId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const databaseMarker = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    // Bootstrap an initialized shop through 0030 (has shop_owner_write_grant + owner_staff_sessions,
    // missing 0031..0043 tables so upgradeSql WILL trigger)
    const baseSchemaPre0031 = bundle.schemaSql.slice(0, bundle.schemaSql.length - bundle.upgradeSql.length);
    const init = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: baseSchemaPre0031,
      upgradeSql: [],
    });
    assert.equal(init.status, 'bootstrapped');

    // Pre-apply migration 0044 directly so allow_overdraft & signed_expected_paisa already exist
    const sql0044 = readFileSync(
      'staging-migrations/shop-owner-write/0044_owner_cash_bank_transfers_and_cash_overdraft.sql',
      'utf8',
    );
    for (const stmt of splitSqlStatements(sql0044)) {
      sqlite.exec(stmt);
    }

    // Now run full bootstrapPoolShopDatabase with full 0031..0044 upgradeSql:
    // Must NOT fail with "duplicate column name: allow_overdraft"
    const res = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(res.status, 'upgraded');
    assert.ok(res.executedStatements > 0);

    // Re-running on the now-converged shop must be a clean no-op
    const rerun = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(rerun.status, 'already-initialized');
    assert.equal(rerun.executedStatements, 0);

    // Integrity, FKs, and 0044 + 0043 artifacts all intact
    assert.equal(sqlite.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);
    assert.equal(
      sqlite
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_cash_bank_transfers'")
        .get()?.ok,
      1,
    );
    assert.equal(
      sqlite
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_party_profile_photos'")
        .get()?.ok,
      1,
    );
  } finally {
    sqlite.close();
  }
});

test('BOOT-0044-02: upgradeSql upgrades an existing 0043 shop (missing 0044) cleanly and becomes a no-op on second call', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite);
    const shopId = '11111111-1111-4111-8111-111111111111';
    const databaseId = '22222222-2222-4222-8222-222222222222';
    const databaseMarker = '33333333-3333-4333-8333-333333333333';

    // Strip 0044 statements from schemaSql to simulate a shop on 0043
    const schemaPre0044 = bundle.schemaSql.filter(
      (s) =>
        !s.includes('owner_cash_bank_transfers') &&
        !s.includes('allow_overdraft') &&
        !s.includes('signed_expected_paisa'),
    );
    const init = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: schemaPre0044,
      upgradeSql: [],
    });
    assert.equal(init.status, 'bootstrapped');
    assert.equal(
      sqlite
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_cash_bank_transfers'")
        .get()?.ok ?? 0,
      0,
    );

    // Now run full bootstrapPoolShopDatabase with full 0031..0044 upgradeSql
    const upgraded = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(upgraded.status, 'upgraded');
    assert.equal(
      sqlite
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_cash_bank_transfers'")
        .get()?.ok,
      1,
    );
    const cashCols = sqlite.prepare('PRAGMA table_info(owner_cash_book)').all().map((c) => c.name);
    const sessCols = sqlite.prepare('PRAGMA table_info(owner_mvp_cash_sessions)').all().map((c) => c.name);
    assert.ok(cashCols.includes('allow_overdraft'));
    assert.ok(sessCols.includes('signed_expected_paisa'));

    // Second call is already-initialized with 0 statements
    const second = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });
    assert.equal(second.status, 'already-initialized');
    assert.equal(second.executedStatements, 0);
    assert.equal(sqlite.prepare('PRAGMA integrity_check;').get()?.integrity_check, 'ok');
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check;').all(), []);
  } finally {
    sqlite.close();
  }
});

test('BOOT-0044-03: column-existence filter skips quoted/unquoted existing columns while still applying genuinely missing ALTER TABLE ADD COLUMN', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');
    const bundle = await loadShopBootstrapSql();
    const shopDb = createRealD1Adapter(sqlite);
    const shopId = '44444444-4444-4444-8444-444444444444';
    const databaseId = '55555555-5555-4555-8555-555555555555';
    const databaseMarker = '66666666-6666-4666-8666-666666666666';

    await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      ...bundle,
    });

    const customUpgradeSql = [
      'ALTER TABLE owner_cash_book ADD COLUMN allow_overdraft INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE "owner_mvp_cash_sessions" ADD signed_expected_paisa INTEGER',
      "ALTER TABLE owner_cash_book ADD COLUMN boot_guard_test_col TEXT NOT NULL DEFAULT ''",
    ];
    const applied = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: bundle.schemaSql,
      upgradeSql: customUpgradeSql,
    });
    assert.equal(applied.status, 'upgraded');
    assert.equal(applied.executedStatements, 1);

    const cashCols = sqlite.prepare('PRAGMA table_info(owner_cash_book)').all().map((c) => c.name);
    assert.ok(cashCols.includes('boot_guard_test_col'));

    // Re-running the same customUpgradeSql must now skip all 3 statements and return already-initialized
    const rerun = await bootstrapPoolShopDatabase({
      shopDb,
      shopId,
      databaseId,
      databaseMarker,
      identitySql: bundle.identitySql,
      schemaSql: bundle.schemaSql,
      upgradeSql: customUpgradeSql,
    });
    assert.equal(rerun.status, 'already-initialized');
    assert.equal(rerun.executedStatements, 0);
  } finally {
    sqlite.close();
  }
});
