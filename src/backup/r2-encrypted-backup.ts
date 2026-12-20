/**
 * M12 Phase 1 (M13-W1 TypeScript): Isolated Cloudflare R2 Encrypted Shop Snapshot Backup Engine.
 *
 * Security & Accounting Invariants:
 * - Zero production D1 writes: exports read-only Shop D1 snapshots.
 * - Per-shop cryptographic isolation: derives a unique 256-bit AES-GCM key per
 *   `shopId` via HKDF-SHA256 from `R2_BACKUP_MASTER_KEY` (>= 32 chars).
 * - Authenticated Associated Data (AAD) binds `shopId`, `snapshotId`, and
 *   `plaintextSha256` to the ciphertext so R2 objects cannot be swapped across shops.
 * - Binary envelope (`HBR2` magic + version + gzip codec + 12-byte IV + 32-byte
 *   plaintext SHA-256 + AES-256-GCM ciphertext & tag).
 * - Strict R2 key prefix scoping (`shops/<shopId>/...`) with path-traversal guards.
 * - Excludes ephemeral/sensitive auth credential & session tables from snapshots.
 */
import type {
  D1DatabaseLike,
  OwnerWorkerEnv,
  R2BucketLike,
  R2PutOptionsLike,
} from '../types/worker-env.js';

const MAGIC = new Uint8Array([0x48, 0x42, 0x52, 0x32]); // "HBR2"
const FORMAT_VERSION = 0x01;
const CODEC_GZIP = 0x01;
const IV_BYTES = 12;
const SHA256_BYTES = 32;
const HEADER_BYTES = MAGIC.length + 1 + 1 + IV_BYTES + SHA256_BYTES; // 50 bytes
const MIN_MASTER_KEY_LENGTH = 32;
const MAX_MANIFEST_SNAPSHOTS = 90;
const MAX_EXPORT_ROWS_PER_TABLE = 100_000;
const DEFAULT_MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MiB

export const R2_BACKUP_FORMAT_VERSION = 1 as const;
export const R2_BACKUP_ENVELOPE_MAGIC = 'HBR2' as const;

const SHOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
const SNAPSHOT_ID_RE = /^snap-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/;
const SQL_TABLE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Ephemeral auth, session, and secret-bearing tables excluded from shop backups
 * so restoring or downloading a backup never leaks active tokens, password hashes,
 * or login state.
 */
export const EXCLUDED_BACKUP_TABLES: ReadonlySet<string> = Object.freeze(new Set([
  'shop_owner_write_grant',
  'shop_support_product_permits',
  'owner_staff_users',
  'owner_staff_sessions',
  'owner_staff_invitations',
  'owner_staff_activation_tickets',
  'owner_staff_login_attempts',
  'owner_trusted_devices',
  'owner_quick_pin_attempts',
  'auth_users',
  'auth_legacy_credentials',
  'auth_sessions',
  'auth_login_throttle',
  'auth_google_links',
  'auth_google_challenges',
  'auth_google_sessions',
  'd1_migrations',
]));

export interface ShopR2Keys {
  readonly shopPrefix: string;
  readonly snapshotsPrefix: string;
  readonly latestKey: string;
  readonly manifestKey: string;
  dailyKey: string | null;
}

export interface SnapshotTableChecksum {
  readonly rowCount: number;
  readonly sha256: string;
}

export interface SnapshotTableData {
  readonly ddl: string;
  readonly rowCount: number;
  readonly sha256: string;
  readonly rows: readonly Record<string, unknown>[];
}

export interface ShopD1SnapshotPayload {
  readonly format: 'hisabiq-d1-snapshot-v1';
  readonly formatVersion: typeof R2_BACKUP_FORMAT_VERSION;
  readonly shopId: string;
  readonly snapshotId: string;
  readonly createdAtMs: number;
  readonly utcDate: string;
  readonly exportedBy: string;
  readonly tableCount: number;
  readonly totalRows: number;
  readonly tableChecksums: Record<string, SnapshotTableChecksum>;
  readonly tables: Record<string, SnapshotTableData>;
}

