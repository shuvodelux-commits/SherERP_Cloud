import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DASHBOARD_LAYOUT_V1_KEY,
  normalizeHisabiqDashboardLayoutV1,
} from '../src/db/m03-owner-settings.js';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.js';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  DASHBOARD_LAYOUT_SETTING_KEY,
  DASHBOARD_LAYOUT_SNAPSHOT_KEY,
  dashboardLayoutStorageKey,
  fetchSherErpDashboardLayout,
  mergeDashboardLayout,
  normalizeDashboardLayoutItems,
  saveSherErpDashboardLayout,
} from '../frontend/hisabiq-ui/src/integration/shererp-dashboard-layout.ts';

function createSettingsDb({ allowed = true, initial = {} } = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              const rows = Array.from(store.entries()).map(([key, value]) => ({ key, value }));
              return { success: true, results: rows };
            },
            _sql: sql,
            _args: args,
          };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('INSERT INTO settings')) {
          if (allowed) store.set(stmt._args[0], stmt._args[1]);
          return { success: true, results: [] };
        }
        return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
      });
    },
  };
}

function createHarness({ enabled = true, authed = true, allowed = true, initial = { 'Shop Name': 'Sher Hardware' } } = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
  };
  const db = createSettingsDb({ allowed, initial });
  const env = enabled
    ? { OWNER_SETTINGS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const limitLogoBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: 'a'.repeat(64), scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerSettingsRoutes(app, { protectLogin, limitBody, limitLogoBody, currentOwnerContext });

  const invoke = async (method, path, body = undefined) => {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, 'Route not registered: ' + method + ' ' + path);
    const c = {
      env,
      req: {
        header(name) {
          return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined;
        },
        async json() { return body; },
      },
      json(payload, status = 200) { return { status, body: payload }; },
      notFound() { return { status: 404, body: null }; },
    };
    let idx = 0;
    const next = async () => {
      const fn = handlers[idx++];
      return fn ? fn(c, next) : undefined;
    };
    return next();
  };
  return { invoke, db };
}

test('Issue #567: normalizeHisabiqDashboardLayoutV1 validates widget IDs, deduplication, and boolean visibility', () => {
  const valid = normalizeHisabiqDashboardLayoutV1([
    { id: 'cash', visible: true },
    { id: 'today-sales', visible: false },
    { id: 'dues', visible: true },
  ]);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.value, [
    { id: 'cash', visible: true },
    { id: 'today-sales', visible: false },
    { id: 'dues', visible: true },
  ]);

  for (const bad of [
    null,
    {},
    [],
    [{ id: 'unknown-widget', visible: true }],
    [{ id: 'cash', visible: true }, { id: 'cash', visible: false }],
    [{ id: 'cash', visible: 'yes' }],
    ['cash'],
  ]) {
    const res = normalizeHisabiqDashboardLayoutV1(bad);
    assert.equal(res.ok, false, `Expected rejection for ${JSON.stringify(bad)}`);
  }
});

test('Issue #567: POST /api/owner/settings/dashboard-layout enforces flags, auth, write-grant, validation, and hydrates via GET /api/owner/settings', async () => {
  assert.equal((await createHarness({ enabled: false }).invoke('POST', '/api/owner/settings/dashboard-layout', { layout: [] })).status, 404);
  assert.equal((await createHarness({ enabled: true, authed: false }).invoke('POST', '/api/owner/settings/dashboard-layout', { layout: [] })).status, 401);
  assert.equal(
    (await createHarness({ enabled: true, authed: true, allowed: false }).invoke('POST', '/api/owner/settings/dashboard-layout', {
      layout: [{ id: 'today-sales', visible: true }],
    })).status,
    403,
  );

  const { invoke, db } = createHarness({ enabled: true, authed: true, allowed: true });
  assert.equal((await invoke('POST', '/api/owner/settings/dashboard-layout', { layout: [] })).status, 400);

  const customLayout = [
    { id: 'cash', visible: true },
    { id: 'today-sales', visible: false },
    { id: 'recent-sales', visible: true },
  ];
  const saved = await invoke('POST', '/api/owner/settings/dashboard-layout', { layout: customLayout });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.data.layout, customLayout);
  assert.equal(db.store.get(DASHBOARD_LAYOUT_V1_KEY), JSON.stringify(customLayout));

  const boot = await invoke('GET', '/api/owner/settings');
  assert.equal(boot.status, 200);
  assert.equal(boot.body.data.settings[DASHBOARD_LAYOUT_SETTING_KEY], JSON.stringify(customLayout));
});

