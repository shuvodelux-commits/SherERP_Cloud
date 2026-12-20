/**
 * M12 Step 2 (M13-W1 TypeScript): Scheduled Automatic Daily R2 Encrypted Shop Backup & Retention Engine.
 *
 * Security & Accounting Invariants:
 * - Flag-gated & fail-closed: no-op unless `OWNER_R2_BACKUP_ENABLED === 'true'`,
 *   `OWNER_WRITE_GRANTS_ENABLED === 'true'`, `HISABIQ_SYNC_R2` is bound, and
 *   `R2_BACKUP_MASTER_KEY` (>= 32 chars) is configured.
 * - Zero production D1 writes: uses read-only `exportShopD1Snapshot` and verifies
 *   each Shop D1's physical `shop_identity` matches Control D1 `(shop_id, database_id,
 *   database_marker)` before exporting.
 * - Idempotent daily runs: skips creating a duplicate snapshot if the shop already has
 *   a backup recorded for the current UTC date (`YYYY-MM-DD`) unless `force: true`.
 * - Safe retention pruning: removes daily archives older than `retentionDays` (default 30,
 *   clamped 7..365) strictly inside `shops/<shopId>/snapshots/daily/`, NEVER deleting
 *   the shop's `latestSnapshotId`, `snapshots/latest.json.gz.enc`, or `manifest.json`.
 * - Fault isolation: a single shop error never blocks backups for other shops, and
 *   returns only secret-free metadata summaries.
 */
import type {
  D1DatabaseLike,
  OwnerWorkerEnv,
  R2BucketLike,
} from '../types/worker-env.js';
import {
  buildShopR2Keys,
  exportShopD1Snapshot,
  formatUtcDate,
  getR2BackupConfigStatus,
  isValidBackupShopId,
  readShopManifestFromR2,
  writeEncryptedShopSnapshotToR2,
  type R2ManifestSnapshotEntry,
} from './r2-encrypted-backup.ts';

export const DEFAULT_R2_BACKUP_RETENTION_DAYS = 30;
export const MIN_R2_BACKUP_RETENTION_DAYS = 7;
export const MAX_R2_BACKUP_RETENTION_DAYS = 365;
export const DEFAULT_R2_BACKUP_CRON = '0 21 * * *'; // 21:00 UTC = 03:00 AM Asia/Dhaka

const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_KEY_SNAPSHOT_RE = /\/(snap-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[0-9a-f]{8})\.json\.gz\.enc$/;
const MAX_R2_LIST_PAGES = 500;

interface ControlBindingRow {
  readonly shop_id?: unknown;
  readonly database_id?: unknown;
  readonly database_marker?: unknown;
  readonly binding_key?: unknown;
}

export interface BoundBackupShop {
  readonly shopId: string;
  readonly databaseId: string;
  readonly databaseMarker: string;
  readonly bindingKey: string;
  readonly shopDb: D1DatabaseLike;
}

export interface PruneDailySnapshotsResult {
  readonly prunedCount: number;
  readonly prunedSnapshotIds: readonly string[];
  readonly retainedCount: number;
}

export interface ScheduledShopBackupOutcome {
  readonly shopId: string;
  readonly bindingKey: string;
  readonly status: 'backed-up' | 'already-backed-up' | 'failed';
  readonly snapshotId?: string | null;
  readonly tableCount?: number;
  readonly totalRows?: number;
  readonly encryptedBytes?: number;
  readonly prunedCount?: number;
}

export interface ScheduledDailyBackupRunResult {
  readonly status: 'skipped' | 'completed' | 'failed';
  readonly reason?: 'flag-disabled' | 'bucket-unbound' | 'master-key-missing';
  readonly utcDate: string;
  readonly retentionDays: number;
  readonly totalShops: number;
  readonly backedUpCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly prunedCount: number;
  readonly results: readonly ScheduledShopBackupOutcome[];
}

/**
 * Parses an optional retention window in days, clamping to [7, 365] and falling back
 * to `DEFAULT_R2_BACKUP_RETENTION_DAYS` (30).
 */
export function resolveBackupRetentionDays(raw: unknown): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_R2_BACKUP_RETENTION_DAYS;
  }
  const n = Number(raw);
  if (!Number.isInteger(n)) return DEFAULT_R2_BACKUP_RETENTION_DAYS;
  if (n < MIN_R2_BACKUP_RETENTION_DAYS) return MIN_R2_BACKUP_RETENTION_DAYS;
  if (n > MAX_R2_BACKUP_RETENTION_DAYS) return MAX_R2_BACKUP_RETENTION_DAYS;
  return n;
}

