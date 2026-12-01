import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import { SherErpOfflineSyncEngine } from '../frontend/hisabiq-ui/src/integration/shererp-offline-sync.ts';
import {
  CASH_DAY_SNAPSHOT_KEY,
  createSherErpFetchBridge,
  registerSherErpRouteHandler,
} from '../frontend/hisabiq-ui/src/integration/shererp-api-bridge.ts';

test('SB-01 RED/GREEN: bridge translates /api/v1/me to /api/owner/auth/session with same-origin cookie and strips Bearer header', async () => {
  const db = createMemoryOfflineDb();
  const seen = [];
  const baseFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    seen.push({
      url,
      method: init?.method || 'GET',
      credentials: init?.credentials,
      authorization: headers.get('Authorization'),
    });
    if (url === '/api/owner/auth/session') {
      return new Response(JSON.stringify({
        role: 'Owner',
        ownerSubject: 'owner-1',
        shopId: 'shop-001',
        dashboard: { displayName: 'Kathmahal Hardware', shopId: 'shop-001' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, isOnline: () => true });
  const res = await bridgedFetch('https://shererp.hisab.workers.dev/api/v1/me', {
    method: 'GET',
    headers: { Authorization: 'Bearer fake-token', Accept: 'application/json' },
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.tenantId, 'shop-001');
  assert.equal(body.businessName, 'Kathmahal Hardware');
  assert.equal(body.roleName, 'Owner');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/owner/auth/session');
  assert.equal(seen[0].credentials, 'same-origin');
  assert.equal(seen[0].authorization, null, 'Bridge must never forward Bearer tokens to /api/owner/*');
});

test('SB-01 RED/GREEN: bridge translates /api/v1/money/day* to /api/owner/cash-session*, caches GET offline, blocks offline writes, and fails closed on 401', async () => {
  const db = createMemoryOfflineDb();
  let online = true;
  let force401 = false;
  const seen = [];

  const baseFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    seen.push({ url, method: init?.method || 'GET', credentials: init?.credentials });
    if (force401) {
      return new Response(JSON.stringify({ message: 'Session expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === '/api/owner/cash-session') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          sessionId: 'CS-2026-12-01',
          status: 'OPEN',
          businessDate: '2026-12-01',
          openingBalancePaisa: 150000,
          expectedClosingPaisa: 245000,
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/cash-session/start') {
      return new Response(JSON.stringify({
        success: true,
        data: { sessionId: 'CS-2026-12-01', status: 'OPEN', openingBalancePaisa: 150000 },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const syncEngine = new SherErpOfflineSyncEngine({ db, fetchImpl: baseFetch, isOnline: () => online });
  const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, syncEngine, isOnline: () => online });

  // 1. Live GET caches cash session in IndexedDB
  const liveRes = await bridgedFetch('/api/v1/money/day', { method: 'GET' });
  assert.equal(liveRes.status, 200);
  const liveBody = await liveRes.json();
  assert.equal(liveBody.status, 'OPEN');
  assert.equal(liveBody.sessionId, 'CS-2026-12-01');
  assert.ok(await db.getSnapshot(CASH_DAY_SNAPSHOT_KEY), 'Cash day snapshot must be cached in IndexedDB');

  // 2. Offline GET restores cached snapshot without calling network
  online = false;
  const beforeOfflineCalls = seen.length;
  const cachedRes = await bridgedFetch('/api/v1/money/day', { method: 'GET' });
  assert.equal(cachedRes.status, 200);
  const cachedBody = await cachedRes.json();
  assert.equal(cachedBody.sessionId, 'CS-2026-12-01');
  assert.equal(seen.length, beforeOfflineCalls, 'Offline GET must not call network');

  // 3. Offline POST /api/v1/money/day/start is blocked (cash session mutations are online-only)
  const blockedRes = await bridgedFetch('/api/v1/money/day/start', {
    method: 'POST',
    body: JSON.stringify({ openingBalanceMinor: 150000 }),
  });
  assert.equal(blockedRes.status, 503);

  // 4. Online 401 fails closed without leaking cached snapshot
  online = true;
  force401 = true;
  const unauthRes = await bridgedFetch('/api/v1/money/day', { method: 'GET' });
  assert.equal(unauthRes.status, 401);
});

test('SB-01 RED/GREEN: bridge passes non-v1/v2 URLs through, supports custom route registration, and returns 501 for unbridged /api/v1 routes', async () => {
  const db = createMemoryOfflineDb();
  const passthroughUrls = [];
  const baseFetch = async input => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    passthroughUrls.push(url);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const unregister = registerSherErpRouteHandler({
    id: 'test-custom-route',
    match: (method, pathname) => method === 'GET' && pathname === '/api/v1/sb01-test-ping',
    handle: async () => new Response(JSON.stringify({ pong: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  });

  try {
    const bridgedFetch = createSherErpFetchBridge(baseFetch, { db, isOnline: () => true });

    // Non-v1/v2 passes through untouched
    const directRes = await bridgedFetch('/api/owner/dashboard', { method: 'GET' });
    assert.equal(directRes.status, 200);
    assert.deepEqual(passthroughUrls, ['/api/owner/dashboard']);

    // Custom registered handler intercepts cleanly
    const customRes = await bridgedFetch('/api/v1/sb01-test-ping', { method: 'GET' });
    assert.equal(customRes.status, 200);
    assert.deepEqual(await customRes.json(), { pong: true });

    // Unbridged /api/v1 route fails closed with 501
    const unbridgedRes = await bridgedFetch('/api/v1/not-wired-yet', { method: 'GET' });
    assert.equal(unbridgedRes.status, 501);
  } finally {
    unregister();
  }
});