export interface EncryptedEnvelopeResult {
  readonly bytes: Uint8Array;
  readonly plaintextBytes: number;
  readonly compressedBytes: number;
  readonly encryptedBytes: number;
  readonly plaintextSha256: string;
  readonly ciphertextSha256: string;
}

export interface DecryptedEnvelopeResult {
  readonly payload: ShopD1SnapshotPayload;
  readonly plaintextSha256: string;
  readonly plaintextBytes: number;
  readonly encryptedBytes: number;
}

export interface R2ManifestSnapshotEntry {
  readonly snapshotId: string;
  readonly key: string;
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

export interface ShopR2Manifest {
  readonly format: 'hisabiq-r2-manifest-v1';
  readonly shopId: string;
  readonly latestSnapshotId: string | null;
  readonly latestKey: string | null;
  readonly latestSha256: string | null;
  readonly updatedAtMs: number | null;
  readonly snapshots: readonly R2ManifestSnapshotEntry[];
}

export interface R2BackupConfigStatus {
  readonly enabled: boolean;
  readonly bucketBound: boolean;
  readonly encryptionKeyConfigured: boolean;
  readonly ready: boolean;
  readonly format: 'hbr2-aes-256-gcm-gzip';
}

export interface ReadEncryptedSnapshotRawResult {
  readonly shopId: string;
  readonly snapshotId: string;
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly encryptedBytes: number;
  readonly ciphertextSha256: string;
  readonly metadata: Record<string, string>;
}

export interface ReadEncryptedSnapshotDecryptedResult {
  readonly shopId: string;
  readonly snapshotId: string;
  readonly key: string;
  readonly encryptedBytes: number;
  readonly ciphertextSha256: string;
  readonly plaintextSha256: string;
  readonly plaintextBytes: number;
  readonly payload: ShopD1SnapshotPayload;
  readonly metadata: Record<string, string>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function bytesEqualConstantTime(a: unknown, b: unknown): boolean {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Bytes(data: Uint8Array | ArrayBuffer): Promise<Uint8Array> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return new Uint8Array(digest);
}

export async function sha256Hex(data: string | Uint8Array | ArrayBuffer): Promise<string> {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return toHex(await sha256Bytes(bytes));
}

export function isValidBackupShopId(shopId: unknown): shopId is string {
  return typeof shopId === 'string' && SHOP_ID_RE.test(shopId) && !shopId.includes('..');
}

export function isValidSnapshotId(snapshotId: unknown): snapshotId is string {
  return typeof snapshotId === 'string' && SNAPSHOT_ID_RE.test(snapshotId);
}

export function isMasterKeyStrong(masterKey: unknown): masterKey is string {
  return typeof masterKey === 'string' && masterKey.trim().length >= MIN_MASTER_KEY_LENGTH;
}

export function formatUtcDate(nowMs: number = Date.now()): string {
  const d = new Date(Number(nowMs));
  if (!Number.isFinite(d.getTime())) throw new Error('Invalid backup timestamp');
  return d.toISOString().slice(0, 10);
}

export function buildSnapshotId(
  nowMs: number = Date.now(),
  randomBytes: Uint8Array | null = null,
): string {
  const d = new Date(Number(nowMs));
  if (!Number.isFinite(d.getTime())) throw new Error('Invalid backup timestamp');
  const stamp = d.toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z'); // YYYYMMDDTHHMMSSZ
  const rand = randomBytes instanceof Uint8Array && randomBytes.length >= 4
    ? randomBytes.subarray(0, 4)
    : globalThis.crypto.getRandomValues(new Uint8Array(4));
  return `snap-${stamp}-${toHex(rand)}`;
}

export function buildShopR2Keys(
  shopId: string,
  {
    snapshotId = null,
    utcDate = null,
  }: { readonly snapshotId?: string | null; readonly utcDate?: string | null } = {},
): ShopR2Keys {
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for R2 backup key scoping');
  }
  const shopPrefix = `shops/${shopId}`;
  const keys: ShopR2Keys = {
    shopPrefix,
    snapshotsPrefix: `${shopPrefix}/snapshots/daily/`,
    latestKey: `${shopPrefix}/snapshots/latest.json.gz.enc`,
    manifestKey: `${shopPrefix}/manifest.json`,
    dailyKey: null,
  };
  if (snapshotId !== null) {
    if (!isValidSnapshotId(snapshotId)) {
      throw new Error('Invalid snapshotId for R2 backup key scoping');
    }
    const embeddedDate = `${snapshotId.slice(5, 9)}-${snapshotId.slice(9, 11)}-${snapshotId.slice(11, 13)}`;
    const datePart = utcDate ?? embeddedDate;
    if (!UTC_DATE_RE.test(datePart)) {
      throw new Error('Invalid UTC date for R2 backup key scoping');
    }
    if (datePart !== embeddedDate) {
      throw new Error('UTC date mismatch between utcDate and snapshotId');
    }
    keys.dailyKey = `${shopPrefix}/snapshots/daily/${datePart}/${snapshotId}.json.gz.enc`;
  }
  return keys;
}

async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function gzipDecompress(
  bytes: Uint8Array,
  maxDecompressedBytes: number = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Promise<Uint8Array> {
  const limit = Number.isSafeInteger(maxDecompressedBytes) && maxDecompressedBytes > 0
    ? maxDecompressedBytes
    : DEFAULT_MAX_DECOMPRESSED_BYTES;
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => {});
          throw new Error('Backup payload exceeds decompressed size limit');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function deriveShopAesGcmKey(masterKey: unknown, shopId: unknown): Promise<CryptoKey> {
  if (!isMasterKeyStrong(masterKey)) {
    throw new Error('R2 backup master key must be at least 32 characters');
  }
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for backup key derivation');
  }
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(masterKey.trim()) as BufferSource,
    { name: 'HKDF' },
    false,
    ['deriveKey'],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(`hisabiq:r2-backup:v1:salt:${shopId}`) as BufferSource,
      info: encoder.encode(`hisabiq:r2-backup:v1:aes-256-gcm:${shopId}`) as BufferSource,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function buildAad(shopId: string, snapshotId: string, plaintextSha256Hex: string): Uint8Array {
  return encoder.encode(`hisabiq-r2-v1|${shopId}|${snapshotId}|${plaintextSha256Hex}`);
}

function canonicalizeRowValue(val: unknown): unknown {
  if (val === null || val === undefined) return null;
  if (val instanceof Uint8Array) {
    return { __hbr2_bytes_hex__: toHex(val) };
  }
  if (val instanceof ArrayBuffer) {
    return { __hbr2_bytes_hex__: toHex(new Uint8Array(val)) };
  }
  if (typeof val === 'bigint') {
    return val.toString();
  }
  return val;
}

function canonicalizeRows(rows: readonly Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const sortedKeys = Object.keys(row).sort();
    const out: Record<string, unknown> = {};
    for (const k of sortedKeys) {
      out[k] = canonicalizeRowValue(row[k]);
    }
    return out;
  });
}

