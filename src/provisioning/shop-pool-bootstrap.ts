/**
 * M03 Phase 5 (M13-W7 TypeScript): Automatic Pre-Warmed Shop D1 Pool Bootstrapper.
 *
 * Safely initializes a newly claimed `SHOP_POOL_01..09` D1 database inside the
 * Cloudflare Worker Free tier (<= 30 statements/batch, well under the 50-subrequest
 * cap):
 *   1. Creates `shop_identity` (if absent)
 *   2. Seeds the immutable `(1, shop_id, database_id, database_marker)` row
 *      (failing closed if a different shop's identity already exists)
 *   3. Executes the full Shop ERP migration bundle (including `shop_owner_write_grant`
 *      and all HisabIQ ERP tables through `0037`)
 *   4. On already-initialized shops, applies any missing idempotent additive
 *      upgrade statements (`upgradeSql`, `0031`–`0037`) cleanly
 *   5. Verifies `shop_identity` and `shop_owner_write_grant` before returning ready.
 */
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types/worker-env.js';
import { runChunkedShopMigrations } from './shop-provisioning-router.ts';
import {
  BUSINESS_PROFILE_V1_KEY,
  buildInitialBusinessProfileV1,
} from '../modules/business-type-presets.ts';

export interface BootstrapPoolShopOptions {
  readonly shopDb?: D1DatabaseLike | null;
  readonly shopId?: unknown;
  readonly databaseId?: unknown;
  readonly databaseMarker?: unknown;
  readonly identitySql?: readonly string[];
  readonly schemaSql?: readonly string[];
  readonly upgradeSql?: readonly string[];
  readonly chunkSize?: number;
  readonly businessName?: unknown;
  readonly businessCategory?: unknown;
}

export interface BootstrapPoolShopResult {
  readonly status: 'bootstrapped' | 'upgraded' | 'already-initialized';
  readonly executedStatements: number;
  readonly batches: number;
}

interface ShopIdentityRow {
  readonly shop_id?: string;
  readonly database_id?: string;
  readonly database_marker?: string;
}

interface CountRow {
  readonly n?: number | string;
}

interface PragmaColumnRow {
  readonly name?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_SQL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALTER_TABLE_ADD_COLUMN_RE =
  /^\s*ALTER\s+TABLE\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))\s+ADD\s+(?:COLUMN\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_]*))\b/i;

const UPGRADE_SENTINEL_TABLES: readonly string[] = [
  'owner_warranty_cases',
  'owner_purchase_drafts',
  'owner_audit_events',
  'owner_v2_sales',
  'owner_quotations',
  'owner_cheques',
  'owner_product_tile_specs',
  'owner_sms_logs',
  'owner_v2_stock_lots',
  'owner_v2_sale_lot_draws',
  'owner_v2_purchase_extra_costs',
  'owner_party_profile_photos',
  'owner_cash_bank_transfers',
  'owner_expense_items',
  'owner_expense_payments',
  'owner_finance_payments',
];

/**
 * Inspects `upgradeSql` for `ALTER TABLE <table> ADD [COLUMN] <col>` statements
 * against `pragma_table_info(?)`, stripping columns that already exist so
 * additive upgrades (including migration 0044) are safe and idempotent on re-run.
 */
async function filterAlreadyAppliedAlterTableColumns(
  shopDb: D1DatabaseLike,
  statements: readonly string[],
): Promise<{ readonly statements: string[]; readonly missingAlterCount: number }> {
  const columnCache = new Map<string, Set<string>>();
  const filtered: string[] = [];
  let missingAlterCount = 0;

  for (const raw of statements) {
    const stmt = String(raw || '').trim();
    if (!stmt) continue;
    const match = ALTER_TABLE_ADD_COLUMN_RE.exec(stmt);
    if (!match) {
      filtered.push(stmt);
      continue;
    }
    const tableName = (match[1] || match[2] || match[3] || match[4] || '').trim();
    const columnName = (match[5] || match[6] || match[7] || match[8] || '').trim();
    if (!SAFE_SQL_IDENT_RE.test(tableName) || !SAFE_SQL_IDENT_RE.test(columnName)) {
      filtered.push(stmt);
      missingAlterCount += 1;
      continue;
    }
    const tableKey = tableName.toLowerCase();
    let cols = columnCache.get(tableKey);
    if (!cols) {
      const res = await shopDb
        .prepare('SELECT name FROM pragma_table_info(?)')
        .bind(tableName)
        .all<PragmaColumnRow>();
      cols = new Set(
        (res?.results ?? [])
          .map((row) => (typeof row?.name === 'string' ? row.name.trim().toLowerCase() : ''))
          .filter(Boolean),
      );
      columnCache.set(tableKey, cols);
    }
    const colKey = columnName.toLowerCase();
    if (cols.has(colKey)) {
      continue;
    }
    cols.add(colKey);
    missingAlterCount += 1;
    filtered.push(stmt);
  }
  return { statements: filtered, missingAlterCount };
}

