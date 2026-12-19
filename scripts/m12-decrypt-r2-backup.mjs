#!/usr/bin/env node
/**
 * M12 Phase 1: Local Encrypted R2 Backup Decrypt, Integrity Verify & SQLite Restore Drill CLI.
 *
 * Security & Safety Invariants:
 * - Zero network calls, zero Cloudflare API calls, zero production D1 access.
 * - Reads `R2_BACKUP_MASTER_KEY` from environment (or `--key-file <path>`), NEVER
 *   echoes or logs the master key or raw financial rows to stdout/stderr.
 * - Refuses to overwrite existing files or follow symlinks for `--out-json` / `--restore-sqlite`.
 * - Enforces single-statement `CREATE TABLE` DDL validation via `sqlite.prepare(ddl).run()`
 *   before restoring rows into a fresh local SQLite database and running `PRAGMA quick_check`.
 *
 * Usage:
 *   R2_BACKUP_MASTER_KEY="<64-hex-key>" node scripts/m12-decrypt-r2-backup.mjs \
 *     --file ~/Downloads/hisabiq-<shopId>-<snapshotId>.hbr2.enc \
 *     --restore-sqlite /tmp/hisabiq-restore-drill.sqlite
 */
import { chmod, lstat, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  decryptSnapshotEnvelope,
  isMasterKeyStrong,
  isValidBackupShopId,
  isValidSnapshotId,
  sha256Hex,
} from '../src/backup/r2-encrypted-backup.js';

const FILENAME_RE = /^hisabiq-([A-Za-z0-9][A-Za-z0-9_-]{1,63})-(snap-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8})(?:\.hbr2)?\.enc$/;
const SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const CREATE_TABLE_DDL_RE = /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))\s*\(/i;
const HEX_RE = /^(?:[0-9a-f]{2})*$/i;

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function restoreRowValue(val) {
  if (val === null || val === undefined) return null;
  if (
    typeof val === 'object' &&
    !Array.isArray(val) &&
    Object.keys(val).length === 1 &&
    typeof val.__hbr2_bytes_hex__ === 'string' &&
    HEX_RE.test(val.__hbr2_bytes_hex__)
  ) {
    return hexToBytes(val.__hbr2_bytes_hex__);
  }
  if (typeof val === 'boolean') return val ? 1 : 0;
  return val;
}

/**
 * Extracts `{ shopId, snapshotId }` from standard HisabIQ backup filenames such as:
 * `hisabiq-14b0d3af-fa43-4018-8882-62b7efa90276-snap-20261219T004430Z-a498dec1.hbr2.enc`
 */
export function parseBackupFilename(filePath) {
  const base = basename(String(filePath || '').trim());
  const match = FILENAME_RE.exec(base);
  if (!match) return null;
  const shopId = match[1];
  const snapshotId = match[2];
  if (!isValidBackupShopId(shopId) || !isValidSnapshotId(snapshotId)) {
    return null;
  }
  return { shopId, snapshotId };
}

/**
 * Independently recomputes every table's canonical SHA-256 checksum and row count
 * against `payload.tableChecksums` and `payload.tables`. Fails closed on any drift.
 */
export async function verifyDecryptedSnapshotChecksums(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Decrypted backup payload must be an object');
  }
  if (payload.format !== 'hisabiq-d1-snapshot-v1') {
    throw new Error(`Unsupported decrypted snapshot format: ${String(payload.format)}`);
  }
  if (!payload.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) {
    throw new Error('Decrypted snapshot is missing tables map');
  }

  const tableNames = Object.keys(payload.tables).sort();
  if (Number(payload.tableCount) !== tableNames.length) {
    throw new Error(`Table count mismatch: header=${payload.tableCount}, actual=${tableNames.length}`);
  }

  let verifiedRows = 0;
  const perTable = {};

  for (const name of tableNames) {
    if (!SQL_IDENT_RE.test(name)) {
      throw new Error(`Unsafe SQL table identifier in snapshot: ${name}`);
    }
    const table = payload.tables[name];
    if (!table || typeof table !== 'object' || !Array.isArray(table.rows)) {
      throw new Error(`Malformed table entry: ${name}`);
    }
    if (Number(table.rowCount) !== table.rows.length) {
      throw new Error(`Row count mismatch in table ${name}: declared=${table.rowCount}, actual=${table.rows.length}`);
    }
    const actualSha = await sha256Hex(JSON.stringify(table.rows));
    if (actualSha !== table.sha256) {
      throw new Error(`SHA-256 checksum mismatch in table ${name}`);
    }
    const summaryEntry = payload.tableChecksums?.[name];
    if (
      !summaryEntry ||
      Number(summaryEntry.rowCount) !== table.rows.length ||
      summaryEntry.sha256 !== actualSha
    ) {
      throw new Error(`Header tableChecksums mismatch in table ${name}`);
    }
    verifiedRows += table.rows.length;
    perTable[name] = { rowCount: table.rows.length, sha256: actualSha };
  }

  if (Number(payload.totalRows) !== verifiedRows) {
    throw new Error(`Total row count mismatch: header=${payload.totalRows}, actual=${verifiedRows}`);
  }

  return {
    verified: true,
    tableCount: tableNames.length,
    totalRows: verifiedRows,
    perTable,
  };
}

