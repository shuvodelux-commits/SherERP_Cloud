/**
 * Verified Shop D1 scope resolver for hosted Read-Only Support Mode (Issue #765).
 *
 * Resolves a `ready` shop from Control D1 (`platform_shop_provisioning` +
 * `platform_shop_bindings`) to either:
 *   1. Its pre-warmed `SHOP_POOL_01..09` D1 binding in `env`, OR
 *   2. The single prebound `PLATFORM_PILOT_DB` via `verifiedPreboundPilot(env)`.
 *
 * Never trusts browser-supplied binding names. Always re-verifies the physical
 * `shop_identity` row (`shop_id`, `database_id`, `database_marker`) inside the
 * resolved Shop D1 so a swapped or misconfigured D1 binding fails closed.
 */
import { verifiedPreboundPilot } from './m03-hosted-prebound-pilot.js';

const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;

export function hostedSupportEnabled(env) {
  if (
    env?.PLATFORM_HOSTED_SUPPORT_ENABLED !== 'true' ||
    typeof env?.CONTROL_DB?.prepare !== 'function'
  ) {
    return false;
  }
  const pilotMode =
    env.PLATFORM_HOSTED_PILOT_ENABLED === 'true' &&
    env.PLATFORM_SHOP_RESERVATION_ENABLED === 'true';
  const poolMode =
    env.D1_PROVISION_MODE === 'pool' ||
    env.PLATFORM_HOSTED_SUPPORT_POOL_ENABLED === 'true';
  return pilotMode || poolMode;
}

async function verifyPhysicalIdentity(shopDb, expected) {
  if (typeof shopDb?.prepare !== 'function') return false;
  try {
    const row = await shopDb
      .prepare('SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1')
      .first();
    return (
      row?.shop_id === expected.shopId &&
      row?.database_id === expected.databaseId &&
      row?.database_marker === expected.databaseMarker
    );
  } catch {
    return false;
  }
}

export async function resolveVerifiedSupportShopScope(env, shopId) {
  if (!hostedSupportEnabled(env) || typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return null;
  }

  let row;
  try {
    row = await env.CONTROL_DB.prepare(`
      SELECT p.shop_id AS shopId,
             p.database_id AS databaseId,
             p.database_marker AS databaseMarker,
             p.binding_key AS bindingKey
      FROM platform_shop_provisioning p
      JOIN platform_shop_bindings b
        ON b.shop_id = p.shop_id
       AND b.database_id = p.database_id
       AND b.database_marker = p.database_marker
      WHERE p.shop_id = ?
        AND p.stage = 'ready'
      LIMIT 1
    `)
      .bind(shopId)
      .first();
  } catch {
    return null;
  }

  if (!row) return null;

  const bindingKey = typeof row.bindingKey === 'string' ? row.bindingKey.trim() : '';
  if (POOL_BINDING_RE.test(bindingKey) && Object.hasOwn(env, bindingKey)) {
    const poolDb = env[bindingKey];
    if (await verifyPhysicalIdentity(poolDb, row)) {
      return {
        shopId: row.shopId,
        databaseId: row.databaseId,
        databaseMarker: row.databaseMarker,
        shopDb: poolDb,
        bindingKey,
      };
    }
    return null;
  }

  const pilot = await verifiedPreboundPilot(env);
  if (
    pilot &&
    pilot.shopId === row.shopId &&
    pilot.databaseId === row.databaseId &&
    pilot.databaseMarker === row.databaseMarker
  ) {
    return {
      ...pilot,
      bindingKey: 'PLATFORM_PILOT_DB',
    };
  }

  return null;
}