/**
 * Exports all non-internal, non-ephemeral tables from a Shop D1 database using
 * read-only SELECT statements. Never mutates D1.
 */
export async function exportShopD1Snapshot(
  shopDb: D1DatabaseLike,
  {
    shopId,
    exportedBy = 'owner',
    nowMs = Date.now(),
    snapshotId = null,
  }: {
    readonly shopId?: string;
    readonly exportedBy?: string;
    readonly nowMs?: number;
    readonly snapshotId?: string | null;
  } = {},
): Promise<ShopD1SnapshotPayload> {
  if (!shopDb || typeof shopDb.prepare !== 'function') {
    throw new Error('Valid Shop D1 binding is required for snapshot export');
  }
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for snapshot export');
  }

  const ts = Math.trunc(Number(nowMs));
  if (!Number.isSafeInteger(ts) || ts <= 0) {
    throw new Error('Invalid snapshot timestamp');
  }
  const resolvedSnapshotId = snapshotId ?? buildSnapshotId(ts);
  if (!isValidSnapshotId(resolvedSnapshotId)) {
    throw new Error('Invalid snapshotId');
  }

  const tableListResult = await shopDb.prepare(
    `SELECT name, sql FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
     ORDER BY name ASC`,
  ).all();

  const rawTables = Array.isArray(tableListResult?.results) ? tableListResult.results : [];
  const tables: Record<string, SnapshotTableData> = {};
  const tableChecksums: Record<string, SnapshotTableChecksum> = {};
  let totalRows = 0;

  for (const entry of rawTables) {
    const name = String(entry?.name ?? '');
    if (!SQL_TABLE_IDENT_RE.test(name) || EXCLUDED_BACKUP_TABLES.has(name)) {
      continue;
    }
    const queryResult = await shopDb.prepare(`SELECT * FROM "${name}" LIMIT ?`)
      .bind(MAX_EXPORT_ROWS_PER_TABLE + 1)
      .all();
    const rows = Array.isArray(queryResult?.results) ? queryResult.results : [];
    if (rows.length > MAX_EXPORT_ROWS_PER_TABLE) {
      throw new Error(`Table ${name} exceeds Phase 1 single-snapshot row limit`);
    }
    const canonical = canonicalizeRows(rows);
    const tableJson = JSON.stringify(canonical);
    const checksum = await sha256Hex(tableJson);
    tables[name] = {
      ddl: typeof entry?.sql === 'string' ? entry.sql : '',
      rowCount: canonical.length,
      sha256: checksum,
      rows: canonical,
    };
    tableChecksums[name] = { rowCount: canonical.length, sha256: checksum };
    totalRows += canonical.length;
  }

  const tableNames = Object.keys(tables).sort();
  return {
    format: 'hisabiq-d1-snapshot-v1',
    formatVersion: R2_BACKUP_FORMAT_VERSION,
    shopId,
    snapshotId: resolvedSnapshotId,
    createdAtMs: ts,
    utcDate: formatUtcDate(ts),
    exportedBy: String(exportedBy || 'owner').slice(0, 120),
    tableCount: tableNames.length,
    totalRows,
    tableChecksums,
    tables,
  };
}