function assertSafeCreateTableDdl(tableName, ddl) {
  if (typeof ddl !== 'string' || !ddl.trim()) {
    throw new Error(`Missing CREATE TABLE DDL for table ${tableName}`);
  }
  if (/^\s*CREATE\s+(?:TEMP|TEMPORARY|VIRTUAL)\s+TABLE\b/i.test(ddl)) {
    throw new Error(`Refusing TEMP/VIRTUAL CREATE TABLE DDL for table ${tableName}`);
  }
  if (/\bAS\s+SELECT\b/i.test(ddl)) {
    throw new Error(`Refusing CREATE TABLE AS SELECT DDL for table ${tableName}`);
  }
  const match = CREATE_TABLE_DDL_RE.exec(ddl);
  if (!match) {
    throw new Error(`Refusing non-CREATE TABLE DDL for table ${tableName}`);
  }
  const ddlTableName = match[1] || match[2] || match[3] || match[4] || '';
  if (ddlTableName !== tableName) {
    throw new Error(`DDL table name mismatch: expected ${tableName}, got ${ddlTableName}`);
  }
}

async function assertOutputPathAvailable(filePath) {
  const abs = resolve(filePath);
  try {
    await lstat(abs);
    throw new Error(`Refusing to overwrite existing output file: ${abs}`);
  } catch (err) {
    if (err?.code === 'ENOENT') return abs;
    throw err;
  }
}

/**
 * Reconstructs a fresh local SQLite database from a verified decrypted snapshot,
 * runs `PRAGMA quick_check`, `PRAGMA foreign_key_check`, and asserts exact row
 * count parity for every restored table. Never touches remote/production D1.
 */