function resolveShopDbFromEnv(
  env: OwnerWorkerEnv,
  row: ControlBindingRow,
): { readonly bindingKey: string; readonly shopDb: D1DatabaseLike } | null {
  if (!env || !row || typeof row.shop_id !== 'string' || typeof row.database_id !== 'string') {
    return null;
  }
  const bindingKey = typeof row.binding_key === 'string' ? row.binding_key.trim() : '';
  if (POOL_BINDING_RE.test(bindingKey) && Object.hasOwn(env, bindingKey)) {
    const poolDb = env[bindingKey] as D1DatabaseLike | undefined;
    if (typeof poolDb?.prepare === 'function') {
      return { bindingKey, shopDb: poolDb };
    }
  }
  if (
    row.shop_id === env.PLATFORM_PILOT_SHOP_ID &&
    row.database_id === env.PLATFORM_PILOT_D1_ID &&
    typeof env.PLATFORM_PILOT_DB?.prepare === 'function'
  ) {
    return { bindingKey: 'PLATFORM_PILOT_DB', shopDb: env.PLATFORM_PILOT_DB };
  }
  return null;
}

async function verifyPhysicalShopIdentity(
  shopDb: D1DatabaseLike,
  expected: { readonly shopId: string; readonly databaseId: string; readonly databaseMarker: string },
): Promise<boolean> {
  if (!shopDb || typeof shopDb.prepare !== 'function') return false;
  try {
    const row = await shopDb.prepare(
      'SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1 LIMIT 1',
    ).first();
    if (!row) return false;
    return (
      row.shop_id === expected.shopId &&
      row.database_id === expected.databaseId &&
      row.database_marker === expected.databaseMarker
    );
  } catch {
    return false;
  }
}

/**
 * Discovers all bound shops from `CONTROL_DB` (multi-shop pool + pilot) or falls back
 * to the configured single pilot shop, verifying physical `shop_identity` on each D1.
 */
export async function discoverBoundBackupShops(
  env: OwnerWorkerEnv = {},
): Promise<BoundBackupShop[]> {
  const candidates: BoundBackupShop[] = [];
  const seenShopIds = new Set<string>();

  if (typeof env?.CONTROL_DB?.prepare === 'function') {
    try {
      const hasBindings = await env.CONTROL_DB.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'platform_shop_bindings' LIMIT 1",
      ).first();
      if (hasBindings?.name === 'platform_shop_bindings') {
        const hasProvisioning = await env.CONTROL_DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'platform_shop_provisioning' LIMIT 1",
        ).first();
        const sql = hasProvisioning?.name === 'platform_shop_provisioning'
          ? `SELECT b.shop_id, b.database_id, b.database_marker, p.binding_key
             FROM platform_shop_bindings b
             LEFT JOIN platform_shop_provisioning p ON p.shop_id = b.shop_id
             ORDER BY b.verified_at_ms ASC`
          : `SELECT b.shop_id, b.database_id, b.database_marker, NULL AS binding_key
             FROM platform_shop_bindings b
             ORDER BY b.verified_at_ms ASC`;
        const res = await env.CONTROL_DB.prepare(sql).all<ControlBindingRow>();
        const rows = Array.isArray(res?.results) ? res.results : [];
        for (const row of rows) {
          if (typeof row?.shop_id !== 'string' || !row.shop_id || seenShopIds.has(row.shop_id)) continue;
          const resolved = resolveShopDbFromEnv(env, row);
          if (!resolved) continue;
          seenShopIds.add(row.shop_id);
          candidates.push({
            shopId: row.shop_id,
            databaseId: String(row.database_id ?? ''),
            databaseMarker: String(row.database_marker ?? ''),
            bindingKey: resolved.bindingKey,
            shopDb: resolved.shopDb,
          });
        }
      }
    } catch {
      // Fall through to pilot fallback if Control D1 read fails
    }
  }

  // Fallback / ensure pilot shop is included when configured directly
  const pilotShopId = typeof env?.PLATFORM_PILOT_SHOP_ID === 'string' ? env.PLATFORM_PILOT_SHOP_ID.trim() : '';
  const pilotDbId = typeof env?.PLATFORM_PILOT_D1_ID === 'string' ? env.PLATFORM_PILOT_D1_ID.trim() : '';
  const pilotMarker = typeof env?.PLATFORM_PILOT_MARKER === 'string' ? env.PLATFORM_PILOT_MARKER.trim() : '';
  if (
    pilotShopId &&
    !seenShopIds.has(pilotShopId) &&
    UUID_RE.test(pilotShopId) &&
    UUID_RE.test(pilotDbId) &&
    UUID_RE.test(pilotMarker) &&
    typeof env?.PLATFORM_PILOT_DB?.prepare === 'function'
  ) {
    seenShopIds.add(pilotShopId);
    candidates.push({
      shopId: pilotShopId,
      databaseId: pilotDbId,
      databaseMarker: pilotMarker,
      bindingKey: 'PLATFORM_PILOT_DB',
      shopDb: env.PLATFORM_PILOT_DB,
    });
  }

  const verified: BoundBackupShop[] = [];
  for (const item of candidates) {
    if (!isValidBackupShopId(item.shopId)) continue;
    const identityMatches = await verifyPhysicalShopIdentity(item.shopDb, item);
    if (!identityMatches) continue;
    verified.push(item);
  }
  return verified;
}

