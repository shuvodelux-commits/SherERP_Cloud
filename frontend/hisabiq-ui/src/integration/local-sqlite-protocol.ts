/**
 * M12 Phase 2 / Phase 3 / Phase 4 (P2-T1 / P3-T2 / P4-T3): Local SQLite WASM / OPFS-SAHPool Protocol & Capability Guards.
 *
 * - Pure Web/ES2022 module (zero Node imports, safe for Vite & Node 22 strip-types).
 * - Targets `opfs-sahpool` VFS inside a Dedicated Web Worker so Google Sign-In's
 *   `Cross-Origin-Opener-Policy: same-origin-allow-popups` stays intact (no COEP /
 *   `SharedArrayBuffer` required).
 * - Enforces strict per-shop OPFS filenames and allowlisted Worker RPC methods.
 * - Schema v2 adds `m12_outbox`, `m12_sync_cursors`, and `m12_local_id_map` while
 *   remaining backward-compatible with v1 RPC envelopes.
 */

export const LOCAL_SQLITE_SCHEMA_VERSION = 2 as const;
export const SUPPORTED_LOCAL_SQLITE_RPC_VERSIONS = Object.freeze([1, 2] as const);

export type SupportedLocalSqliteRpcVersion = (typeof SUPPORTED_LOCAL_SQLITE_RPC_VERSIONS)[number];

export const LOCAL_SQLITE_RPC_METHODS = Object.freeze([
  'init',
  'mirrorRawBundle',
  'queryDashboardSummary',
  'queryProducts',
  'queryParties',
  'queryReportsSummary',
  'compareShadowReadParity',
  'wipeShopData',
  'close',
  'enqueueOutboxWrite',
  'listPendingOutbox',
  'markOutboxResult',
  'getSyncCursors',
  'applyDeltaBatch',
  'listLocalIdMappings',
  'pruneLocalIdMappings',
] as const);

export type LocalSqliteRpcMethod = (typeof LOCAL_SQLITE_RPC_METHODS)[number];

const RPC_METHOD_SET: ReadonlySet<string> = new Set(LOCAL_SQLITE_RPC_METHODS);
const SHOP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;

export function isSupportedLocalSqliteRpcVersion(
  value: unknown,
): value is SupportedLocalSqliteRpcVersion {
  return value === 1 || value === 2;
}

export interface OpfsCapabilityProbe {
  readonly hasWorker: boolean;
  readonly hasStorageGetDirectory: boolean;
  readonly hasWebAssembly: boolean;
  readonly crossOriginIsolated: boolean;
  readonly isSecureContext: boolean;
}

export interface OpfsSahPoolSupportResult {
  readonly supported: boolean;
  readonly vfs: 'opfs-sahpool' | 'fallback-indexeddb';
  readonly requiresCoep: false;
  readonly reason:
    | null
    | 'insecure-context'
    | 'wasm-unavailable'
    | 'worker-unavailable'
    | 'opfs-unavailable';
}

export interface LocalSqliteRpcRequest<TParams = Record<string, unknown>> {
  readonly id: string;
  readonly shopId: string;
  readonly method: LocalSqliteRpcMethod;
  readonly params: TParams;
  readonly schemaVersion: typeof LOCAL_SQLITE_SCHEMA_VERSION;
}

export interface LocalSqliteRpcResponse<TResult = unknown> {
  readonly id: string;
  readonly ok: boolean;
  readonly result?: TResult;
  readonly error?: string;
}

export function isValidLocalSqliteShopId(shopId: unknown): shopId is string {
  return typeof shopId === 'string' && SHOP_ID_RE.test(shopId);
}

export function buildShopSqliteFilename(shopId: string): string {
  if (!isValidLocalSqliteShopId(shopId)) {
    throw new Error('Invalid shopId for local SQLite storage');
  }
  return `hisabiq-shop-${shopId}.sqlite3`;
}

function readBrowserCapabilityProbe(): OpfsCapabilityProbe {
  const g = globalThis as Record<string, unknown>;
  const nav = g.navigator as Record<string, unknown> | undefined;
  const storage = nav?.storage as Record<string, unknown> | undefined;
  return {
    hasWorker: typeof g.Worker === 'function',
    hasStorageGetDirectory: typeof storage?.getDirectory === 'function',
    hasWebAssembly: typeof g.WebAssembly === 'object' && g.WebAssembly !== null,
    crossOriginIsolated: Boolean(g.crossOriginIsolated),
    isSecureContext: g.isSecureContext === true,
  };
}

/**
 * Checks whether the browser can run `@sqlite.org/sqlite-wasm` with the
 * `opfs-sahpool` VFS in a Dedicated Worker. Explicitly does NOT require
 * `crossOriginIsolated` / `COEP` so Google Sign-In popups remain unaffected.
 */
export function detectOpfsSahPoolSupport(
  probe: OpfsCapabilityProbe = readBrowserCapabilityProbe(),
): OpfsSahPoolSupportResult {
  if (!probe.isSecureContext) {
    return {
      supported: false,
      vfs: 'fallback-indexeddb',
      requiresCoep: false,
      reason: 'insecure-context',
    };
  }
  if (!probe.hasWebAssembly) {
    return {
      supported: false,
      vfs: 'fallback-indexeddb',
      requiresCoep: false,
      reason: 'wasm-unavailable',
    };
  }
  if (!probe.hasWorker) {
    return {
      supported: false,
      vfs: 'fallback-indexeddb',
      requiresCoep: false,
      reason: 'worker-unavailable',
    };
  }
  if (!probe.hasStorageGetDirectory) {
    return {
      supported: false,
      vfs: 'fallback-indexeddb',
      requiresCoep: false,
      reason: 'opfs-unavailable',
    };
  }
  return {
    supported: true,
    vfs: 'opfs-sahpool',
    requiresCoep: false,
    reason: null,
  };
}

export function createWorkerRpcRequest<TParams = Record<string, unknown>>(
  id: string,
  shopId: string,
  method: string,
  params: TParams,
): LocalSqliteRpcRequest<TParams> {
  if (typeof id !== 'string' || id.trim().length === 0 || id.length > 128) {
    throw new Error('Invalid Local SQLite RPC request id');
  }
  if (!isValidLocalSqliteShopId(shopId)) {
    throw new Error('Invalid shopId for Local SQLite RPC request');
  }
  if (!RPC_METHOD_SET.has(method)) {
    throw new Error(`Unsupported Local SQLite RPC method: ${String(method)}`);
  }
  return {
    id,
    shopId,
    method: method as LocalSqliteRpcMethod,
    params,
    schemaVersion: LOCAL_SQLITE_SCHEMA_VERSION,
  };
}

export function isWorkerRpcResponse(value: unknown): value is LocalSqliteRpcResponse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  if (typeof r.id !== 'string' || r.id.trim().length === 0) return false;
  if (typeof r.ok !== 'boolean') return false;
  if (!r.ok && r.error !== undefined && typeof r.error !== 'string') return false;
  return true;
}