/**
 * Compresses (gzip) and encrypts (AES-256-GCM with per-shop HKDF key + AAD)
 * a shop snapshot payload into an `HBR2` binary envelope.
 */
export async function encryptSnapshotEnvelope(
  snapshotPayload: Partial<ShopD1SnapshotPayload> & Record<string, unknown>,
  {
    masterKey,
    shopId,
    snapshotId,
  }: {
    readonly masterKey?: string;
    readonly shopId?: string;
    readonly snapshotId?: string;
  } = {},
): Promise<EncryptedEnvelopeResult> {
  if (!snapshotPayload || typeof snapshotPayload !== 'object' || Array.isArray(snapshotPayload)) {
    throw new Error('Snapshot payload object is required');
  }
  const targetShopId = shopId ?? snapshotPayload.shopId;
  const targetSnapshotId = snapshotId ?? snapshotPayload.snapshotId;
  if (!isValidBackupShopId(targetShopId)) {
    throw new Error('Invalid shopId for envelope encryption');
  }
  if (!isValidSnapshotId(targetSnapshotId)) {
    throw new Error('Invalid snapshotId for envelope encryption');
  }

  const plaintextBytes = encoder.encode(JSON.stringify(snapshotPayload));
  const plaintextDigest = await sha256Bytes(plaintextBytes);
  const plaintextSha256 = toHex(plaintextDigest);
  const compressedBytes = await gzipCompress(plaintextBytes);

  const key = await deriveShopAesGcmKey(masterKey, targetShopId);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const aad = buildAad(targetShopId, targetSnapshotId, plaintextSha256);

  const ciphertextBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
    key,
    compressedBytes as BufferSource,
  );
  const ciphertextBytes = new Uint8Array(ciphertextBuf);

  const envelope = new Uint8Array(HEADER_BYTES + ciphertextBytes.length);
  envelope.set(MAGIC, 0);
  envelope[4] = FORMAT_VERSION;
  envelope[5] = CODEC_GZIP;
  envelope.set(iv, 6);
  envelope.set(plaintextDigest, 6 + IV_BYTES);
  envelope.set(ciphertextBytes, HEADER_BYTES);

  const ciphertextSha256 = await sha256Hex(envelope);
  return {
    bytes: envelope,
    plaintextBytes: plaintextBytes.length,
    compressedBytes: compressedBytes.length,
    encryptedBytes: envelope.length,
    plaintextSha256,
    ciphertextSha256,
  };
}

