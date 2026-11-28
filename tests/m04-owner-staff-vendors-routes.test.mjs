import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerOwnerStaffVendorsRoutes } from '../src/modules/m04-owner-staff-vendors-routes.js';

function createSvDb({ allowed = true } = {}) {
  const roles = new Map();
  const users = new Map([
    ['USR-000001', { user_id: 'USR-000001', full_name: 'Owner Admin', mobile: '01700000000', role_name: 'Administrator', status: 'Active' }],
  ]);
  const vendors = new Map();
  const vendorLedger = [];
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) return { ok: 1 };
              if (sql.includes('FROM owner_vendors WHERE vendor_id=?')) return vendors.get(args[0]) || null;
              return null;
            },
            async all() {
              if (sql.includes('FROM owner_vendor_ledger')) return { success: true, results: vendorLedger.filter(e => e.vendor_id === args[0]) };
              return { success: true, results: [] };
            },
            _sql: sql,
            _args: args,
          };
        },
        async all() {
          if (sql.includes('FROM owner_staff_roles')) return { success: true, results: Array.from(roles.values()) };
          if (sql.includes('FROM owner_staff_users')) return { success: true, results: Array.from(users.values()) };
          if (sql.includes('FROM owner_vendors')) return { success: true, results: Array.from(vendors.values()) };
          return { success: true, results: [] };
        },
      };
    },
    async batch(statements) {
      return statements.map(stmt => {
        if (stmt._sql.includes('AS allowed')) return { success: true, results: [{ allowed: allowed ? 1 : 0 }] };
        if (!allowed) return { success: true, results: [] };
        if (stmt._sql.includes('INSERT INTO owner_staff_roles')) {
          const [role_id, role_name, permissions_json] = stmt._args;
          roles.set(role_id, { role_id, role_name, permissions_json, status: 'Active' });
          return { success: true, results: [{ role_id }] };
        }
        if (stmt._sql.includes('DELETE FROM owner_staff_roles')) {
          const id = stmt._args[0];
          if (!roles.has(id)) return { success: true, results: [] };
          roles.delete(id);
          return { success: true, results: [{ role_id: id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_staff_users')) {
          const [user_id, full_name, mobile, role_name] = stmt._args;
          users.set(user_id, { user_id, full_name, mobile, role_name, status: 'Active' });
          return { success: true, results: [{ user_id }] };
        }
        if (stmt._sql.includes('DELETE FROM owner_staff_users')) {
          const id = stmt._args[0];
          const u = users.get(id);
          const activeAdmins = Array.from(users.values()).filter(x => x.role_name === 'Administrator' && x.status === 'Active').length;
          if (!u || (u.role_name === 'Administrator' && activeAdmins <= 1)) return { success: true, results: [] };
          users.delete(id);
          return { success: true, results: [{ user_id: id }] };
        }
        if (stmt._sql.includes('UPDATE owner_staff_users SET status=?')) {
          const [st, _now, id] = stmt._args;
          const u = users.get(id);
          const activeAdmins = Array.from(users.values()).filter(x => x.role_name === 'Administrator' && x.status === 'Active').length;
          if (!u || (st === 'Inactive' && u.role_name === 'Administrator' && activeAdmins <= 1)) return { success: true, results: [] };
          u.status = st;
          return { success: true, results: [{ user_id: id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_vendors')) {
          const [vendor_id, vendor_name, phone, address, notes] = stmt._args;
          vendors.set(vendor_id, { vendor_id, vendor_name, phone, address, notes, payable_paisa: 0, receivable_paisa: 0, status: 'Active' });
          return { success: true, results: [{ vendor_id }] };
        }
        if (stmt._sql.includes('INSERT INTO owner_vendor_ledger')) {
          const entry_id = stmt._args[0];
          const entry_date = stmt._args[1];
          const entry_type = stmt._args[2];
          const amount_paisa = stmt._args[3];
          const isBank = stmt._sql.includes("'Bank'");
          const isCash = stmt._sql.includes("'Cash'");
          const payment_method = isBank ? 'Bank' : (isCash ? 'Cash' : '');
          const items_json = (isBank || isCash) ? '[]' : stmt._args[4];
          const notes_text = isBank ? stmt._args[5] : (isCash ? stmt._args[4] : stmt._args[5]);
          const vendor_id = stmt._args.find(a => typeof a === 'string' && a.startsWith('VND-'));
          if (!vendor_id || !vendors.has(vendor_id)) return { success: true, results: [] };
          vendorLedger.push({ entry_id, vendor_id, entry_date, entry_type, amount_paisa, payment_method, items_json, notes_text });
          return { success: true, results: [{ entry_id }] };
        }
        return { success: true, results: [{ ok: 1 }] };
      });
    },
  };
}

function createHarness({ enabled = true, authed = true, allowed = true } = {}) {
  const routes = new Map();
  const app = {
    get(path, ...handlers) { routes.set('GET ' + path, handlers); },
    post(path, ...handlers) { routes.set('POST ' + path, handlers); },
  };
  const db = createSvDb({ allowed });
  const env = enabled
    ? { OWNER_STAFF_VENDORS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' }
    : {};
  const protectLogin = async (c, next) => { c.env = env; return next(); };
  const limitBody = async (_c, next) => next();
  const currentOwnerContext = async () => authed
    ? { token: '2'.repeat(64), ownerSubject: 'owner-1', scope: { shopId: 'SHP-1', databaseId: 'DB-1', databaseMarker: 'MK-1', shopDb: db } }
    : null;
  registerOwnerStaffVendorsRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  return async function invoke(method, path, body = undefined, params = {}) {
    const handlers = routes.get(method + ' ' + path);
    assert.ok(handlers, 'Route not registered: ' + method + ' ' + path);
    const c = {
      env,
      req: {
        header(name) {
          return name.toLowerCase() === 'content-type' && body !== undefined ? 'application/json' : undefined;
        },
        param(name) { return params[name]; },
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
}

test('staff and vendor routes fail closed with 404 when off and 401 when unauthenticated', async () => {
  const off = createHarness({ enabled: false });
  assert.equal((await off('GET', '/api/owner/users')).status, 404);
  const unauth = createHarness({ enabled: true, authed: false });
  assert.equal((await unauth('GET', '/api/owner/vendors')).status, 401);
});

test('all 21 Roles, Users, and Vendors endpoints work end-to-end and protect last Administrator', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: true });

  // Roles
  const role = await invoke('POST', '/api/owner/roles', { name: 'Cashier', permissions: { pos: { view: true, add: true } } });
  assert.equal(role.status, 201);
  const roleId = role.body.data.id;
  assert.equal((await invoke('GET', '/api/owner/roles')).status, 200);
  assert.equal((await invoke('POST', '/api/owner/roles/update', { roleId, payload: { name: 'Senior Cashier', permissions: { pos: { view: true } } } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/roles/status', { roleId, status: 'Active' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/roles/delete', { roleId })).status, 200);

  // Users + last-Administrator guard
  assert.equal((await invoke('POST', '/api/owner/users/status', { userId: 'USR-000001', status: 'Inactive' })).status, 409);
  assert.equal((await invoke('POST', '/api/owner/users/delete', { userId: 'USR-000001' })).status, 409);
  const user = await invoke('POST', '/api/owner/users', { name: 'Sajib', mobile: '01755555555', role: 'Cashier', password: 'secret123' });
  assert.equal(user.status, 201);
  const userId = user.body.data.id;
  assert.equal((await invoke('GET', '/api/owner/users')).status, 200);
  assert.equal((await invoke('POST', '/api/owner/users/update', { userId, payload: { name: 'Sajib Ahmed', mobile: '01755555555', role: 'Cashier' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/users/reset-password', { userId, password: 'newpassword1' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/users/status', { userId, status: 'Inactive' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/users/delete', { userId })).status, 200);

  // Vendors
  const vnd = await invoke('POST', '/api/owner/vendors', { name: 'Metro Hardware', phone: '01766666666' });
  assert.equal(vnd.status, 201);
  const vendorId = vnd.body.data.id;
  assert.equal((await invoke('GET', '/api/owner/vendors')).status, 200);
  assert.equal((await invoke('POST', '/api/owner/vendors/update', { vendorId, payload: { name: 'Metro Hardware BD' } })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/vendors/status', { vendorId, status: 'Active' })).status, 200);
  assert.equal((await invoke('POST', '/api/owner/vendors/pay', { vendorId, amount: '500', method: 'Cash' })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/vendors/return-products', { vendorId, items: [{ productId: 'PRD-000001', qty: 1, price: 200 }] })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/vendors/give-products', { vendorId, items: [{ productId: 'PRD-000001', qty: 2, price: 300 }] })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/vendors/receive-payment', { vendorId, amount: '400', method: 'Cash' })).status, 201);
  assert.equal((await invoke('POST', '/api/owner/vendors/receive-products', { vendorId, items: [{ productId: 'PRD-000001', qty: 1, price: 300 }] })).status, 201);
  assert.equal((await invoke('GET', '/api/owner/vendors/:vendorId', undefined, { vendorId })).status, 200);
});

test('staff/vendor writes return 403 when Shop write grant is denied', async () => {
  const invoke = createHarness({ enabled: true, authed: true, allowed: false });
  assert.equal((await invoke('POST', '/api/owner/vendors', { name: 'Denied' })).status, 403);
});

test('Owner Worker registers staff/vendor routes and frontend gates all 21 RPCs', () => {
  const worker = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(worker, /registerOwnerStaffVendorsRoutes/);
  assert.match(worker, /staffVendorsEnabled:true/);
  const builder = readFileSync(new URL('../scripts/build-owner-frontend.mjs', import.meta.url), 'utf8');
  assert.match(builder, /__ownerStaffVendorsEnabled/);
  for (const rpc of [
    'getRolesBootstrap', 'addRole', 'updateRole', 'setRoleStatus', 'deleteRole',
    'getUsersBootstrap', 'createUser', 'updateUser', 'resetPassword', 'setUserStatus', 'deleteUser',
    'getVendorsBootstrap', 'addVendor', 'updateVendor', 'setVendorStatus', 'getVendorDetail',
    'payVendor', 'returnProductsToVendor', 'giveProductsToVendor', 'receiveVendorPayment', 'receiveProductsFromVendor',
  ]) {
    assert.ok(builder.includes("'" + rpc + "'"), 'Missing frontend RPC mapping: ' + rpc);
  }
});
