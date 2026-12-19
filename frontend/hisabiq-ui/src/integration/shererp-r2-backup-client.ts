/**
 * Live Same-Origin HTTP Client for Encrypted Cloud Backups (`/api/owner/backup/r2/*`).
 *
 * - Communicates exclusively over same-origin HttpOnly Owner session cookies.
 * - Zero URL query strings; all parameters travel via JSON bodies.
 * - Fails closed on 401/403 (Staff sessions are blocked server-side) and 404 (flag OFF).
 * - Never sends or receives encryption master keys.
 */

export interface CloudBackupClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

export interface CloudBackupStatus {
  readonly enabled: boolean;
  readonly bucketBound: boolean;
  readonly encryptionKeyConfigured: boolean;
  readonly ready: boolean;
  readonly format: string;
  readonly shopId: string;
  readonly latestSnapshotId: string | null;
  readonly snapshotCount: number;
  readonly updatedAtMs: number | null;
}

export interface CloudBackupSnapshotItem {
  readonly snapshotId: string;
  readonly utcDate: string;
  readonly createdAtMs: number;
  readonly tableCount: number;
  readonly totalRows: number;
  readonly plaintextBytes: number;
  readonly compressedBytes: number;
  readonly encryptedBytes: number;
  readonly plaintextSha256: string;
  readonly ciphertextSha256: string;
}

export interface FetchCloudBackupStatusResult {
  readonly source: 'live' | 'unauthorized' | 'owner-only' | 'disabled' | 'offline' | 'unavailable';
  readonly status: CloudBackupStatus | null;
  readonly message?: string;
}

export interface FetchCloudBackupSnapshotsResult {
  readonly source: 'live' | 'unauthorized' | 'owner-only' | 'disabled' | 'offline' | 'unavailable';
  readonly latestSnapshotId: string | null;
  readonly updatedAtMs: number | null;
  readonly snapshots: readonly CloudBackupSnapshotItem[];
  readonly message?: string;
}

export interface CreateCloudBackupSnapshotResult {
  readonly ok: boolean;
  readonly status: number;
  readonly code?: string;
  readonly snapshot?: CloudBackupSnapshotItem;
  readonly message?: string;
}

export interface VerifyCloudBackupSnapshotResult {
  readonly ok: boolean;
  readonly status: number;
  readonly verified: boolean;
  readonly code?: string;
  readonly snapshotId?: string;
  readonly tableCount?: number;
  readonly totalRows?: number;
  readonly plaintextBytes?: number;
  readonly encryptedBytes?: number;
  readonly plaintextSha256?: string;
  readonly ciphertextSha256?: string;
  readonly message?: string;
}

export interface DownloadCloudBackupSnapshotResult {
  readonly ok: boolean;
  readonly status: number;
  readonly filename?: string;
  readonly snapshotId?: string;
  readonly ciphertextSha256?: string;
  readonly bytes?: Uint8Array;
  readonly message?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function resolveFetch(options: CloudBackupClientOptions): typeof fetch | null {
  try {
    if (typeof options.fetchImpl === 'function') return options.fetchImpl;
    if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
    return null;
  } catch {
    return null;
  }
}

function resolveIsOnline(options: CloudBackupClientOptions): boolean {
  try {
    if (typeof options.isOnline === 'function') return Boolean(options.isOnline());
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

function parseSnapshotItem(raw: unknown): CloudBackupSnapshotItem | null {
  const r = asRecord(raw);
  if (!r || typeof r.snapshotId !== 'string' || !r.snapshotId) return null;
  return {
    snapshotId: r.snapshotId,
    utcDate: typeof r.utcDate === 'string' ? r.utcDate : '',
    createdAtMs: typeof r.createdAtMs === 'number' ? r.createdAtMs : 0,
    tableCount: typeof r.tableCount === 'number' ? r.tableCount : 0,
    totalRows: typeof r.totalRows === 'number' ? r.totalRows : 0,
    plaintextBytes: typeof r.plaintextBytes === 'number' ? r.plaintextBytes : 0,
    compressedBytes: typeof r.compressedBytes === 'number' ? r.compressedBytes : 0,
    encryptedBytes: typeof r.encryptedBytes === 'number' ? r.encryptedBytes : 0,
    plaintextSha256: typeof r.plaintextSha256 === 'string' ? r.plaintextSha256 : '',
    ciphertextSha256: typeof r.ciphertextSha256 === 'string' ? r.ciphertextSha256 : '',
  };
}

function parseFilenameFromDisposition(header: string | null, fallbackSnapshotId: string): string {
  if (header) {
    const match = /filename="([^"]+)"/i.exec(header);
    if (match?.[1] && !match[1].includes('/') && !match[1].includes('\\')) {
      return match[1];
    }
  }
  const safeId = fallbackSnapshotId.replace(/[^A-Za-z0-9._-]/g, '') || 'latest';
  return `hisabiq-backup-${safeId}.enc`;
}

export function formatBackupBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatBackupTimestamp(ms: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export async function fetchCloudBackupStatus(
  options: CloudBackupClientOptions = {},
): Promise<FetchCloudBackupStatusResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { source: 'offline', status: null };
  }
  try {
    const res = await fetchImpl('/api/owner/backup/r2/status', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 404) return { source: 'disabled', status: null };
    if (res.status === 401) return { source: 'unauthorized', status: null };
    if (res.status === 403) return { source: 'owner-only', status: null };
    if (!res.ok) return { source: 'unavailable', status: null };

    const body = asRecord(await res.json().catch(() => null));
    const data = asRecord(body?.data);
    if (!data) return { source: 'unavailable', status: null };

    return {
      source: 'live',
      status: {
        enabled: Boolean(data.enabled),
        bucketBound: Boolean(data.bucketBound),
        encryptionKeyConfigured: Boolean(data.encryptionKeyConfigured),
        ready: Boolean(data.ready),
        format: typeof data.format === 'string' ? data.format : 'aes-256-gcm',
        shopId: typeof data.shopId === 'string' ? data.shopId : '',
        latestSnapshotId: typeof data.latestSnapshotId === 'string' ? data.latestSnapshotId : null,
        snapshotCount: typeof data.snapshotCount === 'number' ? data.snapshotCount : 0,
        updatedAtMs: typeof data.updatedAtMs === 'number' ? data.updatedAtMs : null,
      },
    };
  } catch {
    return { source: 'unavailable', status: null };
  }
}

