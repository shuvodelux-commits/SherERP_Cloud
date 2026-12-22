/**
 * Test-only Support Mode diagnostics (M13-MOD1 TypeScript).
 * Never imported by deployed Workers/RPC.
 *
 * The trusted caller resolves a physical D1 binding; untrusted request data
 * must NOT choose scope.shopDb or influence SQL. A current Super Admin session,
 * one-Shop support grant and durable READ event are checked in Control D1
 * before any Shop catalog query. This is NOT a financial or Shop data API.
 */
import type { D1DatabaseLike } from '../types/worker-env.js';
import {
  authorizeLocalSupportRead,
  type AuthorizeLocalSupportReadOptions,
  type LocalSupportScopeLike,
} from './m03-local-support-read-grants.ts';

export type InspectLocalSupportShopResult =
  | { readonly status: 'invalid' }
  | { readonly status: 'denied' }
  | { readonly status: 'unavailable' }
  | {
      readonly status: 'schema-incomplete';
      readonly shopId: string;
      readonly catalog: { readonly status: 'missing' };
    }
  | {
      readonly status: 'ok';
      readonly shopId: string;
      readonly catalog: {
        readonly status: 'available';
        readonly categories: number;
        readonly units: number;
      };
    };

interface SqliteTableNameRow {
  readonly name: string;
}

interface CountRow {
  readonly n: number;
}

const CATALOG_SCHEMA = `SELECT name FROM sqlite_master
  WHERE type='table' AND name IN ('product_categories','product_units')`;

/**
 * Report only non-sensitive catalog setup health, never operational ERP
 * readiness. There is intentionally no table name or column from a caller.
 *
 * An authorized read and its Shop query involve different databases; this
 * local proof must not be exposed as a hosted RPC without separately reviewed
 * revocation-race/permission and audit policy.
 */
export async function inspectLocalSupportShop(
  controlDb: D1DatabaseLike | null | undefined,
  scope: LocalSupportScopeLike | null | undefined,
  { eventId, sessionToken, supportToken }: AuthorizeLocalSupportReadOptions = {},
): Promise<InspectLocalSupportShopResult> {
  let authorization;
  try {
    authorization = await authorizeLocalSupportRead(controlDb, scope, {
      eventId,
      sessionToken,
      supportToken,
    });
  } catch {
    return { status: 'denied' };
  }
  if (authorization?.status !== 'allowed') {
    return { status: authorization?.status === 'invalid' ? 'invalid' : 'denied' };
  }
  if (
    !scope?.shopDb ||
    typeof scope.shopDb.prepare !== 'function' ||
    typeof scope.shopId !== 'string'
  ) {
    return { status: 'denied' };
  }

  // A successful SQL-current READ audit is mandatory before these SELECTs.
  // We intentionally do not include identity markers, names, IDs or contents.
  try {
    const { results } = await scope.shopDb.prepare(CATALOG_SCHEMA).all<SqliteTableNameRow>();
    const names = new Set(results?.map((row) => row.name));
    if (!names.has('product_categories') || !names.has('product_units')) {
      return { status: 'schema-incomplete', shopId: scope.shopId, catalog: { status: 'missing' } };
    }
    const categories = await scope.shopDb
      .prepare('SELECT COUNT(*) AS n FROM product_categories')
      .first<CountRow>();
    const units = await scope.shopDb
      .prepare('SELECT COUNT(*) AS n FROM product_units')
      .first<CountRow>();
    if (
      !categories ||
      !Number.isSafeInteger(categories.n) ||
      categories.n < 0 ||
      !units ||
      !Number.isSafeInteger(units.n) ||
      units.n < 0
    ) {
      return { status: 'unavailable' };
    }
    return {
      status: 'ok',
      shopId: scope.shopId,
      catalog: { status: 'available', categories: categories.n, units: units.n },
    };
  } catch {
    // Never return partial counts or data on failed Shop queries.
    // The earlier READ audit remains a durable attempt record.
    return { status: 'unavailable' };
  }
}