test('Issue #567: shererp-dashboard-layout adapter hydrates live D1 settings, caches offline, fails closed on 401, and merges defaults safely', async () => {
  const db = createMemoryOfflineDb();
  const seen = [];
  let online = true;
  let force401 = false;
  let remoteLayout = [
    { id: 'cash', visible: true },
    { id: 'today-sales', visible: false },
  ];

  const fetchImpl = async (url, init) => {
    const method = (init?.method || 'GET').toUpperCase();
    seen.push({ url, method, credentials: init?.credentials, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (force401) return new Response(JSON.stringify({ message: 'Denied' }), { status: 401 });
    if (url === '/api/owner/settings' && method === 'GET') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            [DASHBOARD_LAYOUT_SETTING_KEY]: JSON.stringify(remoteLayout),
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings/dashboard-layout' && method === 'POST') {
      remoteLayout = JSON.parse(String(init?.body || '{}')).layout;
      return new Response(JSON.stringify({ success: true, data: { layout: remoteLayout } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  // 1. Live hydration from GET /api/owner/settings + IndexedDB caching
  const live = await fetchSherErpDashboardLayout({ db, fetchImpl, isOnline: () => online });
  assert.equal(live.source, 'live');
  assert.deepEqual(live.layout, remoteLayout);
  assert.equal(seen[0].credentials, 'same-origin');
  assert.ok(await db.getSnapshot(DASHBOARD_LAYOUT_SNAPSHOT_KEY));

  // 2. Offline restore uses IndexedDB snapshot without network calls
  online = false;
  const callsBeforeOffline = seen.length;
  const offline = await fetchSherErpDashboardLayout({ db, fetchImpl, isOnline: () => online });
  assert.equal(offline.source, 'offline-cache');
  assert.deepEqual(offline.layout, remoteLayout);
  assert.equal(seen.length, callsBeforeOffline);

  // 3. Online save posts to /api/owner/settings/dashboard-layout
  online = true;
  const nextLayout = [
    { id: 'payable', visible: true },
    { id: 'cash', visible: false },
  ];
  const saveRes = await saveSherErpDashboardLayout(nextLayout, { db, fetchImpl, isOnline: () => online });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.status, 200);
  assert.deepEqual(saveRes.layout, nextLayout);

  // 4. 401 fails closed without leaking cached snapshot
  force401 = true;
  const unauth = await fetchSherErpDashboardLayout({ db, fetchImpl, isOnline: () => true });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.layout, null);

  // 5. Tenant/user scoped storage key + corrupt/stale layout merging
  assert.equal(dashboardLayoutStorageKey(), 'hisabiq.dashboard.layout.v1');
  assert.equal(dashboardLayoutStorageKey('shop-A', 'user-1'), 'hisabiq.dashboard.layout.v1:shop-A:user-1');
  assert.notEqual(
    dashboardLayoutStorageKey('shop-A', 'user-1'),
    dashboardLayoutStorageKey('shop-B', 'user-1'),
  );
  assert.equal(normalizeDashboardLayoutItems('not-json'), null);

  const defaults = [
    { id: 'today-sales', label: "Today's Sales", labelBn: 'আজকের বিক্রি', kind: 'metric', visible: true },
    { id: 'cash', label: 'Cash in Hand', labelBn: 'হাতে নগদ', kind: 'metric', visible: true },
    { id: 'dues', label: 'Dues to collect', labelBn: 'বকেয়া', kind: 'panel', visible: true },
  ];
  const merged = mergeDashboardLayout(defaults, [
    { id: 'cash', visible: false },
    { id: 'stale-removed-id', visible: true },
    { id: 'cash', visible: true },
  ]);
  assert.deepEqual(
    merged.map(w => ({ id: w.id, visible: w.visible })),
    [
      { id: 'cash', visible: false },
      { id: 'today-sales', visible: true },
      { id: 'dues', visible: true },
    ],
  );

  const hookSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/hooks/useDashboardLayout.ts', import.meta.url), 'utf8');
  assert.match(hookSrc, /fetchSherErpDashboardLayout/);
  assert.match(hookSrc, /saveSherErpDashboardLayout/);
  assert.match(hookSrc, /dashboardLayoutStorageKey/);
});
