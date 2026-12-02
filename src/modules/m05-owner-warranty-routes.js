/**
 * M05/M07 Owner Warranty Case Management & Serial/IMEI Unit Tracking HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import {
  createOwnerWarrantyCase,
  readOwnerWarrantyBootstrap,
  registerOwnerProductSerials,
  updateOwnerSerialStatus,
  updateOwnerWarrantyCaseStatus,
} from '../db/m03-owner-warranty-serials.js';

export function registerOwnerWarrantyRoutes(
  app,
  { protectLogin, limitBody, currentOwnerContext } = {},
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function' ||
      typeof protectLogin !== 'function' || typeof limitBody !== 'function' ||
      typeof currentOwnerContext !== 'function') {
    throw new TypeError('Trusted M03 Warranty route integration required');
  }

  const enabled = c =>
    (c.env?.OWNER_WARRANTY_ENABLED === 'true' || c.env?.OWNER_PRODUCTS_MASTER_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = c => c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = c => c.json({ success: false, message: 'Warranty access denied.' }, 403);
  const unavailable = (c, msg) => c.json({ success: false, message: msg }, 503);

  async function readJson(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch {
      return null;
    }
  }

  app.get('/api/owner/warranty/bootstrap', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try {
      const data = await readOwnerWarrantyBootstrap(ctx.scope.shopDb);
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Warranty records unavailable.');
    }
  });

  app.post('/api/owner/warranty/list', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const data = await readOwnerWarrantyBootstrap(ctx.scope.shopDb, {
        statusFilter: typeof body.statusFilter === 'string' ? body.statusFilter : 'ALL',
        limit: Number.isSafeInteger(body.limit) ? body.limit : 200,
      });
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Warranty records unavailable.');
    }
  });

  app.post('/api/owner/warranty/cases', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await createOwnerWarrantyCase(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      });
      if (res.status === 'created') return c.json({ success: true, data: { caseId: res.caseId } }, 201);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Could not create warranty case.');
    } catch {
      return unavailable(c, 'Could not create warranty case.');
    }
  });

  app.post('/api/owner/warranty/cases/status', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerWarrantyCaseStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      });
      if (res.status === 'updated') {
        return c.json({ success: true, data: { caseId: res.caseId, status: res.caseStatus } }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message || 'Warranty case not found.' }, 404);
      return unavailable(c, 'Could not update warranty case.');
    } catch {
      return unavailable(c, 'Could not update warranty case.');
    }
  });

  app.post('/api/owner/serials/register', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await registerOwnerProductSerials(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      });
      if (res.status === 'created') {
        return c.json({ success: true, data: { count: res.count, serials: res.serials } }, 201);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not register product serials.');
    } catch {
      return unavailable(c, 'Could not register product serials.');
    }
  });

  app.post('/api/owner/serials/status', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerSerialStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      });
      if (res.status === 'updated') return c.json({ success: true, data: res.data }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      return unavailable(c, 'Could not update serial status.');
    } catch {
      return unavailable(c, 'Could not update serial status.');
    }
  });
}