export async function fetchCloudBackupSnapshots(
  options: CloudBackupClientOptions = {},
): Promise<FetchCloudBackupSnapshotsResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { source: 'offline', latestSnapshotId: null, updatedAtMs: null, snapshots: [] };
  }
  try {
    const res = await fetchImpl('/api/owner/backup/r2/snapshots', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 404) {
      return { source: 'disabled', latestSnapshotId: null, updatedAtMs: null, snapshots: [] };
    }
    if (res.status === 401) {
      return { source: 'unauthorized', latestSnapshotId: null, updatedAtMs: null, snapshots: [] };
    }
    if (res.status === 403) {
      return { source: 'owner-only', latestSnapshotId: null, updatedAtMs: null, snapshots: [] };
    }
    if (!res.ok) {
      return { source: 'unavailable', latestSnapshotId: null, updatedAtMs: null, snapshots: [] };
    }

    const body = asRecord(await res.json().catch(() => null));
    const data = asRecord(body?.data);
    const rawList = Array.isArray(data?.snapshots) ? data.snapshots : [];
    const snapshots = rawList
      .map(parseSnapshotItem)
      .filter((item): item is CloudBackupSnapshotItem => item !== null);

    return {
      source: 'live',
      latestSnapshotId: typeof data?.latestSnapshotId === 'string' ? data.latestSnapshotId : null,
      updatedAtMs: typeof data?.updatedAtMs === 'number' ? data.updatedAtMs : null,
      snapshots,
    };
  } catch {
    return { source: 'unavailable', latestSnapshotId: null, updatedAtMs: null, snapshots: [] };
  }
}

export async function createCloudBackupSnapshot(
  options: CloudBackupClientOptions = {},
): Promise<CreateCloudBackupSnapshotResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { ok: false, status: 0, message: 'Connect to the internet to create a cloud backup.' };
  }
  try {
    const res = await fetchImpl('/api/owner/backup/r2/snapshot', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const snapshot = parseSnapshotItem(body.data) ?? undefined;
    return {
      ok: Boolean(res.ok) && body.success !== false && Boolean(snapshot),
      status: Number(res.status) || 0,
      code: typeof body.code === 'string' ? body.code : undefined,
      snapshot,
      message: typeof body.message === 'string' ? body.message : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function verifyCloudBackupSnapshot(
  snapshotId = 'latest',
  options: CloudBackupClientOptions = {},
): Promise<VerifyCloudBackupSnapshotResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return {
      ok: false,
      status: 0,
      verified: false,
      message: 'Connect to the internet to verify cloud backups.',
    };
  }
  try {
    const res = await fetchImpl('/api/owner/backup/r2/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ snapshotId }),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const data = asRecord(body.data);
    const verified = Boolean(res.ok) && body.success !== false && data?.verified === true;
    return {
      ok: verified,
      status: Number(res.status) || 0,
      verified,
      code: typeof body.code === 'string' ? body.code : undefined,
      snapshotId: typeof data?.snapshotId === 'string' ? data.snapshotId : undefined,
      tableCount: typeof data?.tableCount === 'number' ? data.tableCount : undefined,
      totalRows: typeof data?.totalRows === 'number' ? data.totalRows : undefined,
      plaintextBytes: typeof data?.plaintextBytes === 'number' ? data.plaintextBytes : undefined,
      encryptedBytes: typeof data?.encryptedBytes === 'number' ? data.encryptedBytes : undefined,
      plaintextSha256: typeof data?.plaintextSha256 === 'string' ? data.plaintextSha256 : undefined,
      ciphertextSha256: typeof data?.ciphertextSha256 === 'string' ? data.ciphertextSha256 : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      verified: false,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function downloadCloudBackupSnapshot(
  snapshotId = 'latest',
  options: CloudBackupClientOptions = {},
): Promise<DownloadCloudBackupSnapshotResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return {
      ok: false,
      status: 0,
      message: 'Connect to the internet to download cloud backups.',
    };
  }
  try {
    const res = await fetchImpl('/api/owner/backup/r2/download', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/octet-stream' },
      body: JSON.stringify({ snapshotId }),
    });
    if (!res.ok) {
      const body = asRecord(await res.json().catch(() => null)) ?? {};
      return {
        ok: false,
        status: Number(res.status) || 0,
        message: typeof body.message === 'string' ? body.message : 'Could not download backup.',
      };
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const resolvedId = res.headers.get('X-Backup-Snapshot-Id') || snapshotId;
    const filename = parseFilenameFromDisposition(
      res.headers.get('Content-Disposition'),
      resolvedId,
    );
    return {
      ok: true,
      status: res.status,
      filename,
      snapshotId: resolvedId,
      ciphertextSha256: res.headers.get('X-Backup-Ciphertext-Sha256') || undefined,
      bytes,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function triggerEncryptedBackupDownload(bytes: Uint8Array, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
