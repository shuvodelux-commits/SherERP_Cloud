/**
 * M06 Owner POS Drafts, Phone Sales History & Profit Preview HTTP installer.
 * Flag-OFF by default (OWNER_POS_DRAFTS_ENABLED + OWNER_MVP_POS_CASH_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import {
  readOwnerSalesDraft,
  readOwnerSalesDraftPreview,
  saveOwnerSalesDraft,
  updateOwnerSalesDraft,
  deleteOwnerSalesDraft,
  findOwnerSalesByPhone,
  previewOwnerPosProfit,
} from '../db/m03-owner-pos-drafts.js';

export function registerOwnerPosDraftsRoutes(
  app,
  { protectLogin, limitBody, currentOwnerContext } = {}
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function' ||
      typeof protectLogin !== 'function' || typeof limitBody !== 'function' ||
      typeof currentOwnerContext !== 'function') {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = c => c.env?.OWNER_POS_DRAFTS_ENABLED === 'true' &&
    c.env?.OWNER_MVP_POS_CASH_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = c => c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = c => c.json({ success: false, message: 'Owner POS draft access denied.' }, 403);
  const unavailable = (c, msg) => c.json({ success: false, message: msg }, 503);

  async function readJson(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return null;
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch { return null; }
  }

  app.post('/api/owner/pos/drafts', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const payload = await readJson(c);
    if (!payload) return c.json({ success: false, message: 'Invalid draft JSON.' }, 400);
    try {
      const res = await saveOwnerSalesDraft(ctx.scope, {
        token: ctx.token, ownerSubject: ctx.ownerSubject, payload,
      });
      if (res.status === 'created') return c.json({ success: true, data: { draftId: res.draftId, draftNo: res.draftNo, version: res.version } }, 201);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Draft save unavailable.');
    } catch { return unavailable(c, 'Draft save unavailable.'); }
  });

  app.post('/api/owner/pos/drafts/update', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid draft update JSON.' }, 400);
    try {
      const res = await updateOwnerSalesDraft(ctx.scope, {
        token: ctx.token, draftId: body.draftId, expectedVersion: body.version, payload: body.payload,
      });
      if (res.status === 'updated') return c.json({ success: true, data: { draftId: res.draftId, draftNo: res.draftNo, version: res.version } });
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Draft update unavailable.');
    } catch { return unavailable(c, 'Draft update unavailable.'); }
  });

  app.post('/api/owner/pos/drafts/delete', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid draft delete JSON.' }, 400);
    try {
      const res = await deleteOwnerSalesDraft(ctx.scope, {
        token: ctx.token, draftId: body.draftId, expectedVersion: body.version, reason: body.reason,
      });
      if (res.status === 'deleted') return c.json({ success: true, data: { draftId: res.draftId, deleted: true } });
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Draft delete unavailable.');
    } catch { return unavailable(c, 'Draft delete unavailable.'); }
  });

  app.get('/api/owner/pos/drafts/:draftId/preview', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try {
      const data = await readOwnerSalesDraftPreview(ctx.scope.shopDb, c.req.param('draftId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Draft preview unavailable.');
    }
  });

  app.get('/api/owner/pos/drafts/:draftId', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try {
      const data = await readOwnerSalesDraft(ctx.scope.shopDb, c.req.param('draftId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Draft unavailable.');
    }
  });

  app.post('/api/owner/pos/phone-history', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid phone query JSON.' }, 400);
    try {
      const data = await findOwnerSalesByPhone(ctx.scope.shopDb, { phone: body.phone, customerId: body.customerId });
      return c.json({ success: true, data });
    } catch { return unavailable(c, 'Phone sales history unavailable.'); }
  });

  app.post('/api/owner/pos/profit-preview', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid profit preview JSON.' }, 400);
    try {
      const data = await previewOwnerPosProfit(ctx.scope.shopDb, body);
      return c.json({ success: true, data });
    } catch { return unavailable(c, 'Profit preview unavailable.'); }
  });
}