/**
 * Decrypts, gunzips, and integrity-verifies an `HBR2` binary snapshot envelope.
 * Fails closed on wrong master key, wrong shopId, wrong snapshotId, header corruption,
 * AES-GCM tag mismatch, or SHA-256 mismatch.
 */
export async function decryptSnapshotEnvelope(
  envelopeInput: Uint8Array | ArrayBuffer | unknown,
  {
    masterKey,
    shopId,
    snapshotId,
    maxDecompressedBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
  }: {
    readonly masterKey?: string;
    readonly shopId?: string;
    readonly snapshotId?: string;
    readonly maxDecompressedBytes?: number;
  } = {},
): Promise<DecryptedEnvelopeResult> {
  const envelope = envelopeInput instanceof Uint8Array
    ? envelopeInput
    : envelopeInput instanceof ArrayBuffer
      ? new Uint8Array(envelopeInput)
      : null;

  if (!envelope || envelope.length <= HEADER_BYTES + 16) {
    throw new Error('Invalid or truncated encrypted backup envelope');
  }
  if (!bytesEqualConstantTime(envelope.subarray(0, 4), MAGIC)) {
    throw new Error('Unrecognized backup envelope magic header');
  }
  if (envelope[4] !== FORMAT_VERSION) {
    throw new Error(`Unsupported backup envelope version: ${envelope[4]}`);
  }
  if (envelope[5] !== CODEC_GZIP) {
    throw new Error(`Unsupported backup compression codec: ${envelope[5]}`);
  }
  if (!isValidBackupShopId(shopId) || !isValidSnapshotId(snapshotId)) {
    throw new Error('Valid shopId and snapshotId are required for decryption');
  }

  const iv = envelope.subarray(6, 6 + IV_BYTES);
  const expectedPlaintextDigest = envelope.subarray(6 + IV_BYTES, HEADER_BYTES);
  const expectedPlaintextSha256 = toHex(expectedPlaintextDigest);
  const ciphertext = envelope.subarray(HEADER_BYTES);

  const key = await deriveShopAesGcmKey(masterKey, shopId);
  const aad = buildAad(shopId, snapshotId, expectedPlaintextSha256);

  let compressedBuf: ArrayBuffer;
  try {
    compressedBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource, tagLength: 128 },
      key,
      ciphertext as BufferSource,
    );
  } catch {
    throw new Error('Encrypted backup authentication failed (wrong key, shop scope, or tampered data)');
  }

  const plaintextBytes = await gzipDecompress(new Uint8Array(compressedBuf), maxDecompressedBytes);
  const actualDigest = await sha256Bytes(plaintextBytes);
  if (!bytesEqualConstantTime(actualDigest, expectedPlaintextDigest)) {
    throw new Error('Decrypted backup SHA-256 checksum mismatch');
  }

  const payload = JSON.parse(decoder.decode(plaintextBytes)) as ShopD1SnapshotPayload;
  if (!payload || typeof payload !== 'object' || payload.shopId !== shopId) {
    throw new Error('Backup payload shopId mismatch');
  }
  if (payload.snapshotId !== snapshotId) {
    throw new Error('Backup payload snapshotId mismatch');
  }

  return {
    payload,
    plaintextSha256: expectedPlaintextSha256,
    plaintextBytes: plaintextBytes.length,
    encryptedBytes: envelope.length,
  };
}

