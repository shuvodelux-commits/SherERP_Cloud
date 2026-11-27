import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.js';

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

function createHarness({ enabled = true, authed = true, allowed = true, initial = { 'Shop Name': 'Sher Hardware', 'Currency Symbol': '৳' } } = {}) {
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

test('settings routes fail closed with 404 when OWNER_SETTINGS_ENABLED is off', async () => {
  const { invoke } = createHarness({ enabled: false });
  assert.equal((await invoke('GET', '/api/owner/settings')).status, 404);
  assert.equal((await invoke('POST', '/api/owner/settings', { 'Shop Name': 'X' })).status, 404);
});

test('settings routes return 401 when Owner session context is missing', async () => {
  const { invoke } = createHarness({ enabled: true, authed: false });
  assert.equal((await invoke('GET', '/api/owner/settings')).status, 401);
});

test('settings bootstrap, update, invoice design, logo upload and removal work end-to-end', async () => {
  const { invoke, db } = createHarness({ enabled: true, authed: true, allowed: true });

  const boot = await invoke('GET', '/api/owner/settings');
  assert.equal(boot.status, 200);
  assert.equal(boot.body.data.settings['Shop Name'], 'Sher Hardware');

  const save = await invoke('POST', '/api/owner/settings', {
    'Shop Name': 'Sher Hardware Ltd',
    'Tax Percent': '5',
    'POS Show Purchase Price': 'true',
  });
  assert.equal(save.status, 200);
  assert.equal(db.store.get('Shop Name'), 'Sher Hardware Ltd');
  assert.equal(db.store.get('Tax Percent'), '5');

  const badSave = await invoke('POST', '/api/owner/settings', { 'Shop Name': '   ' });
  assert.equal(badSave.status, 400);

  // Tiny 1x1 PNG base64
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const up = await invoke('POST', '/api/owner/settings/invoice-logo', { base64: pngB64, mimeType: 'image/png' });
  assert.equal(up.status, 200);
  assert.match(up.body.data.dataUri, /^data:image\/png;base64,/);

  const badUp = await invoke('POST', '/api/owner/settings/invoice-logo', { base64: pngB64, mimeType: 'image/svg+xml' });
  assert.equal(badUp.status, 400);

  const ivBoot = await invoke('GET', '/api/owner/settings/invoice-design');
  assert.equal(ivBoot.status, 200);
  assert.equal(ivBoot.body.data.logoDataUri, up.body.data.dataUri);
  assert.equal(ivBoot.body.data.settings['Invoice Logo Data URI'], undefined);

  const rm = await invoke('POST', '/api/owner/settings/invoice-logo/remove', {});
  assert.equal(rm.status, 200);
  assert.equal(db.store.get('Invoice Logo Data URI'), '');
});

test('settings writes return 403 when Shop write grant is denied', async () => {
  const { invoke } = createHarness({ enabled: true, authed: true, allowed: false });
  const res = await invoke('POST', '/api/owner/settings', { 'Shop Name': 'Denied Shop' });
  assert.equal(res.status, 403);
});

test('Owner Worker registers settings routes and frontend gates all 5 RPCs on session.settingsEnabled', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerSettingsRoutes/);
  assert.match(worker, /settingsEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerSettingsEnabled/);
  for (const rpc of [
    'getSettingsBootstrap', 'updateSettings', 'getInvoiceDesignBootstrap',
    'uploadInvoiceLogo', 'removeInvoiceLogo',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
