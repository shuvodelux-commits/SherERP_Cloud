/**
 * M04/M08 Owner Staff Users, Roles & Vendors HTTP installer.
 * Flag-OFF by default (OWNER_STAFF_VENDORS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import {
  readOwnerRolesBootstrap,
  addOwnerRole,
  updateOwnerRole,
  setOwnerRoleStatus,
  deleteOwnerRole,
  readOwnerUsersBootstrap,
  createOwnerUser,
  updateOwnerUser,
  resetOwnerUserPassword,
  setOwnerUserStatus,
  deleteOwnerUser,
  readOwnerVendorsBootstrap,
  addOwnerVendor,
  updateOwnerVendor,
  setOwnerVendorStatus,
  readOwnerVendorDetail,
  recordOwnerVendorEntry,
} from '../db/m03-owner-staff-vendors.js';
import { registerOwnerStaffAuthRoutes } from './m04-owner-staff-auth-routes.js';

export function registerOwnerStaffVendorsRoutes(
  app,
  { protectLogin, limitBody, currentOwnerContext } = {}
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function' ||
      typeof protectLogin !== 'function' || typeof limitBody !== 'function' ||
      typeof currentOwnerContext !== 'function') {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = c => c.env?.OWNER_STAFF_VENDORS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = c => c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = c => c.json({ success: false, message: 'Owner Staff/Vendor write access denied.' }, 403);
  const unavailable = (c, msg) => c.json({ success: false, message: msg }, 503);

  async function readJson(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return null;
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch { return null; }
  }

  function mapRes(c, res, okData, errMsg) {
    if (['created', 'updated', 'deleted'].includes(res.status)) {
      return c.json({ success: true, data: okData }, res.status === 'created' ? 201 : 200);
    }
    if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found.' }, 404);
    if (res.status === 'session-required' || res.status === 'insufficient-drawer' || res.status === 'conflict') {
      return c.json({ success: false, code: res.status, message: res.message || 'Conflict.' }, 409);
    }
    return unavailable(c, errMsg);
  }

  // Roles (5)
  app.get('/api/owner/roles', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try { return c.json({ success: true, data: await readOwnerRolesBootstrap(ctx.scope.shopDb) }); }
    catch { return unavailable(c, 'Roles unavailable.'); }
  });

  app.post('/api/owner/roles', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await addOwnerRole(ctx.scope, { token: ctx.token, payload: body });
      return mapRes(c, res, { id: res.id, name: res.name }, 'Role create unavailable.');
    } catch { return unavailable(c, 'Role create unavailable.'); }
  });

  app.post('/api/owner/roles/update', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerRole(ctx.scope, { token: ctx.token, roleId: body.roleId, payload: body.payload });
      return mapRes(c, res, { id: res.id }, 'Role update unavailable.');
    } catch { return unavailable(c, 'Role update unavailable.'); }
  });

  app.post('/api/owner/roles/status', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await setOwnerRoleStatus(ctx.scope, { token: ctx.token, roleId: body.roleId, status: body.status });
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Role status unavailable.');
    } catch { return unavailable(c, 'Role status unavailable.'); }
  });

  app.post('/api/owner/roles/delete', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await deleteOwnerRole(ctx.scope, { token: ctx.token, roleId: body.roleId });
      return mapRes(c, res, { id: res.id, deleted: true }, 'Role delete unavailable.');
    } catch { return unavailable(c, 'Role delete unavailable.'); }
  });

  // Users (6)
  app.get('/api/owner/users', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try { return c.json({ success: true, data: await readOwnerUsersBootstrap(ctx.scope.shopDb) }); }
    catch { return unavailable(c, 'Users unavailable.'); }
  });

  app.post('/api/owner/users', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await createOwnerUser(ctx.scope, { token: ctx.token, payload: body });
      return mapRes(c, res, { id: res.id, name: res.name, mobile: res.mobile, role: res.role }, 'User create unavailable.');
    } catch { return unavailable(c, 'User create unavailable.'); }
  });

  app.post('/api/owner/users/update', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerUser(ctx.scope, { token: ctx.token, userId: body.userId, payload: body.payload });
      return mapRes(c, res, { id: res.id }, 'User update unavailable.');
    } catch { return unavailable(c, 'User update unavailable.'); }
  });

  app.post('/api/owner/users/reset-password', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await resetOwnerUserPassword(ctx.scope, { token: ctx.token, userId: body.userId, password: body.password });
      return mapRes(c, res, { id: res.id, reset: true }, 'Password reset unavailable.');
    } catch { return unavailable(c, 'Password reset unavailable.'); }
  });

  app.post('/api/owner/users/status', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await setOwnerUserStatus(ctx.scope, { token: ctx.token, userId: body.userId, status: body.status });
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'User status unavailable.');
    } catch { return unavailable(c, 'User status unavailable.'); }
  });

  app.post('/api/owner/users/delete', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await deleteOwnerUser(ctx.scope, { token: ctx.token, userId: body.userId });
      return mapRes(c, res, { id: res.id, deleted: true }, 'User delete unavailable.');
    } catch { return unavailable(c, 'User delete unavailable.'); }
  });

  // Vendors (10)
  app.get('/api/owner/vendors', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try { return c.json({ success: true, data: await readOwnerVendorsBootstrap(ctx.scope.shopDb) }); }
    catch { return unavailable(c, 'Vendors unavailable.'); }
  });

  app.post('/api/owner/vendors', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await addOwnerVendor(ctx.scope, { token: ctx.token, payload: body });
      return mapRes(c, res, { id: res.id, name: res.name }, 'Vendor create unavailable.');
    } catch { return unavailable(c, 'Vendor create unavailable.'); }
  });

  app.post('/api/owner/vendors/update', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerVendor(ctx.scope, { token: ctx.token, vendorId: body.vendorId, payload: body.payload });
      return mapRes(c, res, { id: res.id }, 'Vendor update unavailable.');
    } catch { return unavailable(c, 'Vendor update unavailable.'); }
  });

  app.post('/api/owner/vendors/status', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await setOwnerVendorStatus(ctx.scope, { token: ctx.token, vendorId: body.vendorId, status: body.status });
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Vendor status unavailable.');
    } catch { return unavailable(c, 'Vendor status unavailable.'); }
  });

  app.get('/api/owner/vendors/:vendorId', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try {
      const data = await readOwnerVendorDetail(ctx.scope.shopDb, c.req.param('vendorId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Vendor detail unavailable.');
    }
  });

  const vendorActions = [
    ['/api/owner/vendors/pay', 'Vendor Pay', 'Vendor payment unavailable.'],
    ['/api/owner/vendors/return-products', 'Vendor Return', 'Vendor product return unavailable.'],
    ['/api/owner/vendors/give-products', 'Vendor Issue', 'Vendor product issue unavailable.'],
    ['/api/owner/vendors/receive-payment', 'Vendor Receipt', 'Vendor payment receipt unavailable.'],
    ['/api/owner/vendors/receive-products', 'Vendor Return Received', 'Vendor product receipt unavailable.'],
  ];

  for (const [path, entryType, errMsg] of vendorActions) {
    app.post(path, protectLogin, limitBody, async c => {
      if (!enabled(c)) return c.notFound();
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.token) return unauth(c);
      const body = await readJson(c);
      if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
      try {
        const res = await recordOwnerVendorEntry(ctx.scope, {
          ...body, token: ctx.token, ownerSubject: ctx.ownerSubject, entryType,
        });
        return mapRes(c, res, { entryId: res.entryId, amount: res.amount }, errMsg);
      } catch { return unavailable(c, errMsg); }
    });
  }

  // Business-scoped Staff invitation, activation, login, session & logout (#867)
  registerOwnerStaffAuthRoutes(app, { protectLogin, limitBody, currentOwnerContext });
}
