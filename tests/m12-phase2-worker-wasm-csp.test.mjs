import test from 'node:test';
import assert from 'node:assert/strict';
import ownerWorker from '../src/m03-owner-redemption-worker.js';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from '../src/auth/session-token.js';

const ORIGIN = 'https://owner.example.test';
const SHOP_ID = '14b0d3af-fa43-4018-8882-62b7efa90276';
const DB_ID = '22222222-2222-4222-8222-222222222222';
const DB_MARKER = '33333333-3333-4333-8333-333333333333';

async function createAuthenticatedEnv(token, assetsMap) {
  const tokenHash = await hashOpaqueSessionToken(token);
  return {
    OWNER_AUTH_ORIGIN: ORIGIN,
    PLATFORM_AUTH_ORIGIN: 'https://admin.example.test',
    PLATFORM_OWNER_CLIENT_ID: '654-example.apps.googleusercontent.com',
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_INGRESS: { async limit() { return { success: true }; } },
    PLATFORM_PILOT_SHOP_ID: SHOP_ID,
    PLATFORM_PILOT_D1_ID: DB_ID,
    PLATFORM_PILOT_MARKER: DB_MARKER,
    PLATFORM_PILOT_DB: {
      prepare() {
        return {
          async first() {
            return { shop_id: SHOP_ID, database_id: DB_ID, database_marker: DB_MARKER };
          },
        };
      },
    },
    CONTROL_DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (sql.includes('platform_owner_recovery_overrides')) return null;
                if (sql.includes('platform_shop_owner_sessions') && args[0] === tokenHash) {
                  return {
                    shopId: SHOP_ID,
                    displayName: 'Shermohammad Sanitary',
                    subject: 'owner-sub-1',
                    databaseId: DB_ID,
                    databaseMarker: DB_MARKER,
                  };
                }
                return null;
              },
            };
          },
        };
      },
    },
    ASSETS: {
      async fetch(req) {
        const pathname = new URL(req.url).pathname;
        if (Object.prototype.hasOwnProperty.call(assetsMap, pathname)) {
          return new Response(assetsMap[pathname], { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      },
    },
  };
}

test('P2-T7 RED/GREEN: Worker serves authenticated /hisabiq/assets/*.wasm as application/wasm, fails closed unsigned/invalid, and permits wasm-unsafe-eval in hisabiqPageCsp without COEP', async () => {
  const sessionToken = createOpaqueSessionToken();
  const wasmBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const env = await createAuthenticatedEnv(sessionToken, {
    '/hisabiq/index.html': '<!doctype html><html><body><div id="root"></div></body></html>',
    '/hisabiq/assets/sqlite3-1OfyVWLO.wasm': wasmBytes,
  });

  // 1. Unsigned .wasm request must fail closed with 401 (never 404 or 200)
  const unsignedWasm = await ownerWorker.fetch(
    new Request(`${ORIGIN}/hisabiq/assets/sqlite3-1OfyVWLO.wasm`),
    env,
  );
  assert.equal(unsignedWasm.status, 401, 'Unsigned .wasm asset must return 401');

  // 2. Traversal or disallowed extension must fail closed with 404
  const badPath = await ownerWorker.fetch(
    new Request(`${ORIGIN}/hisabiq/assets/..sqlite3.wasm`, {
      headers: { Cookie: `__Host-shererp-owner-session=${sessionToken}` },
    }),
    env,
  );
  assert.equal(badPath.status, 404, 'Path traversal in asset filename must return 404');

  // 3. Authenticated .wasm request returns 200 with application/wasm MIME + nosniff + immutable cache
  const authedWasm = await ownerWorker.fetch(
    new Request(`${ORIGIN}/hisabiq/assets/sqlite3-1OfyVWLO.wasm`, {
      headers: { Cookie: `__Host-shererp-owner-session=${sessionToken}` },
    }),
    env,
  );
  assert.equal(authedWasm.status, 200, 'Authenticated .wasm asset must return 200');
  assert.equal(authedWasm.headers.get('content-type'), 'application/wasm');
  assert.equal(authedWasm.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(authedWasm.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  const returnedBytes = new Uint8Array(await authedWasm.arrayBuffer());
  assert.deepEqual(returnedBytes, wasmBytes);

  // 4. Authenticated /hisabiq shell includes 'wasm-unsafe-eval' + worker-src 'self' without COEP
  const authedShell = await ownerWorker.fetch(
    new Request(`${ORIGIN}/hisabiq`, {
      headers: { Cookie: `__Host-shererp-owner-session=${sessionToken}` },
    }),
    env,
  );
  assert.equal(authedShell.status, 200);
  const csp = authedShell.headers.get('content-security-policy') || '';
  assert.match(csp, /script-src[^;]*'wasm-unsafe-eval'/, 'hisabiqPageCsp must allow wasm-unsafe-eval for sqlite-wasm');
  assert.match(csp, /worker-src[^;]*'self'/, 'hisabiqPageCsp must allow self Dedicated Workers');
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(
    authedShell.headers.get('cross-origin-embedder-policy'),
    null,
    'Must not emit COEP header so Google Sign-In popups remain unbroken',
  );
});
