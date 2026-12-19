import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Allow Node's native TS loader to resolve extensionless relative imports inside frontend/hisabiq-ui/src.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { createMemoryOfflineDb } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const { logoutSherErpSession } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts'
);
const { hydrateSherErpLiveStores } = await import(
  '../frontend/hisabiq-ui/src/integration/shererp-live-store.ts'
);

const readRepo = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

function createMockOkFetch() {
  return async (input) => {
    const url = typeof input === 'string' ? input : String(input?.url || '');
    const payload = url.includes('/api/owner/catalog')
      ? { ok: true, products: [{ id: 'P-1', name: 'Tile Box', stock: 10, sellingPrice: 900 }] }
      : url.includes('/api/owner/parties')
        ? { ok: true, parties: [{ id: 'PTY-1', name: 'Karim Traders', phone: '01711000111' }] }
        : { ok: true, data: {} };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

test('P2-T6 RED/GREEN: @sqlite.org/sqlite-wasm is pinned in frontend/hisabiq-ui with Vite ES worker + optimizeDeps config', () => {
  const pkg = JSON.parse(readRepo('frontend/hisabiq-ui/package.json'));
  const pinnedVersion = pkg.dependencies?.['@sqlite.org/sqlite-wasm'];
  assert.equal(typeof pinnedVersion, 'string', '@sqlite.org/sqlite-wasm must be in dependencies');
  assert.match(pinnedVersion, /^\d+\.\d+\.\d+/, 'Must be pinned to an exact semver version');

  const lock = JSON.parse(readRepo('frontend/hisabiq-ui/package-lock.json'));
  assert.ok(
    lock.packages?.['node_modules/@sqlite.org/sqlite-wasm'],
    'frontend/hisabiq-ui/package-lock.json must record @sqlite.org/sqlite-wasm',
  );

  const viteConfig = readRepo('frontend/hisabiq-ui/vite.config.ts');
  assert.match(viteConfig, /optimizeDeps[\s\S]*exclude[\s\S]*@sqlite\.org\/sqlite-wasm/);
  assert.match(viteConfig, /worker:\s*\{\s*format:\s*['"]es['"]/);

  const driverSrc = readRepo('frontend/hisabiq-ui/src/integration/local-sqlite-opfs-driver.ts');
  assert.match(driverSrc, /import\(['"]@sqlite\.org\/sqlite-wasm['"]\)/);
  assert.doesNotMatch(driverSrc, /@vite-ignore/);
  assert.match(driverSrc, /installOpfsSAHPoolVfs\(/, 'Must call exact upstream @sqlite.org/sqlite-wasm installOpfsSAHPoolVfs API');
  assert.doesNotMatch(driverSrc, /installOpfsSAHPoolVFS/, 'Must not use mis-cased installOpfsSAHPoolVFS');
});

test('P2-T6 RED/GREEN: hydrateSherErpLiveStores triggers non-blocking shadow-read mirror with shopId and never throws on mirror rejection', async () => {
  const shopId = '14b0d3af-fa43-4018-8882-62b7efa90276';
  const db = createMemoryOfflineDb();
  const seen = [];

  const res = await hydrateSherErpLiveStores({
    db,
    shopId,
    fetchImpl: createMockOkFetch(),
    isOnline: () => true,
    onShadowMirror: async (input) => {
      seen.push(input);
      throw new Error('Simulated shadow mirror failure');
    },
  });

  assert.equal(res.status, 'ok');
  assert.equal(res.source, 'live');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].shopId, shopId);
  assert.equal(typeof seen[0].syncedAtMs, 'number');
  assert.equal(Array.isArray(seen[0].bundle?.catalog), true);

  // Also resolves shopId from verified offline session when options.shopId is omitted
  const dbWithSession = createMemoryOfflineDb();
  await dbWithSession.saveVerifiedSession({
    shopId,
    tenantId: shopId,
    userId: 'USR-1',
    username: 'owner',
    displayName: 'Owner',
    roleName: 'Owner',
    businessName: 'Shermohammad Sanitary',
    timezone: 'Asia/Dhaka',
    currencySymbol: '৳',
    permissions: [],
    features: [],
    isStaffSession: false,
    verifiedAtMs: Date.now(),
  });
  const seenFromSession = [];
  const res2 = await hydrateSherErpLiveStores({
    db: dbWithSession,
    fetchImpl: createMockOkFetch(),
    isOnline: () => true,
    onShadowMirror: (input) => {
      seenFromSession.push(input);
    },
  });
  assert.equal(res2.status, 'ok');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seenFromSession.length, 1);
  assert.equal(seenFromSession[0].shopId, shopId);
});

test('P2-T6 RED/GREEN: logoutSherErpSession invokes local SQLite wipe even if network logout fails and never throws if local wipe rejects', async () => {
  const db = createMemoryOfflineDb();
  let wiped = false;
  let swCleared = false;

  await logoutSherErpSession({
    db,
    fetchImpl: async () => {
      throw new Error('Offline during logout');
    },
    clearServiceWorkerCaches: async () => {
      swCleared = true;
    },
    wipeLocalSqlite: async () => {
      wiped = true;
      throw new Error('Simulated OPFS wipe error');
    },
  });

  assert.equal(wiped, true, 'logoutSherErpSession must call wipeLocalSqlite');
  assert.equal(swCleared, true, 'Service worker caches must still be cleared');

  const bridgeSrc = readRepo('frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts');
  assert.match(bridgeSrc, /wipeLocalSqliteOnSessionLogout/);
});

test('P2-T6 RED/GREEN: SherErpSessionGate passes shopId and Settings OfflinePage mounts LocalStorageShadowCard cleanly', () => {
  const gateSrc = readRepo('frontend/hisabiq-ui/src/integration/SherErpSessionGate.tsx');
  assert.match(gateSrc, /shopId:\s*snapshot\.tenantId|shopId,/);

  const liveStoreSrc = readRepo('frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
  assert.match(liveStoreSrc, /notifyLiveBundlePersisted/);

  const offlineSrc = readRepo('frontend/hisabiq-ui/src/settings/magic/security/OfflinePage.tsx');
  assert.match(offlineSrc, /LocalStorageShadowCard/);
  assert.match(offlineSrc, /<LocalStorageShadowCard\s+canManage=\{canManage\}\s*\/>/);
});
