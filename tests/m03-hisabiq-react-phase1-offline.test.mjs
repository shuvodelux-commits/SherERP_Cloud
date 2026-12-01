import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import ownerWorker from '../src/m03-owner-redemption-worker.js';

const ORIGIN = 'https://owner.example.test';

function baseEnv(extra = {}) {
  return {
    OWNER_AUTH_ORIGIN: ORIGIN,
    PLATFORM_AUTH_ORIGIN: 'https://admin.example.test',
    PLATFORM_OWNER_CLIENT_ID: '654-example.apps.googleusercontent.com',
    OWNER_LOGIN_ENABLED: 'true',
    OWNER_DASHBOARD_BOOTSTRAP_ENABLED: 'true',
    OWNER_INGRESS: { async limit() { return { success: true }; } },
    CONTROL_DB: { prepare() { throw new Error('Unsigned request must not query D1'); } },
    ...extra,
  };
}

test('Phase 1 RED/GREEN: Worker gates /hisabiq, /hisabiq/sw.js, /hisabiq/manifest.webmanifest, and /hisabiq/assets/* fail-closed', async () => {
  // 1. Unsigned /hisabiq redirects to / (no-store)
  const rApp = await ownerWorker.fetch(new Request(ORIGIN + '/hisabiq'), baseEnv());
  assert.equal(rApp.status, 302, 'Unsigned /hisabiq must redirect to /');
  assert.equal(rApp.headers.get('location'), '/');
  assert.equal(rApp.headers.get('cache-control'), 'no-store');

  // 2. Unsigned PWA & static assets return 401
  for (const path of ['/hisabiq/sw.js', '/hisabiq/manifest.webmanifest', '/hisabiq/assets/index-abc123.js']) {
    const res = await ownerWorker.fetch(new Request(ORIGIN + path), baseEnv());
    assert.equal(res.status, 401, `Unsigned ${path} must return 401`);
  }

  // 3. Query string rejected with 400; invalid asset filename rejected with 404
  const qRes = await ownerWorker.fetch(new Request(ORIGIN + '/hisabiq?tab=pos'), baseEnv());
  assert.equal(qRes.status, 400);
  const badExt = await ownerWorker.fetch(new Request(ORIGIN + '/hisabiq/assets/secret.env'), baseEnv());
  assert.equal(badExt.status, 404);

  // 4. Cutover flag: unsigned /app still redirects to /, GET / injects data-hisabiq-default="enabled",
  // and owner-auth.js redirects to /hisabiq when enabled (falling back to /app otherwise).
  const rCutoverUnsigned = await ownerWorker.fetch(
    new Request(ORIGIN + '/app'),
    baseEnv({ OWNER_HISABIQ_UI_DEFAULT_ENABLED: 'true' }),
  );
  assert.equal(rCutoverUnsigned.status, 302);
  assert.equal(rCutoverUnsigned.headers.get('location'), '/');

  const assetsStub = {
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === '/index.html') {
        return new Response('<!doctype html><html><body>login</body></html>', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    },
  };
  const rLoginCutover = await ownerWorker.fetch(
    new Request(ORIGIN + '/'),
    baseEnv({ OWNER_HISABIQ_UI_DEFAULT_ENABLED: 'true', ASSETS: assetsStub }),
  );
  assert.equal(rLoginCutover.status, 200);
  const loginHtml = await rLoginCutover.text();
  assert.match(loginHtml, /data-owner-erp="enabled"/);
  assert.match(loginHtml, /data-hisabiq-default="enabled"/);

  const authJs = await readFile('frontend/owner-auth/owner-auth.js', 'utf8');
  assert.match(authJs, /dataset\.hisabiqDefault==='enabled'\?'\/hisabiq':'\/app'/);
});

