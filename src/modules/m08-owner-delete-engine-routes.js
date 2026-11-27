/**
 * M08 Owner DeleteEngine HTTP installer (all 20 legacy edit/correction RPCs).
 * Flag-OFF by default (OWNER_DELETE_ENGINE_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import {
  EDITABLE_KINDS,
  readOwnerRecordForEdit,
  updateOwnerEditableRecord,
} from '../db/m03-owner-delete-engine.js';

export function registerOwnerDeleteEngineRoutes(
  app,
  { protectLogin, limitBody, currentOwnerContext } = {}
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function' ||
      typeof protectLogin !== 'function' || typeof limitBody !== 'function' ||
      typeof currentOwnerContext !== 'function') {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = c => c.env?.OWNER_DELETE_ENGINE_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = c => c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = c => c.json({ success: false, message: 'Owner edit-engine access denied.' }, 403);
  const unavailable = (c, msg) => c.json({ success: false, message: msg }, 503);

  async function readJson(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return null;
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch { return null; }
  }

  app.get('/api/owner/edit-engine/:kind/:recordId', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    const kind = c.req.param('kind');
    if (!EDITABLE_KINDS.has(kind)) return c.notFound();
    try {
      const data = await readOwnerRecordForEdit(ctx.scope.shopDb, kind, c.req.param('recordId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Editable record unavailable.');
    }
  });

  app.post('/api/owner/edit-engine/:kind/update', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const kind = c.req.param('kind');
    if (!EDITABLE_KINDS.has(kind)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerEditableRecord(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        kind,
        recordId: body.recordId,
        payload: body.payload,
      });
      if (res.status === 'updated') return c.json({ success: true, data: { kind: res.kind, recordId: res.recordId, auditId: res.auditId } });
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Record update unavailable.');
    } catch { return unavailable(c, 'Record update unavailable.'); }
  });
}
