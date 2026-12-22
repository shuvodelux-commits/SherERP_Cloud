/**
 * M04/M08 (M13-W4 TypeScript): Owner Staff Users, Roles & Vendors HTTP installer.
 * Flag-OFF by default (OWNER_STAFF_VENDORS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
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
} from '../db/m03-owner-staff-vendors.ts';
import { registerOwnerStaffAuthRoutes } from './m04-owner-staff-auth-routes.ts';

interface StaffVendorsWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly id?: string;
  readonly name?: string;
  readonly mobile?: string;
  readonly role?: string;
  readonly itemStatus?: string;
  readonly entryId?: string;
  readonly amount?: number;
}

type VendorActionSpec = readonly [path: string, entryType: string, errMsg: string];

export function registerOwnerStaffVendorsRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_STAFF_VENDORS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner Staff/Vendor write access denied.' }, 403);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body: unknown = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  function mapRes(
    c: HonoRouteContextLike,
    res: StaffVendorsWriteResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (res.status && ['created', 'updated', 'deleted'].includes(res.status)) {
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
  app.get('/api/owner/roles', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerRolesBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Roles unavailable.');
    }
  });

  app.post('/api/owner/roles', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerRole(ctx.scope, { token: ctx.token, payload: body })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, name: res.name }, 'Role create unavailable.');
    } catch {
      return unavailable(c, 'Role create unavailable.');
    }
  });

  app.post('/api/owner/roles/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerRole(ctx.scope, {
        token: ctx.token,
        roleId: body.roleId,
        payload: body.payload,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id }, 'Role update unavailable.');
    } catch {
      return unavailable(c, 'Role update unavailable.');
    }
  });

  app.post('/api/owner/roles/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerRoleStatus(ctx.scope, {
        token: ctx.token,
        roleId: body.roleId,
        status: body.status,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Role status unavailable.');
    } catch {
      return unavailable(c, 'Role status unavailable.');
    }
  });

  app.post('/api/owner/roles/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerRole(ctx.scope, {
        token: ctx.token,
        roleId: body.roleId,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, deleted: true }, 'Role delete unavailable.');
    } catch {
      return unavailable(c, 'Role delete unavailable.');
    }
  });

  // Users (6)
  app.get('/api/owner/users', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerUsersBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Users unavailable.');
    }
  });

  app.post('/api/owner/users', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await createOwnerUser(ctx.scope, { token: ctx.token, payload: body })) as StaffVendorsWriteResult;
      return mapRes(
        c,
        res,
        { id: res.id, name: res.name, mobile: res.mobile, role: res.role },
        'User create unavailable.',
      );
    } catch {
      return unavailable(c, 'User create unavailable.');
    }
  });

  app.post('/api/owner/users/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerUser(ctx.scope, {
        token: ctx.token,
        userId: body.userId,
        payload: body.payload,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id }, 'User update unavailable.');
    } catch {
      return unavailable(c, 'User update unavailable.');
    }
  });

  app.post('/api/owner/users/reset-password', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await resetOwnerUserPassword(ctx.scope, {
        token: ctx.token,
        userId: body.userId,
        password: body.password,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, reset: true }, 'Password reset unavailable.');
    } catch {
      return unavailable(c, 'Password reset unavailable.');
    }
  });

  app.post('/api/owner/users/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerUserStatus(ctx.scope, {
        token: ctx.token,
        userId: body.userId,
        status: body.status,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'User status unavailable.');
    } catch {
      return unavailable(c, 'User status unavailable.');
    }
  });

  app.post('/api/owner/users/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerUser(ctx.scope, {
        token: ctx.token,
        userId: body.userId,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, deleted: true }, 'User delete unavailable.');
    } catch {
      return unavailable(c, 'User delete unavailable.');
    }
  });

  // Vendors (10)
  app.get('/api/owner/vendors', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      return c.json({ success: true, data: await readOwnerVendorsBootstrap(ctx.scope.shopDb) });
    } catch {
      return unavailable(c, 'Vendors unavailable.');
    }
  });

  app.post('/api/owner/vendors', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerVendor(ctx.scope, { token: ctx.token, payload: body })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, name: res.name }, 'Vendor create unavailable.');
    } catch {
      return unavailable(c, 'Vendor create unavailable.');
    }
  });

  app.post('/api/owner/vendors/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerVendor(ctx.scope, {
        token: ctx.token,
        vendorId: body.vendorId,
        payload: body.payload,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id }, 'Vendor update unavailable.');
    } catch {
      return unavailable(c, 'Vendor update unavailable.');
    }
  });

  app.post('/api/owner/vendors/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerVendorStatus(ctx.scope, {
        token: ctx.token,
        vendorId: body.vendorId,
        status: body.status,
      })) as StaffVendorsWriteResult;
      return mapRes(c, res, { id: res.id, status: res.itemStatus }, 'Vendor status unavailable.');
    } catch {
      return unavailable(c, 'Vendor status unavailable.');
    }
  });

  app.get('/api/owner/vendors/:vendorId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerVendorDetail(ctx.scope.shopDb, c.req.param('vendorId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Vendor detail unavailable.');
    }
  });

  const vendorActions: readonly VendorActionSpec[] = [
    ['/api/owner/vendors/pay', 'Vendor Pay', 'Vendor payment unavailable.'],
    ['/api/owner/vendors/return-products', 'Vendor Return', 'Vendor product return unavailable.'],
    ['/api/owner/vendors/give-products', 'Vendor Issue', 'Vendor product issue unavailable.'],
    ['/api/owner/vendors/receive-payment', 'Vendor Receipt', 'Vendor payment receipt unavailable.'],
    ['/api/owner/vendors/receive-products', 'Vendor Return Received', 'Vendor product receipt unavailable.'],
  ];

  for (const [path, entryType, errMsg] of vendorActions) {
    app.post(path, protectLogin, limitBody, async (c) => {
      if (!enabled(c)) return c.notFound();
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
      const body = await readJson(c);
      if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
      try {
        const res = (await recordOwnerVendorEntry(ctx.scope, {
          ...body,
          token: ctx.token,
          ownerSubject: ctx.ownerSubject,
          entryType,
        } as never)) as StaffVendorsWriteResult;
        return mapRes(c, res, { entryId: res.entryId, amount: res.amount }, errMsg);
      } catch {
        return unavailable(c, errMsg);
      }
    });
  }

  // Business-scoped Staff invitation, activation, login, session & logout (#867)
  registerOwnerStaffAuthRoutes(app, { protectLogin, limitBody, currentOwnerContext });
}
