import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import {
  encryptSnapshotEnvelope,
  exportShopD1Snapshot,
} from '../src/backup/r2-encrypted-backup.js';
import {
  parseBackupFilename,
  restoreSnapshotToLocalSqlite,
  runLocalDecryptRestoreDrill,
  verifyDecryptedSnapshotChecksums,
} from '../scripts/m12-decrypt-r2-backup.mjs';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';

const execFileAsync = promisify(execFile);
const TEST_MASTER_KEY = 'local-restore-drill-master-key-0123456789abcdef0123456789abcdef';
const WRONG_MASTER_KEY = 'wrong-restore-drill-master-key-9876543210fedcba9876543210fedcba';

test('M12 Restore Drill: parseBackupFilename parses standard HisabIQ .hbr2.enc names and rejects invalid ones', () => {
  const parsed = parseBackupFilename(
    '/home/user/Downloads/hisabiq-14b0d3af-fa43-4018-8882-62b7efa90276-snap-20261219T004430Z-a498dec1.hbr2.enc',
  );
  assert.deepEqual(parsed, {
    shopId: '14b0d3af-fa43-4018-8882-62b7efa90276',
    snapshotId: 'snap-20261219T004430Z-a498dec1',
  });

  assert.equal(parseBackupFilename('random-file.enc'), null);
  assert.equal(parseBackupFilename('hisabiq-../evil-snap-20261219T004430Z-a498dec1.hbr2.enc'), null);
  assert.equal(parseBackupFilename(''), null);
});

test('M12 Restore Drill: full round-trip from real SQLite Shop D1 -> .hbr2.enc -> decrypt -> verify checksums -> local SQLite restore', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hisabiq-m12-drill-'));
  const { sqlite, scope } = await openRealOwnerShopDb();
  t.after(async () => {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Insert representative live records (including Bangla text) into Shop D1
  sqlite.prepare(
    `INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)`,
  ).run('shop_name', 'Shermohammad Sanitary · শেরমোহাম্মদ স্যানিটারি');
  sqlite.prepare(
    `INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)`,
  ).run('currency_symbol', '৳');

  const snapshot = await exportShopD1Snapshot(scope.shopDb, {
    shopId: scope.shopId,
    exportedBy: 'owner-drill-test',
    nowMs: Date.UTC(2026, 11, 19, 0, 44, 30),
  });

  const encrypted = await encryptSnapshotEnvelope(snapshot, {
    masterKey: TEST_MASTER_KEY,
    shopId: scope.shopId,
    snapshotId: snapshot.snapshotId,
  });

  const encFile = join(dir, `hisabiq-${scope.shopId}-${snapshot.snapshotId}.hbr2.enc`);
  await writeFile(encFile, encrypted.bytes);

  const outJson = join(dir, 'decrypted.json');
  const outSqlite = join(dir, 'restored.sqlite');

  const summary = await runLocalDecryptRestoreDrill({
    filePath: encFile,
    masterKey: TEST_MASTER_KEY,
    outJsonPath: outJson,
    restoreSqlitePath: outSqlite,
  });

  assert.equal(summary.verified, true);
  assert.equal(summary.checksumsVerified, true);
  assert.equal(summary.shopId, scope.shopId);
  assert.equal(summary.snapshotId, snapshot.snapshotId);
  assert.equal(summary.tableCount, snapshot.tableCount);
  assert.equal(summary.totalRows, snapshot.totalRows);
  assert.equal(summary.plaintextSha256, encrypted.plaintextSha256);
  assert.equal(summary.sqliteRestore.quickCheck, 'ok');
  assert.equal(summary.sqliteRestore.restoredTables, snapshot.tableCount);
  assert.equal(summary.sqliteRestore.restoredRows, snapshot.totalRows);

  // Confirm 0600 permissions on decrypted artifacts
  assert.equal((await stat(outJson)).mode & 0o077, 0);
  assert.equal((await stat(outSqlite)).mode & 0o077, 0);

  // Open reconstructed SQLite DB and verify actual data & schema integrity
  const restoredDb = new DatabaseSync(outSqlite, { readOnly: true });
  try {
    const shopIdentity = restoredDb.prepare('SELECT shop_id, database_id FROM shop_identity').get();
    assert.equal(shopIdentity.shop_id, scope.shopId);
    assert.equal(shopIdentity.database_id, scope.databaseId);

    const shopNameRow = restoredDb.prepare('SELECT value FROM settings WHERE key = ?').get('shop_name');
    assert.equal(shopNameRow.value, 'Shermohammad Sanitary · শেরমোহাম্মদ স্যানিটারি');
  } finally {
    restoredDb.close();
  }

  // CLI subprocess test with env-var master key & zero secret leakage
  const cliSqlite = join(dir, 'cli-restored.sqlite');
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    ['scripts/m12-decrypt-r2-backup.mjs', '--file', encFile, '--restore-sqlite', cliSqlite],
    {
      cwd: new URL('../', import.meta.url).pathname,
      env: { ...process.env, R2_BACKUP_MASTER_KEY: TEST_MASTER_KEY },
    },
  );
  // Node 22 emits ExperimentalWarning for node:sqlite on stderr; ensure zero CLI errors or secret leakage.
  assert.doesNotMatch(stderr, /ERROR:/);
  assert.equal(stderr.includes(TEST_MASTER_KEY), false, 'CLI stderr must never echo R2_BACKUP_MASTER_KEY');
  assert.equal(stdout.includes(TEST_MASTER_KEY), false, 'CLI must never echo R2_BACKUP_MASTER_KEY');
  const cliSummary = JSON.parse(stdout);
  assert.equal(cliSummary.verified, true);
  assert.equal(cliSummary.sqliteRestore.quickCheck, 'ok');
  assert.equal(cliSummary.sqliteRestore.restoredTables, snapshot.tableCount);
});