function isWordChar(ch: string): boolean {
  return (
    (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9') ||
    ch === '_'
  );
}

/**
 * Splits a SQLite migration file into executable top-level statements while
 * preserving `CREATE [TEMP|TEMPORARY] TRIGGER ... BEGIN ... [CASE ... END] ... END;`
 * blocks and string literals containing semicolons or SQL keywords.
 */
export function splitSqlStatements(sql: unknown): string[] {
  if (typeof sql !== 'string' || !sql.trim()) return [];
  const statements: string[] = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  let isTriggerStmt = false;
  let inTriggerBody = false;
  let caseDepth = 0;

  const pushCurrent = (): void => {
    const trimmed = buf.trim();
    if (trimmed) statements.push(trimmed);
    buf = '';
    isTriggerStmt = false;
    inTriggerBody = false;
    caseDepth = 0;
  };

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1] || '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        buf += '\n';
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
        buf += ' ';
      }
      continue;
    }
    if (inSingle) {
      buf += ch;
      if (ch === "'") {
        if (next === "'") {
          buf += next;
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      buf += ch;
      if (ch === '"') {
        if (next === '"') {
          buf += next;
          i += 1;
        } else {
          inDouble = false;
        }
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      buf += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      buf += ch;
      continue;
    }

    if (isWordChar(ch)) {
      let j = i;
      while (j < sql.length && isWordChar(sql[j])) j += 1;
      const word = sql.slice(i, j);
      const upper = word.toUpperCase();
      buf += word;
      i = j - 1;

      if (!isTriggerStmt && upper === 'TRIGGER') {
        if (/^\s*CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(buf)) {
          isTriggerStmt = true;
        }
      } else if (isTriggerStmt && !inTriggerBody && upper === 'BEGIN') {
        inTriggerBody = true;
        caseDepth = 0;
      } else if (inTriggerBody) {
        if (upper === 'CASE') {
          caseDepth += 1;
        } else if (upper === 'END') {
          if (caseDepth > 0) {
            caseDepth -= 1;
          } else {
            inTriggerBody = false;
          }
        }
      }
      continue;
    }

    if (ch === ';' && !inTriggerBody) {
      pushCurrent();
      continue;
    }

    buf += ch;
  }

  pushCurrent();
  return statements;
}

/**
 * Bootstraps an empty (or upgrades an already-initialized) pre-warmed Shop D1
 * pool slot with immutable `shop_identity`, `shop_owner_write_grant`, and the
 * complete HisabIQ ERP schema. Idempotent if the same shop is already current;
 * refuses to overwrite a database belonging to another shop.
 */
export async function bootstrapPoolShopDatabase({
  shopDb,
  shopId,
  databaseId,
  databaseMarker,
  identitySql,
  schemaSql,
  upgradeSql = [],
  chunkSize = 30,
  businessName = '',
  businessCategory = '',
}: BootstrapPoolShopOptions = {}): Promise<BootstrapPoolShopResult> {
  if (typeof shopDb?.prepare !== 'function' || typeof shopDb?.batch !== 'function') {
    throw new TypeError('SHOP_DB_BINDING_REQUIRED');
  }
  if (
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    typeof databaseId !== 'string' ||
    !UUID_RE.test(databaseId) ||
    typeof databaseMarker !== 'string' ||
    !UUID_RE.test(databaseMarker)
  ) {
    throw new TypeError('SHOP_IDENTITY_SCOPE_INVALID');
  }
  if (
    !Array.isArray(identitySql) ||
    identitySql.length === 0 ||
    !Array.isArray(schemaSql) ||
    schemaSql.length === 0
  ) {
    throw new TypeError('SHOP_BOOTSTRAP_SQL_REQUIRED');
  }

  let executedStatements = 0;
  let batches = 0;

  // 1. Ensure shop_identity table exists
  const hasIdentityTable = await shopDb.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'shop_identity' LIMIT 1",
  ).first();

  if (!hasIdentityTable) {
    const res = await runChunkedShopMigrations(shopDb, identitySql, { chunkSize });
    executedStatements += res.executed;
    batches += res.batches;
  }

  // 2. Check or seed immutable shop_identity singleton row (MUST precede 0002_shop_owner_write_grant FK)
  const existingIdentity = await shopDb.prepare(
    'SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1 LIMIT 1',
  ).first<ShopIdentityRow>();

  if (existingIdentity) {
    if (
      existingIdentity.shop_id !== shopId ||
      existingIdentity.database_id !== databaseId ||
      existingIdentity.database_marker !== databaseMarker
    ) {
      throw new Error('SHOP_IDENTITY_CONFLICT');
    }
  } else {
    await shopDb.prepare(
      'INSERT INTO shop_identity (singleton, shop_id, database_id, database_marker) VALUES (1, ?, ?, ?)',
    ).bind(shopId, databaseId, databaseMarker).run();
    executedStatements += 1;
    batches += 1;
  }

  // 3. Check whether base ERP schema (0002..0030) is already installed
  const schemaCheck = await shopDb.prepare(
    "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('shop_owner_write_grant', 'owner_staff_sessions')",
  ).first<CountRow>();
  const alreadyInitialized = Number(schemaCheck?.n ?? 0) === 2;
  let upgraded = false;

  if (!alreadyInitialized) {
    const res = await runChunkedShopMigrations(shopDb, schemaSql, { chunkSize });
    executedStatements += res.executed;
    batches += res.batches;
  } else if (Array.isArray(upgradeSql) && upgradeSql.length > 0) {
    const joinedUpgrade = upgradeSql.join('\n');
    const expectedSentinels = UPGRADE_SENTINEL_TABLES.filter((tbl) => joinedUpgrade.includes(tbl));
    let missingSentinels = false;
    if (expectedSentinels.length > 0) {
      const placeholders = expectedSentinels.map(() => '?').join(', ');
      const extCheck = await shopDb
        .prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN (${placeholders})`)
        .bind(...expectedSentinels)
        .first<CountRow>();
      missingSentinels = Number(extCheck?.n ?? 0) < expectedSentinels.length;
    }
    const { statements: filteredUpgradeSql, missingAlterCount } =
      await filterAlreadyAppliedAlterTableColumns(shopDb, upgradeSql);
    if ((missingSentinels || missingAlterCount > 0) && filteredUpgradeSql.length > 0) {
      const res = await runChunkedShopMigrations(shopDb, filteredUpgradeSql, { chunkSize });
      executedStatements += res.executed;
      batches += res.batches;
      upgraded = true;
    }
  }

  // 4. Fail-closed verification of immutable identity + write-grant singleton
  const verifiedIdentity = await shopDb.prepare(
    'SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1 LIMIT 1',
  ).first<ShopIdentityRow>();
  if (
    verifiedIdentity?.shop_id !== shopId ||
    verifiedIdentity?.database_id !== databaseId ||
    verifiedIdentity?.database_marker !== databaseMarker
  ) {
    throw new Error('SHOP_IDENTITY_VERIFICATION_FAILED');
  }

  const grantRow = await shopDb.prepare(
    'SELECT singleton FROM shop_owner_write_grant WHERE singleton = 1 LIMIT 1',
  ).first();
  if (!grantRow) {
    throw new Error('SHOP_WRITE_GRANT_VERIFICATION_FAILED');
  }

  // 5. Idempotently seed initial business name and business-type defaults on fresh shops
  const cleanName = typeof businessName === 'string' ? businessName.trim() : '';
  const cleanCategory = typeof businessCategory === 'string' ? businessCategory.trim() : '';
  if (!alreadyInitialized && (cleanName || cleanCategory)) {
    const seedStmts: D1PreparedStatementLike[] = [];
    if (cleanName) {
      seedStmts.push(
        shopDb.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)')
          .bind('Shop Name', cleanName),
      );
    }
    if (cleanCategory) {
      const profile = buildInitialBusinessProfileV1(cleanCategory);
      seedStmts.push(
        shopDb.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)')
          .bind(BUSINESS_PROFILE_V1_KEY, JSON.stringify(profile)),
      );
    }
    if (seedStmts.length > 0) {
      await shopDb.batch(seedStmts);
      executedStatements += seedStmts.length;
      batches += 1;
    }
  }

  return {
    status: !alreadyInitialized ? 'bootstrapped' : upgraded ? 'upgraded' : 'already-initialized',
    executedStatements,
    batches,
  };
}