export async function restoreSnapshotToLocalSqlite(payload, sqlitePath) {
  const absPath = await assertOutputPathAvailable(sqlitePath);
  const tableNames = Object.keys(payload.tables || {}).sort();
  if (tableNames.length === 0) {
    throw new Error('Cannot restore an empty snapshot with zero tables');
  }

  let sqlite;
  try {
    sqlite = new DatabaseSync(absPath);
    sqlite.exec('PRAGMA trusted_schema = OFF;');
    sqlite.exec('PRAGMA foreign_keys = OFF;');
    sqlite.exec('PRAGMA journal_mode = DELETE;');

    for (const name of tableNames) {
      if (!SQL_IDENT_RE.test(name)) {
        throw new Error(`Unsafe table identifier: ${name}`);
      }
      const table = payload.tables[name];
      assertSafeCreateTableDdl(name, table.ddl);
      // Single-statement execution prevents stacked SQL statements.
      sqlite.prepare(table.ddl).run();
    }

    let restoredRows = 0;
    sqlite.exec('BEGIN IMMEDIATE;');
    try {
      for (const name of tableNames) {
        const rows = payload.tables[name].rows;
        if (rows.length === 0) continue;

        const pragmaCols = sqlite.prepare(`PRAGMA table_info("${name}")`).all();
        const validCols = new Set(pragmaCols.map((c) => String(c.name)));

        for (const row of rows) {
          const cols = Object.keys(row).filter((col) => validCols.has(col));
          if (cols.length === 0) continue;
          const colList = cols.map((c) => `"${c}"`).join(', ');
          const placeholders = cols.map(() => '?').join(', ');
          const values = cols.map((c) => restoreRowValue(row[c]));
          sqlite.prepare(`INSERT INTO "${name}" (${colList}) VALUES (${placeholders})`).run(...values);
          restoredRows += 1;
        }
      }
      sqlite.exec('COMMIT;');
    } catch (err) {
      sqlite.exec('ROLLBACK;');
      throw err;
    }

    // Verify exact per-table row count parity after commit
    for (const name of tableNames) {
      const expectedCount = payload.tables[name].rows.length;
      const countRow = sqlite.prepare(`SELECT COUNT(*) AS cnt FROM "${name}"`).get();
      if (Number(countRow?.cnt) !== expectedCount) {
        throw new Error(`Restored row count mismatch for ${name}: expected=${expectedCount}, actual=${countRow?.cnt}`);
      }
    }

    sqlite.exec('PRAGMA foreign_keys = ON;');
    const quickRows = sqlite.prepare('PRAGMA quick_check').all();
    const quickOk = quickRows.length === 1 && quickRows[0]?.quick_check === 'ok';
    if (!quickOk) {
      throw new Error('SQLite PRAGMA quick_check failed after restore');
    }
    const fkRows = sqlite.prepare('PRAGMA foreign_key_check').all();

    sqlite.close();
    sqlite = null;
    await chmod(absPath, 0o600);

    return {
      sqlitePath: absPath,
      restoredTables: tableNames.length,
      restoredRows,
      quickCheck: 'ok',
      foreignKeyIssues: fkRows.length,
    };
  } catch (err) {
    if (sqlite) {
      try { sqlite.close(); } catch { /* ignore */ }
    }
    await unlink(absPath).catch(() => {});
    throw err;
  }
}

/**
 * Full local disaster-recovery drill:
 * 1. Reads encrypted `.hbr2.enc` file from disk.
 * 2. Decrypts via per-shop HKDF-SHA256 + AES-256-GCM + AAD + SHA-256.
 * 3. Independently verifies all per-table SHA-256 checksums and row totals.
 * 4. Optionally writes decrypted JSON (`--out-json`, 0600) and/or reconstructs a
 *    local SQLite database (`--restore-sqlite`, 0600) with `PRAGMA quick_check`.
 */