function parseSnapshotKeyTimestampMs(
  key: string,
): { readonly snapshotId: string; readonly createdAtMs: number } | null {
  const match = DAILY_KEY_SNAPSHOT_RE.exec(String(key || ''));
  if (!match) return null;
  const [, snapshotId, y, m, d, hh, mm, ss] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
  if (!Number.isFinite(ms)) return null;
  return { snapshotId, createdAtMs: ms };
}

/**
 * Deletes expired daily snapshots older than `retentionDays` from a shop's R2 prefix
 * (both manifest-tracked and orphaned objects via paginated R2 `list()`), while strictly
 * protecting `latestSnapshotId`, `latest.json.gz.enc`, and `manifest.json`.
 */
export async function pruneExpiredDailySnapshotsFromR2(
  r2Bucket: R2BucketLike | undefined,
  {
    shopId,
    nowMs = Date.now(),
    retentionDays = DEFAULT_R2_BACKUP_RETENTION_DAYS,
  }: {
    readonly shopId?: string;
    readonly nowMs?: number;
    readonly retentionDays?: number | string;
  } = {},
): Promise<PruneDailySnapshotsResult> {
  if (!r2Bucket || typeof r2Bucket.get !== 'function' || typeof r2Bucket.put !== 'function') {
    return { prunedCount: 0, prunedSnapshotIds: [], retainedCount: 0 };
  }
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for backup retention pruning');
  }

  const days = resolveBackupRetentionDays(retentionDays);
  const cutoffMs = Math.trunc(Number(nowMs)) - days * DAY_MS;
  const manifest = await readShopManifestFromR2(r2Bucket, { shopId });
  const keys = buildShopR2Keys(shopId);

  const retained: R2ManifestSnapshotEntry[] = [];
  const expiredByKey = new Map<string, { readonly snapshotId: string; readonly key: string }>();

  for (const entry of manifest.snapshots) {
    const snapId = typeof entry?.snapshotId === 'string' ? entry.snapshotId : '';
    const createdAt = Number(entry?.createdAtMs || 0);
    const key = typeof entry?.key === 'string' ? entry.key : '';
    const isLatest = Boolean(snapId && snapId === manifest.latestSnapshotId);
    const isSafeDailyKey = key.startsWith(keys.snapshotsPrefix) && key !== keys.latestKey && key !== keys.manifestKey;

    if (!isLatest && isSafeDailyKey && createdAt > 0 && createdAt < cutoffMs) {
      expiredByKey.set(key, { snapshotId: snapId, key });
    } else {
      retained.push(entry);
    }
  }

  // Paginate R2 `list()` using `truncated` + `cursor` to catch orphaned daily objects
  // that rolled off `manifest.json` (> MAX_MANIFEST_SNAPSHOTS) or survived a partial write.
  if (typeof r2Bucket.list === 'function') {
    let cursor: string | undefined;
    let truncated = true;
    let pages = 0;
    while (truncated && pages < MAX_R2_LIST_PAGES) {
      pages += 1;
      const listed = await r2Bucket.list({
        prefix: keys.snapshotsPrefix,
        ...(cursor ? { cursor } : {}),
      });
      const objects = Array.isArray(listed?.objects) ? listed.objects : [];
      for (const obj of objects) {
        const key = typeof obj?.key === 'string' ? obj.key : '';
        if (!key.startsWith(keys.snapshotsPrefix) || key === keys.latestKey || key === keys.manifestKey) {
          continue;
        }
        const parsed = parseSnapshotKeyTimestampMs(key);
        if (!parsed) continue;
        if (parsed.snapshotId === manifest.latestSnapshotId) continue;
        if (parsed.createdAtMs < cutoffMs && !expiredByKey.has(key)) {
          expiredByKey.set(key, { snapshotId: parsed.snapshotId, key });
        }
      }
      truncated = Boolean(listed?.truncated && listed?.cursor);
      cursor = listed?.cursor;
    }
  }

  const expired = Array.from(expiredByKey.values());
  if (expired.length === 0) {
    return { prunedCount: 0, prunedSnapshotIds: [], retainedCount: retained.length };
  }

  const prunedSnapshotIds: string[] = [];
  if (typeof r2Bucket.delete === 'function') {
    for (const item of expired) {
      await r2Bucket.delete(item.key);
      prunedSnapshotIds.push(item.snapshotId);
    }
  } else {
    // Without R2 delete support, keep manifest accurate to stored objects
    return { prunedCount: 0, prunedSnapshotIds: [], retainedCount: manifest.snapshots.length };
  }

  if (retained.length !== manifest.snapshots.length) {
    const nextManifest = {
      ...manifest,
      updatedAtMs: Math.trunc(Number(nowMs)),
      snapshots: retained,
    };
    await r2Bucket.put(keys.manifestKey, JSON.stringify(nextManifest, null, 2), {
      httpMetadata: {
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'no-store',
      },
      customMetadata: {
        shopId,
        latestSnapshotId: manifest.latestSnapshotId || '',
        updatedAtMs: String(nextManifest.updatedAtMs),
      },
    });
  }

  return {
    prunedCount: prunedSnapshotIds.length,
    prunedSnapshotIds,
    retainedCount: retained.length,
  };
}