/**
 * Independently verifies every table's canonical row count and SHA-256 checksum
 * inside a decrypted snapshot payload. Fails closed on any drift.
 */
export async function verifySnapshotPayloadChecksums(
  payload: Partial<ShopD1SnapshotPayload> | null | undefined,
): Promise<{ readonly tableCount: number; readonly totalRows: number }> {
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
  for (const name of tableNames) {
    if (!SQL_TABLE_IDENT_RE.test(name)) {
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
  }

  if (Number(payload.totalRows) !== verifiedRows) {
    throw new Error(`Total row count mismatch: header=${payload.totalRows}, actual=${verifiedRows}`);
  }
  return { tableCount: tableNames.length, totalRows: verifiedRows };
}

function assertR2Bucket(r2Bucket: unknown): asserts r2Bucket is R2BucketLike {
  const b = r2Bucket as Partial<R2BucketLike> | null | undefined;
  if (
    !b ||
    typeof b.put !== 'function' ||
    typeof b.get !== 'function' ||
    typeof b.list !== 'function'
  ) {
    throw new Error('Valid Cloudflare R2 bucket binding (HISABIQ_SYNC_R2) is required');
  }
}

export async function readShopManifestFromR2(
  r2Bucket: R2BucketLike | undefined,
  { shopId }: { readonly shopId?: string } = {},
): Promise<ShopR2Manifest> {
  assertR2Bucket(r2Bucket);
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for R2 backup key scoping');
  }
  const { manifestKey } = buildShopR2Keys(shopId);
  const obj = await r2Bucket.get(manifestKey);
  if (!obj) {
    return {
      format: 'hisabiq-r2-manifest-v1',
      shopId,
      latestSnapshotId: null,
      latestKey: null,
      latestSha256: null,
      updatedAtMs: null,
      snapshots: [],
    };
  }
  const raw = await obj.text();
  const parsed = JSON.parse(raw) as Partial<ShopR2Manifest> | null;
  if (!parsed || typeof parsed !== 'object' || parsed.shopId !== shopId) {
    throw new Error('Corrupt or cross-shop R2 backup manifest');
  }
  return {
    format: 'hisabiq-r2-manifest-v1',
    shopId,
    latestSnapshotId: typeof parsed.latestSnapshotId === 'string' ? parsed.latestSnapshotId : null,
    latestKey: typeof parsed.latestKey === 'string' ? parsed.latestKey : null,
    latestSha256: typeof parsed.latestSha256 === 'string' ? parsed.latestSha256 : null,
    updatedAtMs: Number.isSafeInteger(parsed.updatedAtMs) ? (parsed.updatedAtMs as number) : null,
    snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
  };
}

/**
 * Encrypts a Shop D1 snapshot and persists:
 *   1. `shops/<shopId>/snapshots/daily/YYYY-MM-DD/<snapshotId>.json.gz.enc`
 *   2. `shops/<shopId>/snapshots/latest.json.gz.enc`
 *   3. `shops/<shopId>/manifest.json` (secret-free metadata index)
 */