test('M12 Restore Drill: fails closed on wrong key, tamper, checksum drift, malicious DDL, or existing target/symlink', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hisabiq-m12-drill-neg-'));
  const { sqlite, scope } = await openRealOwnerShopDb();
  t.after(async () => {
    sqlite.close();
    await rm(dir, { recursive: true, force: true });
  });

  const snapshot = await exportShopD1Snapshot(scope.shopDb, {
    shopId: scope.shopId,
    nowMs: Date.UTC(2026, 11, 19, 1, 0, 0),
  });
  const encrypted = await encryptSnapshotEnvelope(snapshot, {
    masterKey: TEST_MASTER_KEY,
    shopId: scope.shopId,
    snapshotId: snapshot.snapshotId,
  });

  const encFile = join(dir, `hisabiq-${scope.shopId}-${snapshot.snapshotId}.hbr2.enc`);
  await writeFile(encFile, encrypted.bytes);

  // 1. Wrong master key fails closed and does not create output file
  const failedSqlite = join(dir, 'should-not-exist.sqlite');
  await assert.rejects(
    runLocalDecryptRestoreDrill({
      filePath: encFile,
      masterKey: WRONG_MASTER_KEY,
      restoreSqlitePath: failedSqlite,
    }),
    /authentication failed/,
  );
  await assert.rejects(stat(failedSqlite), { code: 'ENOENT' });

  // 2. Tampered table checksum inside payload fails verifyDecryptedSnapshotChecksums
  const tamperedPayload = structuredClone(snapshot);
  tamperedPayload.tables.shop_identity.sha256 = '0'.repeat(64);
  await assert.rejects(
    verifyDecryptedSnapshotChecksums(tamperedPayload),
    /SHA-256 checksum mismatch/,
  );

  // 3. Malicious non-CREATE TABLE DDL rejected before execution and cleans up DB file
  const evilPayload = structuredClone(snapshot);
  evilPayload.tables.shop_identity.ddl = 'DROP TABLE IF EXISTS shop_identity';
  const evilSqlite = join(dir, 'evil.sqlite');
  await assert.rejects(
    restoreSnapshotToLocalSqlite(evilPayload, evilSqlite),
    /Refusing non-CREATE TABLE DDL/,
  );
  await assert.rejects(stat(evilSqlite), { code: 'ENOENT' });

  // 4. Refuses to overwrite existing file or symlink
  const existingTarget = join(dir, 'keep-me.txt');
  await writeFile(existingTarget, 'do-not-overwrite');
  const linkPath = join(dir, 'link.sqlite');
  await symlink(existingTarget, linkPath);

  await assert.rejects(
    runLocalDecryptRestoreDrill({
      filePath: encFile,
      masterKey: TEST_MASTER_KEY,
      outJsonPath: existingTarget,
    }),
    /Refusing to overwrite/,
  );
  await assert.rejects(
    runLocalDecryptRestoreDrill({
      filePath: encFile,
      masterKey: TEST_MASTER_KEY,
      restoreSqlitePath: linkPath,
    }),
    /Refusing to overwrite/,
  );
  assert.equal(await readFile(existingTarget, 'utf8'), 'do-not-overwrite');
});