test('Phase 1 RED/GREEN: build-hisabiq-react.mjs exports deterministic SW/manifest generator & build helper', async () => {
  assert.equal(existsSync('scripts/build-hisabiq-react.mjs'), true, 'scripts/build-hisabiq-react.mjs must exist');
  const mod = await import('../scripts/build-hisabiq-react.mjs');
  assert.equal(typeof mod.buildHisabiqReact, 'function');
  assert.equal(typeof mod.generateHisabiqServiceWorker, 'function');
  assert.equal(typeof mod.generateHisabiqManifest, 'function');

  const manifest = JSON.parse(mod.generateHisabiqManifest());
  assert.equal(manifest.start_url, '/hisabiq');
  assert.equal(manifest.scope, '/hisabiq');
  assert.equal(manifest.display, 'standalone');

  const sw = mod.generateHisabiqServiceWorker({
    version: 'v-test-123',
    precachePaths: ['/hisabiq', '/hisabiq/manifest.webmanifest', '/hisabiq/assets/index-abc.js'],
  });
  assert.match(sw, /shererp-hisabiq-v-test-123/);
  assert.match(sw, /\/hisabiq\/assets\/index-abc\.js/);
  assert.match(sw, /\/api\//, 'Service worker must explicitly guard /api/ routes as network-only');
  assert.match(sw, /SHERERP_CLEAR_CACHES/, 'Service worker must support logout cache clearing');
});

test('Phase 1 RED/GREEN: offline IndexedDB wrapper, FIFO sync outbox, and cookie-session bridge', async () => {
  const { createMemoryOfflineDb } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts');
  const { SherErpOfflineSyncEngine, isOfflineBlockedEndpoint } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts');
  const { bootstrapSherErpSession, logoutSherErpSession } = await import('../frontend/hisabiq-ui/src/integration/shererp-session-bridge.ts');

  const db = createMemoryOfflineDb();

  // 1. Online bootstrap populates authenticated snapshot & caches non-secret session in offline DB
  const onlineFetch = async (url) => {
    if (url === '/api/owner/auth/session') {
      return new Response(JSON.stringify({
        role: 'Owner',
        ownerSubject: 'owner-sub-1',
        shopId: 'shop-001',
        dashboard: { displayName: 'Kathmahal Hardware', shopId: 'shop-001' },
        analyticsEnabled: true,
        settingsEnabled: true,
        productsMasterEnabled: true,
        partiesEnabled: true,
        bankCashEnabled: true,
        expenseFinanceEnabled: true,
        partyCounterEnabled: true,
        returnsEditsEnabled: true,
        staffVendorsEnabled: true,
        deleteEngineEnabled: true,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/app-shell') {
      return new Response(JSON.stringify({
        success: true,
        data: { shopName: 'Kathmahal Hardware', currencySymbol: '৳' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };

  const onlineSession = await bootstrapSherErpSession({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(onlineSession.status, 'authenticated');
  assert.equal(onlineSession.businessName, 'Kathmahal Hardware');
  assert.equal(onlineSession.timezone, 'Asia/Dhaka');
  assert.equal(onlineSession.offlineMode, false);

  // Save a read snapshot for offline viewing
  await db.putSnapshot('dashboard', { todaySalesTotal: 4500 });
  assert.deepEqual((await db.getSnapshot('dashboard'))?.data, { todaySalesTotal: 4500 });

  // 2. Reload while offline restores verified session snapshot with offlineMode=true
  const offlineFetch = async () => { throw new TypeError('Failed to fetch'); };
  const offlineSession = await bootstrapSherErpSession({ db, fetchImpl: offlineFetch, isOnline: () => false });
  assert.equal(offlineSession.status, 'authenticated');
  assert.equal(offlineSession.businessName, 'Kathmahal Hardware');
  assert.equal(offlineSession.offlineMode, true);

  // 3. Offline write guard blocks destructive / settings / close-session endpoints
  assert.equal(isOfflineBlockedEndpoint('/api/owner/delete-engine/sale'), true);
  assert.equal(isOfflineBlockedEndpoint('/api/owner/edit-engine/customer-payment/update'), true);
  assert.equal(isOfflineBlockedEndpoint('/api/owner/cash-session/close'), true);
  assert.equal(isOfflineBlockedEndpoint('/api/owner/settings'), true);
  assert.equal(isOfflineBlockedEndpoint('/api/owner/roles'), true);
  assert.equal(isOfflineBlockedEndpoint('/api/owner/pos/sales'), false);
  assert.equal(isOfflineBlockedEndpoint('/api/owner/expenses'), false);

  // 4. Outbox enqueues FIFO idempotent writes while offline, replays cleanly on reconnect, handles 409/401 safely
  const posted = [];
  let mode = 'offline';
  const syncFetch = async (url, init) => {
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    if (mode === 'unauth') return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
    const body = JSON.parse(init.body);
    if (body.triggerConflict) return new Response(JSON.stringify({ success: false, message: 'Insufficient stock' }), { status: 409 });
    posted.push({ url, body });
    return new Response(JSON.stringify({ success: true, data: { ok: true } }), { status: 201 });
  };

  const engine = new SherErpOfflineSyncEngine({ db, fetchImpl: syncFetch, isOnline: () => mode !== 'offline' });
  await engine.init();

  await assert.rejects(
    () => engine.enqueue({ endpoint: '/api/owner/delete-engine/sale', method: 'POST', payload: { id: 'INV-000001' } }),
    /online/i
  );

  const op1 = await engine.enqueue({
    operationId: 'op-sale-001',
    endpoint: '/api/owner/pos/sales',
    method: 'POST',
    payload: { operationId: 'op-sale-001', total: 500 },
  });
  const op2 = await engine.enqueue({
    operationId: 'op-exp-002',
    endpoint: '/api/owner/expenses',
    method: 'POST',
    payload: { operationId: 'op-exp-002', amount: '120', triggerConflict: true },
  });
  assert.equal(engine.getSnapshot().pendingCount, 2);

  // 401 pauses replay without losing queue
  mode = 'unauth';
  const rUnauth = await engine.syncNow();
  assert.equal(rUnauth.pausedForAuth, true);
  assert.equal(engine.getSnapshot().pendingCount, 2);

  // Online replay: op1 succeeds & is removed, op2 is marked conflict (never silently dropped)
  mode = 'online';
  const rOnline = await engine.syncNow();
  assert.equal(rOnline.syncedCount, 1);
  assert.equal(rOnline.conflictCount, 1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, '/api/owner/pos/sales');
  assert.equal(posted[0].body.operationId, 'op-sale-001');
  assert.equal(engine.getSnapshot().pendingCount, 0);
  assert.equal(engine.getSnapshot().conflictCount, 1);
  assert.equal((await db.listOutbox()).find(x => x.operationId === op2.operationId)?.status, 'conflict');

  // 5. Explicit logout clears offline session & read snapshots
  let swCleared = false;
  await logoutSherErpSession({
    db,
    fetchImpl: async () => new Response(JSON.stringify({ signedOut: true }), { status: 200 }),
    clearServiceWorkerCaches: async () => { swCleared = true; },
  });
  assert.equal(swCleared, true);
  assert.equal(await db.loadVerifiedSession(), null);
  assert.equal(await db.getSnapshot('dashboard'), null);
});
