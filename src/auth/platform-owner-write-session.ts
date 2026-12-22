import type { OwnerWorkerEnv } from '../types/worker-env.js';
import { publishOwnerWriteGrant, fenceOwnerWriteGrant } from '../db/shop-owner-write-grant.ts';
import {
  OWNER_SESSION_FRESH_SQL,
  OWNER_SESSION_MAX_AGE_SECONDS,
} from './platform-owner-session-deadline.ts';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.ts';
import { pilotShopConfiguration, pilotShopIdentityMatches } from './platform-shop-binding.ts';
import { hashOpaqueSessionToken } from './session-token.ts';

export type DisablePlatformShopOwnerStatus = 'denied' | 'mismatch' | 'disabled';

interface GrantClaimRow {
  readonly generation: number;
  readonly expiresAtMs: number;
}

interface ExistingClaimRow {
  readonly generation: number;
  readonly database_id: string;
  readonly database_marker: string;
}

// Reserve before publishing. Session rotation, deletion and disable cannot
// commit while a publication is outstanding, including a lost Shop response.
export async function publishCurrentOwnerWriteSession(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  token: unknown,
): Promise<boolean> {
  const scope = pilotShopConfiguration(env);
  const hash = await hashOpaqueSessionToken(token);
  const controlDb = env?.CONTROL_DB;
  if (!scope || !hash || !controlDb) return false;
  const { shopId, databaseId, databaseMarker, shopDb } = scope;
  const current = await controlDb
    .prepare(`INSERT INTO platform_owner_grant_claim(shop_id,token_hash,generation)
    SELECT s.shop_id,s.token_hash,g.generation FROM platform_shop_owner_sessions s
    JOIN platform_owner_session_generation g ON g.shop_id=s.shop_id
    JOIN platform_shop_owner_access a ON a.shop_id=s.shop_id AND a.enabled=1
    JOIN platform_shop_bindings b ON b.shop_id=s.shop_id
    WHERE s.shop_id=? AND s.token_hash=? AND b.database_id=? AND b.database_marker=?
      AND ${OWNER_SESSION_FRESH_SQL}
    ON CONFLICT(shop_id) DO UPDATE SET token_hash=excluded.token_hash
    WHERE platform_owner_grant_claim.token_hash=excluded.token_hash
      AND platform_owner_grant_claim.generation=excluded.generation
    RETURNING generation,(SELECT s.issued_at_ms + ${OWNER_SESSION_MAX_AGE_SECONDS * 1000}
      FROM platform_shop_owner_sessions s
      WHERE s.shop_id=platform_owner_grant_claim.shop_id
        AND s.token_hash=platform_owner_grant_claim.token_hash) AS expiresAtMs`)
    .bind(shopId, hash, databaseId, databaseMarker)
    .first<GrantClaimRow>();
  if (!current || !Number.isSafeInteger(current.expiresAtMs)) return false;
  return publishOwnerWriteGrant(shopDb, scope, token, current.generation, current.expiresAtMs);
}

// Only trusted callers may supply the digest selected by an authenticated
// session change. The digest can also identify a login cancelled via challenge.
export async function fenceOwnerSession(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  sessionHash: string | null | undefined,
): Promise<void> {
  if (env?.OWNER_WRITE_GRANTS_ENABLED !== 'true' || !sessionHash) return;
  const scope = pilotShopConfiguration(env);
  const db = env?.CONTROL_DB;
  if (!scope || !db) throw new Error('Owner write scope unavailable');
  const claim = await db
    .prepare(`SELECT c.generation,b.database_id,b.database_marker FROM platform_owner_grant_claim c
    JOIN platform_shop_bindings b ON b.shop_id=c.shop_id WHERE c.shop_id=? AND c.token_hash=?`)
    .bind(scope.shopId, sessionHash)
    .first<ExistingClaimRow>();
  if (!claim) return;
  if (claim.database_id !== scope.databaseId || claim.database_marker !== scope.databaseMarker) {
    throw new Error('Owner binding mismatch');
  }
  if (!(await fenceOwnerWriteGrant(scope.shopDb, scope, sessionHash, claim.generation))) {
    throw new Error('Owner grant withdrawal incomplete');
  }
  await db
    .prepare(`DELETE FROM platform_owner_grant_claim
    WHERE shop_id=? AND token_hash=? AND generation=?`)
    .bind(scope.shopId, sessionHash, claim.generation)
    .run();
}

export async function finishOwnerLogin<T extends string | null | undefined>(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  token: T,
): Promise<T> {
  if (
    token &&
    env?.OWNER_WRITE_GRANTS_ENABLED === 'true' &&
    !(await publishCurrentOwnerWriteSession(env, token))
  ) {
    throw new Error('Owner write grant unavailable');
  }
  return token;
}

// First-Owner identity is immutable. Disable access and let the existing
// Control triggers remove the login challenge and session atomically.
export async function disablePlatformShopOwner(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  shopId: unknown,
  platformToken: unknown,
): Promise<DisablePlatformShopOwnerStatus> {
  const adminHash = await hashOpaqueSessionToken(platformToken);
  const db = env?.CONTROL_DB;
  if (
    !adminHash ||
    !db ||
    !(await db.prepare(`SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}`).bind(adminHash).first())
  ) {
    return 'denied';
  }
  const scope = pilotShopConfiguration(env);
  if (!scope || scope.shopId !== shopId || !(await pilotShopIdentityMatches(scope))) {
    return 'mismatch';
  }
  const match = `EXISTS(SELECT 1 FROM platform_shop_bindings
    WHERE shop_id=? AND database_id=? AND database_marker=?)`;
  const tuple = [shopId, scope.databaseId, scope.databaseMarker] as const;
  const session = await db
    .prepare(`SELECT token_hash FROM platform_shop_owner_sessions WHERE shop_id=? AND ${match}`)
    .bind(shopId, ...tuple)
    .first<{ readonly token_hash?: string | null }>();
  await fenceOwnerSession(env, session?.token_hash);
  const disabled = await db
    .prepare(`UPDATE platform_shop_owner_access SET enabled=0 WHERE shop_id=? AND ${match}
    AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM}) RETURNING shop_id`)
    .bind(shopId, ...tuple, adminHash)
    .first<{ readonly shop_id: string }>();
  return disabled ? 'disabled' : 'denied';
}
