// M13-DB0 RED/GREEN TDD suite: Node 22 stripTypeScriptTypes support for
// src/db/**/*.ts (and src/rpc/**/*.ts) in scripts/audit-m03-run2-acceptance.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  auditM03PrivateD1Terminals,
  readM03PrivateRuntimeSources,
} from '../scripts/audit-m03-run2-acceptance.mjs';

const tsSample = (src, path = 'src/db/example.ts') => ({ [path]: src });

test('M13-DB0 RED/GREEN: auditM03PrivateD1Terminals strips and audits valid erasable src/db/*.ts modules with typed D1 calls', () => {
  const result = auditM03PrivateD1Terminals(
    tsSample(`
      import type { D1DatabaseLike, D1PreparedStatementLike } from '../types/worker-env.js';

      export interface ProductRow {
        readonly id: string;
        readonly qty: number;
      }

      export async function loadAndUpdate(
        db: D1DatabaseLike,
        id: string,
      ): Promise<ProductRow | null> {
        const allRes = await db.prepare('SELECT id, qty FROM products').all<ProductRow>();
        const row = await db.prepare('SELECT id, qty FROM products WHERE id=?').bind(id).first<ProductRow>();
        await db.prepare('UPDATE products SET qty=? WHERE id=?').bind(allRes.results?.length ?? 0, id).run();
        const stmts: D1PreparedStatementLike[] = [db.prepare('SELECT 1')];
        await db.batch<unknown>(stmts);
        return row;
      }

      export const readQuick = async (db: D1DatabaseLike): Promise<ProductRow | null> =>
        db.prepare('SELECT id, qty FROM products LIMIT 1').first<ProductRow>();
    `),
  );

  assert.equal(result.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
  assert.equal(result.files, 1);
  assert.equal(result.terminals, 5);
  assert.deepEqual(result.byMethod, { all: 1, first: 2, run: 1, batch: 1, exec: 0 });
  assert.equal(result.violations, 0);
  assert.equal(result.publicRpcEnabled, false);
});

test('M13-DB0 RED/GREEN: auditM03PrivateD1Terminals catches unawaited, non-async, aliased, and deferred-callback D1 terminals in .ts files', () => {
  const invalidCases = [
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export async function leak(db: D1DatabaseLike): Promise<boolean> {
       db.prepare('INSERT INTO t VALUES (1)').run();
       return true;
     }`,
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export async function leakGeneric(db: D1DatabaseLike): Promise<unknown> {
       const row = db.prepare('SELECT 1').first<{ ok: number }>();
       return { row };
     }`,
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export async function leakBatch(db: D1DatabaseLike): Promise<void> {
       db.batch<unknown>([db.prepare('SELECT 1')]);
     }`,
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export function nonAsync(db: D1DatabaseLike): Promise<unknown> {
       return db.prepare('SELECT 1').all<Record<string, unknown>>();
     }`,
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export async function aliased(db: D1DatabaseLike): Promise<unknown> {
       const stmt = db.prepare('SELECT 1');
       return await stmt.first<Record<string, unknown>>();
     }`,
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export async function deferred(db: D1DatabaseLike): Promise<unknown> {
       return await Promise.all([() => db.prepare('SELECT 1').all<Record<string, unknown>>()]);
     }`,
    `import type { D1DatabaseLike } from '../types/worker-env.js';
     export async function computed(db: D1DatabaseLike): Promise<unknown> {
       return await db['batch']([]);
     }`,
  ];

  for (const src of invalidCases) {
    assert.throws(
      () => auditM03PrivateD1Terminals(tsSample(src)),
      /M03 private D1 await\/alias review required: src\/db\/example\.ts/,
    );
  }
});

test('M13-DB0 RED/GREEN: non-erasable TypeScript syntax, .d.ts paths, and out-of-scope .ts paths fail closed', () => {
  // Non-erasable enum fails under Node 22 mode:'strip'
  assert.throws(
    () =>
      auditM03PrivateD1Terminals(
        tsSample(`export enum ForbiddenEnum { A = 1 }\nexport const x: number = ForbiddenEnum.A;`),
      ),
    /M03 private D1 module (?:TS strip|AST parse) failed: src\/db\/example\.ts/,
  );

  // Malformed TS fails closed
  assert.throws(
    () => auditM03PrivateD1Terminals(tsSample('export async function broken(db: D1DatabaseLike {')),
    /M03 private D1 module (?:TS strip|AST parse) failed: src\/db\/example\.ts/,
  );

  // .d.ts declaration files and non-db/rpc .ts paths are rejected fail-closed
  for (const badPath of [
    'src/db/types.d.ts',
    'src/rpc/types.d.ts',
    'src/modules/m09-owner-settings-routes.ts',
    'src/auth/session-token.ts',
    'src/../db/escape.ts',
  ]) {
    assert.throws(
      () => auditM03PrivateD1Terminals(tsSample('export const x: number = 1;', badPath)),
      /Invalid M03 private runtime source or input/,
    );
  }
});

test('M13-DB0 RED/GREEN: readM03PrivateRuntimeSources(root) reads both .js and .ts under src/db + src/rpc, skips .d.ts, and refuses symlinks', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'm13-db0-acceptance-'));
  try {
    await mkdir(join(tempRoot, 'src', 'db'), { recursive: true });
    await mkdir(join(tempRoot, 'src', 'rpc'), { recursive: true });

    await writeFile(
      join(tempRoot, 'src', 'db', 'legacy-reader.js'),
      "export async function legacyRead(db){ return await db.prepare('SELECT 1').first(); }\n",
      'utf8',
    );
    await writeFile(
      join(tempRoot, 'src', 'db', 'typed-reader.ts'),
      "import type { D1DatabaseLike } from '../types/worker-env.js';\nexport async function typedRead(db: D1DatabaseLike): Promise<unknown> { return await db.prepare('SELECT 2').all<Record<string, unknown>>(); }\n",
      'utf8',
    );
    await writeFile(
      join(tempRoot, 'src', 'db', 'ambient.d.ts'),
      'export interface IgnoredDeclaration { readonly id: string; }\n',
      'utf8',
    );
    await writeFile(
      join(tempRoot, 'src', 'rpc', 'registry.js'),
      'export const rpcRegistry = Object.freeze(Object.create(null));\n',
      'utf8',
    );

    const sources = await readM03PrivateRuntimeSources(tempRoot);
    assert.deepEqual(Object.keys(sources).sort(), [
      'src/db/legacy-reader.js',
      'src/db/typed-reader.ts',
      'src/rpc/registry.js',
    ]);

    const audited = auditM03PrivateD1Terminals(sources);
    assert.equal(audited.status, 'M03_PRIVATE_D1_TERMINALS_AWAITED');
    assert.equal(audited.files, 3);
    assert.equal(audited.terminals, 2);
    assert.deepEqual(audited.byMethod, { all: 1, first: 1, run: 0, batch: 0, exec: 0 });

    // Symlink inside src/db must still fail closed
    await symlink(
      join(tempRoot, 'src', 'db', 'typed-reader.ts'),
      join(tempRoot, 'src', 'db', 'link.ts'),
    );
    await assert.rejects(
      () => readM03PrivateRuntimeSources(tempRoot),
      /Invalid M03 private runtime source or input/,
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
