/**
 * M03/M04: Shared SQL-time Owner / Staff write authorization helper for Shop D1 adapters
 * (M13-DB1 TypeScript).
 *
 * - Default (`isStaff = false`): enforces `shop_identity` + active `shop_owner_write_grant`
 *   (compatible with all Shop D1 schemas, including pre-0030 unit-test fixtures).
 * - Staff (`isStaff = true`): enforces `shop_identity` + active, unrevoked
 *   `owner_staff_sessions` joined to active `owner_staff_users` and matching
 *   `auth_version` / `role_name` (requires 0030 migration).
 */
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types/worker-env.js';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';

export interface BatchCapableShopD1Database extends D1DatabaseLike {
  batch<T = unknown>(statements: readonly D1PreparedStatementLike[]): Promise<readonly T[]>;
}

export interface OwnerOrStaffWriteScopeLike {
  readonly shopDb?: D1DatabaseLike | null;
  readonly shopId?: string | null;
  readonly databaseId?: string | null;
  readonly databaseMarker?: string | null;
  readonly isStaff?: boolean;
}

export interface ResolvedOwnerOrStaffAuthContext {
  readonly db: BatchCapableShopD1Database;
  readonly sql: string;
  readonly isStaff: boolean;
  readonly bindings: readonly [string, string, string, string];
}

const NOW_SQL = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

export const OWNER_WRITE_AUTH_SQL = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms > ${NOW_SQL})`;

export const STAFF_WRITE_AUTH_SQL = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN owner_staff_sessions s ON s.shop_id=i.shop_id
  JOIN owner_staff_users u ON u.user_id=s.user_id
  LEFT JOIN owner_staff_roles r ON r.role_name=u.role_name
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND s.token_hash=? AND s.revoked_at_ms IS NULL
    AND s.expires_at_ms > ${NOW_SQL}
    AND u.status='Active' AND u.auth_version=s.user_auth_version
    AND u.role_name=s.role_name
    AND (u.role_name='Administrator' OR r.status='Active'))`;

export async function resolveOwnerOrStaffAuthContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
  isStaff: boolean = Boolean(scope?.isStaff),
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  if (!scope?.shopDb || typeof scope.shopDb.batch !== 'function') return null;
  if (!scope.shopId || !scope.databaseId || !scope.databaseMarker) return null;
  const tokenHash = await hashOpaqueSessionToken(token);
  if (!tokenHash) return null;
  const staff = isStaff === true;
  return {
    db: scope.shopDb as BatchCapableShopD1Database,
    sql: staff ? STAFF_WRITE_AUTH_SQL : OWNER_WRITE_AUTH_SQL,
    isStaff: staff,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, tokenHash],
  };
}