/**
 * Runs the nightly scheduled encrypted R2 backup across all verified active shops.
 */
export async function runScheduledDailyR2Backups(
  env: OwnerWorkerEnv = {},
  {
    nowMs = Date.now(),
    retentionDays = undefined,
    force = false,
  }: {
    readonly nowMs?: number;
    readonly retentionDays?: number | string;
    readonly force?: boolean;
  } = {},
): Promise<ScheduledDailyBackupRunResult> {
  const ts = Math.trunc(Number(nowMs));
  const utcDate = formatUtcDate(ts);
  const effectiveRetentionDays = resolveBackupRetentionDays(
    retentionDays ?? env?.OWNER_R2_BACKUP_RETENTION_DAYS,
  );

  const cfg = getR2BackupConfigStatus(env);
  if (!cfg.ready) {
    return {
      status: 'skipped',
      reason: !cfg.enabled
        ? 'flag-disabled'
        : !cfg.bucketBound
          ? 'bucket-unbound'
          : 'master-key-missing',
      utcDate,
      retentionDays: effectiveRetentionDays,
      totalShops: 0,
      backedUpCount: 0,
      skippedCount: 0,
      failedCount: 0,
      prunedCount: 0,
      results: [],
    };
  }

  const shops = await discoverBoundBackupShops(env);
  const results: ScheduledShopBackupOutcome[] = [];
  let backedUpCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let prunedCount = 0;

  for (const shop of shops) {
    try {
      const existingManifest = await readShopManifestFromR2(env.HISABIQ_SYNC_R2, {
        shopId: shop.shopId,
      });
      const alreadyHasToday = !force && existingManifest.snapshots.some(
        (item) => item?.utcDate === utcDate,
      );

      if (alreadyHasToday) {
        const prune = await pruneExpiredDailySnapshotsFromR2(env.HISABIQ_SYNC_R2, {
          shopId: shop.shopId,
          nowMs: ts,
          retentionDays: effectiveRetentionDays,
        });
        prunedCount += prune.prunedCount;
        skippedCount += 1;
        results.push({
          shopId: shop.shopId,
          bindingKey: shop.bindingKey,
          status: 'already-backed-up',
          snapshotId: existingManifest.latestSnapshotId,
          prunedCount: prune.prunedCount,
        });
        continue;
      }

      const snapshotPayload = await exportShopD1Snapshot(shop.shopDb, {
        shopId: shop.shopId,
        exportedBy: 'scheduled-daily-cron',
        nowMs: ts,
      });
      const entry = await writeEncryptedShopSnapshotToR2(env.HISABIQ_SYNC_R2, {
        masterKey: env.R2_BACKUP_MASTER_KEY,
        shopId: shop.shopId,
        snapshotPayload,
        nowMs: ts,
      });
      const prune = await pruneExpiredDailySnapshotsFromR2(env.HISABIQ_SYNC_R2, {
        shopId: shop.shopId,
        nowMs: ts,
        retentionDays: effectiveRetentionDays,
      });
      prunedCount += prune.prunedCount;
      backedUpCount += 1;
      results.push({
        shopId: shop.shopId,
        bindingKey: shop.bindingKey,
        status: 'backed-up',
        snapshotId: entry.snapshotId,
        tableCount: entry.tableCount,
        totalRows: entry.totalRows,
        encryptedBytes: entry.encryptedBytes,
        prunedCount: prune.prunedCount,
      });
    } catch {
      failedCount += 1;
      results.push({
        shopId: shop.shopId,
        bindingKey: shop.bindingKey,
        status: 'failed',
      });
    }
  }

  return {
    status: failedCount > 0 && backedUpCount === 0 && skippedCount === 0 ? 'failed' : 'completed',
    utcDate,
    retentionDays: effectiveRetentionDays,
    totalShops: shops.length,
    backedUpCount,
    skippedCount,
    failedCount,
    prunedCount,
    results,
  };
}