export async function writeEncryptedShopSnapshotToR2(
  r2Bucket: R2BucketLike | undefined,
  {
    masterKey,
    shopId,
    snapshotPayload,
    nowMs = Date.now(),
  }: {
    readonly masterKey?: string;
    readonly shopId?: string;
    readonly snapshotPayload?: ShopD1SnapshotPayload;
    readonly nowMs?: number;
  } = {},
): Promise<R2ManifestSnapshotEntry> {
  assertR2Bucket(r2Bucket);
  if (!snapshotPayload || typeof snapshotPayload !== 'object') {
    throw new Error('Snapshot payload is required');
  }
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for R2 backup key scoping');
  }
  const snapshotId = snapshotPayload.snapshotId;
  const utcDate = snapshotPayload.utcDate || formatUtcDate(nowMs);
  const keys = buildShopR2Keys(shopId, { snapshotId, utcDate });
  const dailyKey = keys.dailyKey;
  if (!dailyKey) {
    throw new Error('Invalid snapshotId for R2 backup key scoping');
  }

  const encrypted = await encryptSnapshotEnvelope(
    snapshotPayload as unknown as Partial<ShopD1SnapshotPayload> & Record<string, unknown>,
    {
      masterKey,
      shopId,
      snapshotId,
    },
  );

  const customMetadata: Record<string, string> = {
    shopId,
    snapshotId,
    format: 'hbr2-v1',
    utcDate,
    plaintextSha256: encrypted.plaintextSha256,
    ciphertextSha256: encrypted.ciphertextSha256,
    tableCount: String(snapshotPayload.tableCount ?? 0),
    totalRows: String(snapshotPayload.totalRows ?? 0),
    createdAtMs: String(snapshotPayload.createdAtMs ?? Math.trunc(nowMs)),
  };
  const putOpts: R2PutOptionsLike = {
    httpMetadata: {
      contentType: 'application/octet-stream',
      cacheControl: 'no-store',
    },
    customMetadata,
  };

  await r2Bucket.put(dailyKey, encrypted.bytes, putOpts);
  await r2Bucket.put(keys.latestKey, encrypted.bytes, putOpts);

  const existingManifest = await readShopManifestFromR2(r2Bucket, { shopId });
  const entry: R2ManifestSnapshotEntry = {
    snapshotId,
    key: dailyKey,
    utcDate,
    createdAtMs: snapshotPayload.createdAtMs ?? Math.trunc(nowMs),
    tableCount: snapshotPayload.tableCount ?? 0,
    totalRows: snapshotPayload.totalRows ?? 0,
    plaintextBytes: encrypted.plaintextBytes,
    compressedBytes: encrypted.compressedBytes,
    encryptedBytes: encrypted.encryptedBytes,
    plaintextSha256: encrypted.plaintextSha256,
    ciphertextSha256: encrypted.ciphertextSha256,
  };

  const merged = [
    entry,
    ...existingManifest.snapshots.filter((item) => item?.snapshotId !== snapshotId),
  ].slice(0, MAX_MANIFEST_SNAPSHOTS);

  const nextManifest: ShopR2Manifest = {
    format: 'hisabiq-r2-manifest-v1',
    shopId,
    latestSnapshotId: snapshotId,
    latestKey: dailyKey,
    latestSha256: encrypted.plaintextSha256,
    updatedAtMs: Math.trunc(Number(nowMs)),
    snapshots: merged,
  };

  await r2Bucket.put(keys.manifestKey, JSON.stringify(nextManifest, null, 2), {
    httpMetadata: {
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
    },
    customMetadata: {
      shopId,
      latestSnapshotId: snapshotId,
      updatedAtMs: String(nextManifest.updatedAtMs),
    },
  });

  return entry;
}

/**
 * Lists snapshots scoped strictly to `shops/<shopId>/`.
 */
export async function listShopSnapshotsFromR2(
  r2Bucket: R2BucketLike | undefined,
  { shopId }: { readonly shopId?: string } = {},
): Promise<{
  readonly shopId: string;
  readonly latestSnapshotId: string | null;
  readonly updatedAtMs: number | null;
  readonly snapshots: readonly R2ManifestSnapshotEntry[];
}> {
  assertR2Bucket(r2Bucket);
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId for R2 backup key scoping');
  }
  const manifest = await readShopManifestFromR2(r2Bucket, { shopId });
  return {
    shopId,
    latestSnapshotId: manifest.latestSnapshotId,
    updatedAtMs: manifest.updatedAtMs,
    snapshots: manifest.snapshots,
  };
}

/**
 * Fetches an encrypted snapshot scoped strictly to `shops/<shopId>/`.
 * Supports `'latest'` or an explicit validated `snapshotId`.
 */