export async function runLocalDecryptRestoreDrill({
  filePath,
  masterKey,
  shopId = null,
  snapshotId = null,
  outJsonPath = null,
  restoreSqlitePath = null,
} = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('Backup file path (--file) is required');
  }
  if (!isMasterKeyStrong(masterKey)) {
    throw new Error('R2_BACKUP_MASTER_KEY must be provided via env or --key-file (>= 32 chars)');
  }

  const parsedName = parseBackupFilename(filePath);
  const resolvedShopId = (shopId || parsedName?.shopId || '').trim();
  const resolvedSnapshotId = (snapshotId || parsedName?.snapshotId || '').trim();

  if (!isValidBackupShopId(resolvedShopId)) {
    throw new Error('Could not determine valid shopId (pass --shop-id <uuid>)');
  }
  if (!isValidSnapshotId(resolvedSnapshotId)) {
    throw new Error('Could not determine valid snapshotId (pass --snapshot-id <snap-...>)');
  }

  const absInput = resolve(filePath);
  const encryptedBytes = new Uint8Array(await readFile(absInput));
  const ciphertextSha256 = await sha256Hex(encryptedBytes);

  const decrypted = await decryptSnapshotEnvelope(encryptedBytes, {
    masterKey,
    shopId: resolvedShopId,
    snapshotId: resolvedSnapshotId,
  });

  const checksums = await verifyDecryptedSnapshotChecksums(decrypted.payload);

  let jsonWrittenPath = null;
  if (outJsonPath) {
    const absJson = await assertOutputPathAvailable(outJsonPath);
    await writeFile(absJson, JSON.stringify(decrypted.payload, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await chmod(absJson, 0o600);
    jsonWrittenPath = absJson;
  }

  let sqliteRestore = null;
  if (restoreSqlitePath) {
    sqliteRestore = await restoreSnapshotToLocalSqlite(decrypted.payload, restoreSqlitePath);
  }

  return {
    verified: true,
    shopId: resolvedShopId,
    snapshotId: resolvedSnapshotId,
    createdAtMs: decrypted.payload.createdAtMs,
    utcDate: decrypted.payload.utcDate,
    tableCount: checksums.tableCount,
    totalRows: checksums.totalRows,
    encryptedBytes: decrypted.encryptedBytes,
    plaintextBytes: decrypted.plaintextBytes,
    plaintextSha256: decrypted.plaintextSha256,
    ciphertextSha256,
    checksumsVerified: checksums.verified,
    ...(jsonWrittenPath ? { outJsonPath: jsonWrittenPath } : {}),
    ...(sqliteRestore ? { sqliteRestore } : {}),
  };
}

function parseCliArgs(argv) {
  const args = {
    file: null,
    shopId: null,
    snapshotId: null,
    keyFile: null,
    outJson: null,
    restoreSqlite: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === '--help' || tok === '-h') {
      args.help = true;
    } else if (tok === '--file' && argv[i + 1]) {
      args.file = argv[++i];
    } else if (tok === '--shop-id' && argv[i + 1]) {
      args.shopId = argv[++i];
    } else if (tok === '--snapshot-id' && argv[i + 1]) {
      args.snapshotId = argv[++i];
    } else if (tok === '--key-file' && argv[i + 1]) {
      args.keyFile = argv[++i];
    } else if (tok === '--out-json' && argv[i + 1]) {
      args.outJson = argv[++i];
    } else if (tok === '--restore-sqlite' && argv[i + 1]) {
      args.restoreSqlite = argv[++i];
    } else if (!tok.startsWith('-') && !args.file) {
      args.file = tok;
    } else {
      throw new Error(`Unknown or incomplete CLI argument: ${tok}`);
    }
  }
  return args;
}

const USAGE = `Usage:
  R2_BACKUP_MASTER_KEY="<your-64-hex-key>" node scripts/m12-decrypt-r2-backup.mjs \\
    --file <path/to/hisabiq-...hbr2.enc> \\
    [--restore-sqlite <path/to/restored.sqlite>] \\
    [--out-json <path/to/decrypted.json>] \\
    [--shop-id <shopId>] [--snapshot-id <snapshotId>] [--key-file <path>]
`;

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.help || !cli.file) {
    process.stdout.write(USAGE);
    process.exitCode = cli.help ? 0 : 1;
    return;
  }

  let masterKey = process.env.R2_BACKUP_MASTER_KEY || '';
  if (!masterKey && cli.keyFile) {
    masterKey = (await readFile(resolve(cli.keyFile), 'utf8')).trim();
  }

  const summary = await runLocalDecryptRestoreDrill({
    filePath: cli.file,
    masterKey,
    shopId: cli.shopId,
    snapshotId: cli.snapshotId,
    outJsonPath: cli.outJson,
    restoreSqlitePath: cli.restoreSqlite,
  });

  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    const msg = err instanceof Error ? err.message : 'Local decrypt/restore drill failed';
    process.stderr.write(`ERROR: ${msg}\n`);
    process.exitCode = 1;
  });
}
