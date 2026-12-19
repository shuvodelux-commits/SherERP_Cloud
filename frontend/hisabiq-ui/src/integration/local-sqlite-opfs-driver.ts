/**
 * M12 Phase 2 (P2-T2 / P2-T6): `@sqlite.org/sqlite-wasm` OPFS-SAHPool Driver.
 *
 * - Runs inside a Dedicated Web Worker using `installOpfsSAHPoolVfs()` so OPFS
 *   persistence works WITHOUT `Cross-Origin-Embedder-Policy: require-corp` or
 *   `SharedArrayBuffer` (preserving Google Sign-In popups under
 *   `Cross-Origin-Opener-Policy: same-origin-allow-popups`).
 * - Strictly scopes database paths to `/hisabiq-shop-<shopId>.sqlite3` and
 *   validates the OPFS pool directory against traversal.
 */
import type { SqlPrimitive, SqliteStatementDriver } from './local-sqlite-adapter.ts';
import { buildShopSqliteFilename, isValidLocalSqliteShopId } from './local-sqlite-protocol.ts';

export const DEFAULT_OPFS_SAHPOOL_DIRECTORY = '/hisabiq-opfs-sahpool';
export const DEFAULT_OPFS_SAHPOOL_CAPACITY = 6;

const POOL_DIRECTORY_RE = /^\/[A-Za-z0-9_-]{1,64}$/;

export interface SqliteWasmExecOptions {
  readonly sql: string;
  readonly bind?: readonly SqlPrimitive[];
  readonly rowMode?: 'object' | 'array';
  readonly returnValue?: 'resultRows' | 'this';
}

export interface SqliteWasmDbLike {
  exec(sqlOrOpts: string | SqliteWasmExecOptions): unknown;
  changes(): number;
  close(): void;
}

export interface OpfsSahPoolVfsLike {
  readonly OpfsSAHPoolDb: new (filename: string) => SqliteWasmDbLike;
  unlink?(filename: string): boolean;
  pauseVfs?(): unknown;
  isPaused?(): boolean;
}

export interface SqliteWasmModuleLike {
  installOpfsSAHPoolVfs(options: {
    readonly directory: string;
    readonly initialCapacity: number;
    readonly clearOnInit: boolean;
    readonly preserveOnInitFailure?: boolean;
  }): Promise<OpfsSahPoolVfsLike>;
}

export type SqliteWasmInitFn = (options?: {
  readonly print?: (...args: unknown[]) => void;
  readonly printErr?: (...args: unknown[]) => void;
}) => Promise<SqliteWasmModuleLike>;

export interface OpfsSahPoolDriver extends SqliteStatementDriver {
  readonly shopId: string;
  readonly filename: string;
  readonly vfs: 'opfs-sahpool';
  unlink(): boolean;
}

export interface CreateOpfsSahPoolDriverOptions {
  readonly shopId: string;
  readonly sqlite3InitModule?: SqliteWasmInitFn;
  readonly poolDirectory?: string;
  readonly initialCapacity?: number;
}

/**
 * Lazily loads `@sqlite.org/sqlite-wasm` inside the Dedicated Worker so the
 * WASM binary is only fetched when local shadow storage is opted in.
 */
export async function loadDefaultSqliteWasmModule(): Promise<SqliteWasmInitFn> {
  const mod = (await import('@sqlite.org/sqlite-wasm')) as unknown as {
    default?: SqliteWasmInitFn;
  };
  if (typeof mod?.default !== 'function') {
    throw new Error('SQLite WASM initializer is unavailable');
  }
  return mod.default;
}

function asRowArray(raw: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const item of raw) {
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      out.push({ ...(item as Record<string, unknown>) });
    }
  }
  return out;
}

/**
 * Opens an isolated per-shop SQLite database on the OPFS-SAHPool VFS and wraps
 * it in the `SqliteStatementDriver` contract consumed by `createLocalSqliteAdapter`.
 */
export async function createOpfsSahPoolDriver(
  options: CreateOpfsSahPoolDriverOptions,
): Promise<OpfsSahPoolDriver> {
  const {
    shopId,
    poolDirectory = DEFAULT_OPFS_SAHPOOL_DIRECTORY,
    initialCapacity = DEFAULT_OPFS_SAHPOOL_CAPACITY,
  } = options;

  if (!isValidLocalSqliteShopId(shopId)) {
    throw new Error('Invalid shopId for OPFS-SAHPool SQLite driver');
  }
  if (typeof poolDirectory !== 'string' || !POOL_DIRECTORY_RE.test(poolDirectory)) {
    throw new Error('Invalid OPFS pool directory');
  }

  const filename = buildShopSqliteFilename(shopId);
  const vfsPath = `/${filename}`;
  const initFn = options.sqlite3InitModule ?? (await loadDefaultSqliteWasmModule());
  const sqlite3 = await initFn({
    print: () => undefined,
    printErr: () => undefined,
  });

  if (typeof sqlite3?.installOpfsSAHPoolVfs !== 'function') {
    throw new Error('OPFS-SAHPool VFS is unavailable in this SQLite WASM build');
  }

  const poolUtil = await sqlite3.installOpfsSAHPoolVfs({
    directory: poolDirectory,
    initialCapacity:
      Number.isInteger(initialCapacity) && initialCapacity > 0
        ? Math.min(initialCapacity, 32)
        : DEFAULT_OPFS_SAHPOOL_CAPACITY,
    clearOnInit: false,
    preserveOnInitFailure: true,
  });

  const db = new poolUtil.OpfsSAHPoolDb(vfsPath);
  let closed = false;

  const pauseVfsSafely = (): void => {
    if (typeof poolUtil.pauseVfs !== 'function') return;
    try {
      if (typeof poolUtil.isPaused !== 'function' || !poolUtil.isPaused()) {
        poolUtil.pauseVfs();
      }
    } catch {
      // ignore pause errors during teardown
    }
  };

  const all = (
    sql: string,
    params: readonly SqlPrimitive[] = [],
  ): readonly Record<string, unknown>[] => {
    if (closed) throw new Error('Local SQLite driver is closed');
    const rows = db.exec({
      sql,
      ...(params.length > 0 ? { bind: params } : {}),
      rowMode: 'object',
      returnValue: 'resultRows',
    });
    return asRowArray(rows);
  };

  return {
    shopId,
    filename,
    vfs: 'opfs-sahpool',

    exec(sql: string): void {
      if (closed) throw new Error('Local SQLite driver is closed');
      db.exec(sql);
    },

    run(sql: string, params: readonly SqlPrimitive[] = []): { readonly changes: number } {
      if (closed) throw new Error('Local SQLite driver is closed');
      db.exec({
        sql,
        ...(params.length > 0 ? { bind: params } : {}),
      });
      return { changes: typeof db.changes === 'function' ? Number(db.changes()) : 0 };
    },

    all,

    get(sql: string, params: readonly SqlPrimitive[] = []): Record<string, unknown> | null {
      const rows = all(sql, params);
      return rows.length > 0 ? rows[0] : null;
    },

    close(): void {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } finally {
        pauseVfsSafely();
      }
    },

    unlink(): boolean {
      if (!closed) {
        closed = true;
        db.close();
      }
      let removed = false;
      try {
        if (typeof poolUtil.unlink === 'function') {
          removed = Boolean(poolUtil.unlink(vfsPath));
        }
      } finally {
        pauseVfsSafely();
      }
      return removed;
    },
  };
}
