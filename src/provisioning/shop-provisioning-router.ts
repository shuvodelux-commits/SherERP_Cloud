/**
 * Unified Shop D1 Provisioning & Binding Router (MVP Pool -> Paid Dynamic API)
 * (M13-W7 TypeScript).
 *
 * - MVP ($0 Cloudflare Free): `D1_PROVISION_MODE=pool`
 *   Claims the next free pre-warmed `SHOP_POOL_01..09` binding instantly with
 *   native zero-hop D1 speed, running migrations in <=40-statement chunks so
 *   Cloudflare Free's 50-query/request cap is never breached.
 *
 * - Paid Upgrade ($5 Cloudflare Paid, after 2-3 paid shops):
 *   Switch `D1_PROVISION_MODE=dynamic` to delegate new shop creation to the
 *   existing `m03-private-shop-provisioner-worker.js` / Cloudflare D1 API while
 *   keeping earlier pooled shops permanently on their native bindings.
 */
import type { D1DatabaseLike, D1QueryResultLike, OwnerWorkerEnv } from '../types/worker-env.js';

export type ProvisioningMode = 'pool' | 'dynamic';

export interface PoolSlotEntry {
  readonly binding: string;
  readonly databaseId: string;
}

export interface ShopBindingPlacementLike {
  readonly binding?: unknown;
}

export interface ChunkedMigrationResult {
  readonly executed: number;
  readonly batches: number;
}

interface ProvisioningRow {
  readonly binding_key?: string | null;
  readonly database_id?: string | null;
}

interface BindingRow {
  readonly database_id?: string | null;
}

const POOL_BINDING_RE = /^SHOP_POOL_(?:0[1-9]|[1-9][0-9])$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function resolveProvisioningMode(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
): ProvisioningMode {
  const raw = String(env?.D1_PROVISION_MODE ?? 'pool').trim().toLowerCase();
  return raw === 'dynamic' ? 'dynamic' : 'pool';
}

/** Parses optional JSON manifest mapping pool binding names -> D1 database UUIDs. */
export function parsePoolInventory(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
): PoolSlotEntry[] {
  const raw = env?.SHOP_POOL_INVENTORY;
  let items: readonly unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      return [];
    }
  }
  const seenBindings = new Set<string>();
  const seenIds = new Set<string>();
  const valid: PoolSlotEntry[] = [];
  const envRec = env as Record<string, unknown> | null | undefined;
  for (const rawItem of items) {
    const item = rawItem as { readonly binding?: unknown; readonly databaseId?: unknown; readonly id?: unknown } | null | undefined;
    const binding = typeof item?.binding === 'string' ? item.binding.trim() : '';
    const databaseId =
      typeof item?.databaseId === 'string'
        ? item.databaseId.trim().toLowerCase()
        : typeof item?.id === 'string'
          ? item.id.trim().toLowerCase()
          : '';
    if (!POOL_BINDING_RE.test(binding) || !UUID_RE.test(databaseId)) continue;
    if (seenBindings.has(binding) || seenIds.has(databaseId)) continue;
    const bound = envRec?.[binding] as Partial<D1DatabaseLike> | undefined;
    if (!envRec || typeof bound?.prepare !== 'function') continue;
    seenBindings.add(binding);
    seenIds.add(databaseId);
    valid.push({ binding, databaseId });
  }
  return valid;
}

/** Returns unassigned pre-warmed D1 pool slots by checking Control D1 bindings. */
export async function listAvailablePoolSlots(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  controlDb: D1DatabaseLike | null | undefined,
): Promise<PoolSlotEntry[]> {
  const inventory = parsePoolInventory(env);
  if (inventory.length === 0 || typeof controlDb?.prepare !== 'function') return [];
  const usedBindings = new Set<string>();
  const usedIds = new Set<string>();

  const provRows = await controlDb
    .prepare(
      'SELECT binding_key, database_id FROM platform_shop_provisioning WHERE released_at_ms IS NULL AND (binding_key IS NOT NULL OR database_id IS NOT NULL)',
    )
    .all<ProvisioningRow>()
    .catch(async (): Promise<D1QueryResultLike<ProvisioningRow>> =>
      controlDb
        .prepare(
          'SELECT binding_key, database_id FROM platform_shop_provisioning WHERE binding_key IS NOT NULL OR database_id IS NOT NULL',
        )
        .all<ProvisioningRow>()
        .catch((): D1QueryResultLike<ProvisioningRow> => ({ results: [] })),
    );
  for (const r of provRows?.results || []) {
    if (r.binding_key) usedBindings.add(r.binding_key);
    if (r.database_id) usedIds.add(String(r.database_id).toLowerCase());
  }

  const bindRows = await controlDb
    .prepare('SELECT database_id FROM platform_shop_bindings WHERE released_at_ms IS NULL')
    .all<BindingRow>()
    .catch(async (): Promise<D1QueryResultLike<BindingRow>> =>
      controlDb
        .prepare('SELECT database_id FROM platform_shop_bindings')
        .all<BindingRow>()
        .catch((): D1QueryResultLike<BindingRow> => ({ results: [] })),
    );
  for (const r of bindRows?.results || []) {
    if (r.database_id) usedIds.add(String(r.database_id).toLowerCase());
  }

  return inventory.filter(
    (slot) => !usedBindings.has(slot.binding) && !usedIds.has(slot.databaseId),
  );
}

/**
 * Executes SQL statements in bounded batches (default 40 per batch) so D1
 * provisioning stays safely under Cloudflare Free's 50-query/request ceiling.
 */
export async function runChunkedShopMigrations(
  shopDb: D1DatabaseLike | null | undefined,
  statements: readonly unknown[] | unknown,
  { chunkSize = 40 }: { readonly chunkSize?: number } = {},
): Promise<ChunkedMigrationResult> {
  if (typeof shopDb?.prepare !== 'function' || typeof shopDb?.batch !== 'function') {
    throw new TypeError('Valid D1 shopDb binding required');
  }
  const clean = (Array.isArray(statements) ? statements : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  const safeSize =
    Number.isSafeInteger(chunkSize) && chunkSize >= 1 && chunkSize <= 45 ? chunkSize : 40;
  let executed = 0;
  let batches = 0;
  for (let i = 0; i < clean.length; i += safeSize) {
    const slice = clean.slice(i, i + safeSize);
    const results = await shopDb.batch<D1QueryResultLike>(slice.map((sql) => shopDb.prepare(sql)));
    if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
      throw new Error('SHOP_MIGRATION_BATCH_FAILED');
    }
    executed += slice.length;
    batches += 1;
  }
  return { executed, batches };
}

/**
 * Resolves a Shop's D1 binding for either pooled (`SHOP_POOL_01..09`),
 * pilot (`PLATFORM_PILOT_DB`), or dynamically published bindings (`SHOP_<HEX>`).
 */
export function resolveShopDbBinding(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  placement: ShopBindingPlacementLike | null | undefined,
): D1DatabaseLike | null {
  if (!env || !placement || typeof placement.binding !== 'string') return null;
  const binding = placement.binding.trim();
  const allowed =
    binding === 'PLATFORM_PILOT_DB' ||
    POOL_BINDING_RE.test(binding) ||
    /^SHOP_[A-F0-9]{32}$/.test(binding);
  if (!allowed || !Object.hasOwn(env, binding)) return null;
  const db = (env as Record<string, unknown>)[binding] as Partial<D1DatabaseLike> | undefined;
  return typeof db?.prepare === 'function' ? (db as D1DatabaseLike) : null;
}
