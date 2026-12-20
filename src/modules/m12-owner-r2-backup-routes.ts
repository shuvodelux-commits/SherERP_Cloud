/**
 * M12 Phase 1 (M13-W1 TypeScript): Owner-Only Cloudflare R2 Encrypted Backup HTTP routes.
 *
 * Security & Isolation Invariants:
 * - Flag-OFF by default (`OWNER_R2_BACKUP_ENABLED === 'true'` + `OWNER_WRITE_GRANTS_ENABLED === 'true'`).
 * - Strictly Owner-only (Staff sessions are blocked both in RBAC middleware via
 *   `OWNER_ONLY_PREFIXES` and defensively here via `ctx.isStaff === true`).
 * - Zero production D1 mutations (read-only snapshot export).
 * - Strict per-shop R2 key scoping (`shops/<shopId>/...`) derived ONLY from the
 *   verified server-side Owner scope—never from client-supplied shop IDs or keys.
 * - Zero URL query string parsing; all parameters pass through validated JSON bodies.
 * - Never exposes `R2_BACKUP_MASTER_KEY`, raw R2 keys outside the shop's metadata,
 *   or decrypted table contents in HTTP status/verify responses.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
  VerifiedOwnerScope,
} from '../types/worker-env.js';
import {
  exportShopD1Snapshot,
  getR2BackupConfigStatus,
  isValidSnapshotId,
  listShopSnapshotsFromR2,
  readEncryptedShopSnapshotFromR2,
  writeEncryptedShopSnapshotToR2,
} from '../backup/r2-encrypted-backup.ts';

interface ResolvedOwnerOnlyContext {
  readonly token: string;
  readonly ownerSubject?: string;
  readonly scope: VerifiedOwnerScope;
}

type OwnerOnlyResolution =
  | { readonly ctx: ResolvedOwnerOnlyContext; readonly error?: undefined }
  | { readonly error: Response; readonly ctx?: undefined };

export function registerOwnerR2BackupRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_R2_BACKUP_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const ownerOnlyDenied = (c: HonoRouteContextLike): Response =>
    c.json({
      success: false,
      code: 'OWNER_SESSION_REQUIRED',
      message: 'Owner session required for cloud backup actions.',
    }, 403);
  const unavailable = (c: HonoRouteContextLike, message: string): Response =>
    c.json({ success: false, message }, 503);

  async function resolveOwnerOnlyContext(c: HonoRouteContextLike): Promise<OwnerOnlyResolution> {
    const ctx = await currentOwnerContext!(c);
    if (!ctx) return { error: unauth(c) };
    if (ctx.isStaff === true) return { error: ownerOnlyDenied(c) };
    if (!ctx.token || !ctx.scope?.shopId || !ctx.scope?.shopDb) {
      return { error: unauth(c) };
    }
    return {
      ctx: {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        scope: ctx.scope,
      },
    };
  }

  async function readOptionalJsonBody(
    c: HonoRouteContextLike,
  ): Promise<Record<string, unknown> | null> {
    const contentType = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() ?? '';
    if (!contentType) return {};
    if (contentType !== 'application/json') return null;
    try {
      const text = await c.req.text();
      if (!text.trim()) return {};
      const parsed: unknown = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  function parseRequestedSnapshotId(body: Record<string, unknown> | null): string | null {
    if (!body || body.snapshotId === undefined || body.snapshotId === null || body.snapshotId === '') {
      return 'latest';
    }
    if (body.snapshotId === 'latest') return 'latest';
    if (typeof body.snapshotId === 'string' && isValidSnapshotId(body.snapshotId.trim())) {
      return body.snapshotId.trim();
    }
    return null;
  }

  // 1. Secret-free R2 Backup Readiness & Latest Metadata
  app.get('/api/owner/backup/r2/status', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const { ctx, error } = await resolveOwnerOnlyContext(c);
    if (error || !ctx) return error ?? unauth(c);

    const status = getR2BackupConfigStatus(c.env);
    let latestSnapshotId: string | null = null;
    let snapshotCount = 0;
    let updatedAtMs: number | null = null;

    if (status.bucketBound) {
      try {
        const listing = await listShopSnapshotsFromR2(c.env?.HISABIQ_SYNC_R2, {
          shopId: ctx.scope.shopId,
        });
        latestSnapshotId = listing.latestSnapshotId;
        snapshotCount = listing.snapshots.length;
        updatedAtMs = listing.updatedAtMs;
      } catch {
        return unavailable(c, 'Cloud backup status unavailable.');
      }
    }

    return c.json({
      success: true,
      data: {
        ...status,
        shopId: ctx.scope.shopId,
        latestSnapshotId,
        snapshotCount,
        updatedAtMs,
      },
    }, 200);
  });

  // 2. List Shop-Scoped Encrypted Snapshots
  app.get('/api/owner/backup/r2/snapshots', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const { ctx, error } = await resolveOwnerOnlyContext(c);
    if (error || !ctx) return error ?? unauth(c);

    const status = getR2BackupConfigStatus(c.env);
    if (!status.bucketBound) {
      return unavailable(c, 'Cloud backup storage (HISABIQ_SYNC_R2) is not configured.');
    }

    try {
      const data = await listShopSnapshotsFromR2(c.env?.HISABIQ_SYNC_R2, {
        shopId: ctx.scope.shopId,
      });
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Could not list cloud backups.');
    }
  });

  // 3. Export Read-Only Shop D1 Snapshot -> Gzip + AES-256-GCM Encrypt -> Store in R2
  app.post('/api/owner/backup/r2/snapshot', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const { ctx, error } = await resolveOwnerOnlyContext(c);
    if (error || !ctx) return error ?? unauth(c);

    const body = await readOptionalJsonBody(c);
    if (body === null) {
      return c.json({ success: false, message: 'Invalid backup request JSON.' }, 400);
    }
    for (const key of Object.keys(body)) {
      if (key !== 'note') {
        return c.json({ success: false, message: `Unsupported backup request field: ${key}` }, 400);
      }
    }
    if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 200)) {
      return c.json({ success: false, message: 'Invalid backup note field.' }, 400);
    }

    const status = getR2BackupConfigStatus(c.env);
    if (!status.ready) {
      return unavailable(
        c,
        !status.bucketBound
          ? 'Cloud backup storage (HISABIQ_SYNC_R2) is not configured.'
          : 'Cloud backup encryption key (R2_BACKUP_MASTER_KEY) is not configured.',
      );
    }

    try {
      const snapshotPayload = await exportShopD1Snapshot(ctx.scope.shopDb, {
        shopId: ctx.scope.shopId,
        exportedBy: ctx.ownerSubject || 'owner',
      });
      const entry = await writeEncryptedShopSnapshotToR2(c.env?.HISABIQ_SYNC_R2, {
        masterKey: c.env?.R2_BACKUP_MASTER_KEY,
        shopId: ctx.scope.shopId,
        snapshotPayload,
      });
      return c.json({
        success: true,
        data: {
          shopId: ctx.scope.shopId,
          snapshotId: entry.snapshotId,
          utcDate: entry.utcDate,
          createdAtMs: entry.createdAtMs,
          tableCount: entry.tableCount,
          totalRows: entry.totalRows,
          plaintextBytes: entry.plaintextBytes,
          compressedBytes: entry.compressedBytes,
          encryptedBytes: entry.encryptedBytes,
          plaintextSha256: entry.plaintextSha256,
          ciphertextSha256: entry.ciphertextSha256,
        },
      }, 201);
    } catch {
      return unavailable(c, 'Encrypted cloud backup failed.');
    }
  });

  // 4. Verify Encrypted Snapshot Integrity (Decrypt + AAD + SHA-256 Check, No Raw Rows Returned)
  app.post('/api/owner/backup/r2/verify', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const { ctx, error } = await resolveOwnerOnlyContext(c);
    if (error || !ctx) return error ?? unauth(c);

    const body = await readOptionalJsonBody(c);
    if (body === null) {
      return c.json({ success: false, message: 'Invalid backup verify JSON.' }, 400);
    }
    for (const key of Object.keys(body)) {
      if (key !== 'snapshotId') {
        return c.json({ success: false, message: `Unsupported backup verify field: ${key}` }, 400);
      }
    }
    const snapshotId = parseRequestedSnapshotId(body);
    if (!snapshotId) {
      return c.json({ success: false, message: 'Invalid snapshotId format.' }, 400);
    }

    const status = getR2BackupConfigStatus(c.env);
    if (!status.ready) {
      return unavailable(c, 'Cloud backup verification is not configured.');
    }

    try {
      const result = await readEncryptedShopSnapshotFromR2(c.env?.HISABIQ_SYNC_R2, {
        shopId: ctx.scope.shopId,
        snapshotId,
        masterKey: c.env?.R2_BACKUP_MASTER_KEY,
        decrypt: true,
      });
      if (!result) {
        return c.json({ success: false, message: 'Backup snapshot not found.' }, 404);
      }
      return c.json({
        success: true,
        data: {
          verified: true,
          shopId: result.shopId,
          snapshotId: result.snapshotId,
          createdAtMs: result.payload.createdAtMs,
          tableCount: result.payload.tableCount,
          totalRows: result.payload.totalRows,
          plaintextBytes: result.plaintextBytes,
          encryptedBytes: result.encryptedBytes,
          plaintextSha256: result.plaintextSha256,
          ciphertextSha256: result.ciphertextSha256,
          tableChecksums: result.payload.tableChecksums,
        },
      }, 200);
    } catch {
      return c.json({
        success: false,
        code: 'BACKUP_VERIFICATION_FAILED',
        message: 'Encrypted backup failed integrity or key verification.',
      }, 422);
    }
  });

  // 5. Download Encrypted HBR2 Binary Artifact (Never Returns Unencrypted D1 Dump)
  app.post('/api/owner/backup/r2/download', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const { ctx, error } = await resolveOwnerOnlyContext(c);
    if (error || !ctx) return error ?? unauth(c);

    const body = await readOptionalJsonBody(c);
    if (body === null) {
      return c.json({ success: false, message: 'Invalid backup download JSON.' }, 400);
    }
    for (const key of Object.keys(body)) {
      if (key !== 'snapshotId') {
        return c.json({ success: false, message: `Unsupported backup download field: ${key}` }, 400);
      }
    }
    const snapshotId = parseRequestedSnapshotId(body);
    if (!snapshotId) {
      return c.json({ success: false, message: 'Invalid snapshotId format.' }, 400);
    }

    const status = getR2BackupConfigStatus(c.env);
    if (!status.bucketBound) {
      return unavailable(c, 'Cloud backup storage (HISABIQ_SYNC_R2) is not configured.');
    }

    try {
      const result = await readEncryptedShopSnapshotFromR2(c.env?.HISABIQ_SYNC_R2, {
        shopId: ctx.scope.shopId,
        snapshotId,
        decrypt: false,
      });
      if (!result) {
        return c.json({ success: false, message: 'Backup snapshot not found.' }, 404);
      }
      const filename = `hisabiq-${result.shopId}-${result.snapshotId}.hbr2.enc`;
      c.header('Cache-Control', 'no-store');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Disposition', `attachment; filename="${filename}"`);
      c.header('X-Backup-Snapshot-Id', result.snapshotId);
      c.header('X-Backup-Ciphertext-Sha256', result.ciphertextSha256);
      return c.body(result.bytes, 200, {
        'Content-Type': 'application/octet-stream',
      });
    } catch {
      return unavailable(c, 'Could not download encrypted backup.');
    }
  });
}