export async function readEncryptedShopSnapshotFromR2(
  r2Bucket: R2BucketLike | undefined,
  opts: {
    readonly shopId?: string;
    readonly snapshotId?: string;
    readonly masterKey?: string;
    readonly decrypt: true;
  },
): Promise<ReadEncryptedSnapshotDecryptedResult | null>;
export async function readEncryptedShopSnapshotFromR2(
  r2Bucket: R2BucketLike | undefined,
  opts?: {
    readonly shopId?: string;
    readonly snapshotId?: string;
    readonly masterKey?: string;
    readonly decrypt?: false;
  },
): Promise<ReadEncryptedSnapshotRawResult | null>;
export async function readEncryptedShopSnapshotFromR2(
  r2Bucket: R2BucketLike | undefined,
  {
    shopId,
    snapshotId = 'latest',
    masterKey = '',
    decrypt = false,
  }: {
    readonly shopId?: string;
    readonly snapshotId?: string;
    readonly masterKey?: string;
    readonly decrypt?: boolean;
  } = {},
): Promise<ReadEncryptedSnapshotRawResult | ReadEncryptedSnapshotDecryptedResult | null> {
  assertR2Bucket(r2Bucket);
  if (!isValidBackupShopId(shopId)) {
    throw new Error('Invalid shopId');
  }

  let targetKey: string | null;
  let resolvedSnapshotId: string;

  if (snapshotId === 'latest') {
    const manifest = await readShopManifestFromR2(r2Bucket, { shopId });
    if (!manifest.latestSnapshotId || !manifest.latestKey) {
      return null;
    }
    resolvedSnapshotId = manifest.latestSnapshotId;
    const keys = buildShopR2Keys(shopId, { snapshotId: resolvedSnapshotId });
    targetKey = keys.dailyKey;
  } else {
    if (!isValidSnapshotId(snapshotId)) {
      throw new Error('Invalid snapshotId');
    }
    resolvedSnapshotId = snapshotId;
    const keys = buildShopR2Keys(shopId, { snapshotId: resolvedSnapshotId });
    targetKey = keys.dailyKey;
  }

  // Defense-in-depth prefix guard
  const expectedPrefix = `shops/${shopId}/snapshots/`;
  if (!targetKey || !targetKey.startsWith(expectedPrefix)) {
    throw new Error('Cross-shop R2 key access blocked');
  }

  const obj = await r2Bucket.get(targetKey);
  if (!obj) return null;

  const bytes = new Uint8Array(await obj.arrayBuffer());
  const ciphertextSha256 = await sha256Hex(bytes);

  if (!decrypt) {
    return {
      shopId,
      snapshotId: resolvedSnapshotId,
      key: targetKey,
      bytes,
      encryptedBytes: bytes.length,
      ciphertextSha256,
      metadata: obj.customMetadata || {},
    };
  }

  const decrypted = await decryptSnapshotEnvelope(bytes, {
    masterKey,
    shopId,
    snapshotId: resolvedSnapshotId,
  });
  await verifySnapshotPayloadChecksums(decrypted.payload);

  return {
    shopId,
    snapshotId: resolvedSnapshotId,
    key: targetKey,
    encryptedBytes: bytes.length,
    ciphertextSha256,
    plaintextSha256: decrypted.plaintextSha256,
    plaintextBytes: decrypted.plaintextBytes,
    payload: decrypted.payload,
    metadata: obj.customMetadata || {},
  };
}

/**
 * Secret-free readiness summary for Settings UI & Worker status route.
 */
export function getR2BackupConfigStatus(env: OwnerWorkerEnv = {}): R2BackupConfigStatus {
  const flagEnabled = env?.OWNER_R2_BACKUP_ENABLED === 'true' &&
    env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const bucketBound = Boolean(
    env?.HISABIQ_SYNC_R2 &&
    typeof env.HISABIQ_SYNC_R2.put === 'function' &&
    typeof env.HISABIQ_SYNC_R2.get === 'function' &&
    typeof env.HISABIQ_SYNC_R2.list === 'function',
  );
  const encryptionKeyConfigured = isMasterKeyStrong(env?.R2_BACKUP_MASTER_KEY);
  return {
    enabled: flagEnabled,
    bucketBound,
    encryptionKeyConfigured,
    ready: flagEnabled && bucketBound && encryptionKeyConfigured,
    format: 'hbr2-aes-256-gcm-gzip',
  };
}
