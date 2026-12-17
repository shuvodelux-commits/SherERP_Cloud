/**
 * M09 Owner Settings & Invoice Design HTTP installer.
 * Flag-OFF by default (OWNER_SETTINGS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 * Reuses M03 protectLogin, body limits, and verified Owner Shop scope.
 */
import { readShopEntitlementsFromControlDb } from '../auth/platform-shop-entitlements.js';
import {
  readOwnerSettingsBootstrap,
  readOwnerInvoiceDesignBootstrap,
  updateOwnerSettings,
  uploadOwnerInvoiceLogo,
  removeOwnerInvoiceLogo,
  normalizeHisabiqInvoiceDesignV2,
  isPremiumHisabiqInvoiceDesign,
  saveOwnerInvoiceDesignV2,
  saveOwnerDashboardLayoutV1,
  saveOwnerBusinessProfileV1,
} from '../db/m03-owner-settings.js';
import { registerOwnerSmsRoutes } from './m09-owner-sms-routes.js';

export function registerOwnerSettingsRoutes(
  app,
  { protectLogin, limitBody, limitLogoBody, currentOwnerContext } = {}
) {
  if (typeof app?.get !== 'function' || typeof app?.post !== 'function' ||
      typeof protectLogin !== 'function' || typeof limitBody !== 'function' ||
      typeof limitLogoBody !== 'function' || typeof currentOwnerContext !== 'function') {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = c => c.env?.OWNER_SETTINGS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const denied = c => c.json({ success: false, message: 'Owner settings access denied.' }, 403);
  const unauth = c => c.json({ success: false, message: 'Owner session required.' }, 401);
  const unavailable = (c, msg) => c.json({ success: false, message: msg }, 503);

  async function readJsonBody(c) {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return null;
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
    } catch { return null; }
  }

  app.get('/api/owner/settings', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try {
      const data = await readOwnerSettingsBootstrap(ctx.scope.shopDb);
      return c.json({ success: true, data });
    } catch { return unavailable(c, 'Settings unavailable.'); }
  });

  app.post('/api/owner/settings', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const payload = await readJsonBody(c);
    if (!payload) return c.json({ success: false, message: 'Invalid settings JSON.' }, 400);
    try {
      const result = await updateOwnerSettings(ctx.scope, { token: ctx.token, payload });
      if (result.status === 'saved') return c.json({ success: true, data: 'Settings saved.' });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Settings save unavailable.');
    } catch { return unavailable(c, 'Settings save unavailable.'); }
  });

  app.get('/api/owner/settings/invoice-design', protectLogin, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    try {
      const data = await readOwnerInvoiceDesignBootstrap(ctx.scope.shopDb);
      const ent = await readShopEntitlementsFromControlDb(c.env?.CONTROL_DB, ctx.scope?.shopId);
      const payload = ent.tableReady
        ? { ...data, entitlements: { premiumInvoiceUnlocked: ent.premiumInvoiceUnlocked, grantType: ent.grantType, expiresAtMs: ent.expiresAtMs } }
        : data;
      return c.json({ success: true, data: payload });
    } catch { return unavailable(c, 'Invoice design unavailable.'); }
  });

  app.post('/api/owner/settings/invoice-design', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid invoice design JSON.' }, 400);
    const checked = normalizeHisabiqInvoiceDesignV2(input.design ?? input);
    if (!checked.ok) return c.json({ success: false, message: checked.message }, 400);
    if (isPremiumHisabiqInvoiceDesign(checked.value) && c.env?.CONTROL_DB) {
      const ent = await readShopEntitlementsFromControlDb(c.env.CONTROL_DB, ctx.scope?.shopId);
      if (ent.tableReady && !ent.premiumInvoiceUnlocked) {
        return c.json({
          success: false,
          message: 'Premium invoice designs, custom colors, and Business Pad require a permission grant from SaaS Control Center.',
        }, 403);
      }
    }
    try {
      const result = await saveOwnerInvoiceDesignV2(ctx.scope, { token: ctx.token, design: checked.value });
      if (result.status === 'saved') return c.json({ success: true, data: { design: result.design } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Invoice design save unavailable.');
    } catch { return unavailable(c, 'Invoice design save unavailable.'); }
  });

  app.post('/api/owner/settings/dashboard-layout', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid dashboard layout JSON.' }, 400);
    try {
      const result = await saveOwnerDashboardLayoutV1(ctx.scope, {
        token: ctx.token,
        layout: input.layout,
      });
      if (result.status === 'saved') return c.json({ success: true, data: { layout: result.layout } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Dashboard layout save unavailable.');
    } catch { return unavailable(c, 'Dashboard layout save unavailable.'); }
  });

  app.post('/api/owner/settings/business-profile', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid business profile JSON.' }, 400);
    try {
      const result = await saveOwnerBusinessProfileV1(ctx.scope, {
        token: ctx.token,
        profile: input.profile ?? input,
      });
      if (result.status === 'saved') return c.json({ success: true, data: { profile: result.profile } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Business profile save unavailable.');
    } catch { return unavailable(c, 'Business profile save unavailable.'); }
  });

  app.post('/api/owner/settings/invoice-logo', protectLogin, limitLogoBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid logo JSON.' }, 400);
    try {
      const result = await uploadOwnerInvoiceLogo(ctx.scope, {
        token: ctx.token,
        base64: input.base64,
        mimeType: input.mimeType,
      });
      if (result.status === 'saved') return c.json({ success: true, data: { dataUri: result.dataUri } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Logo upload unavailable.');
    } catch { return unavailable(c, 'Logo upload unavailable.'); }
  });

  app.post('/api/owner/settings/invoice-logo/remove', protectLogin, limitBody, async c => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    try {
      const result = await removeOwnerInvoiceLogo(ctx.scope, { token: ctx.token });
      if (result.status === 'removed') return c.json({ success: true, data: { removed: true } });
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Logo removal unavailable.');
    } catch { return unavailable(c, 'Logo removal unavailable.'); }
  });

  // SMS Alerts, Templates & Outbox Log routes (shares OWNER_SETTINGS_ENABLED + OWNER_WRITE_GRANTS_ENABLED gate)
  registerOwnerSmsRoutes(app, { protectLogin, limitBody, currentOwnerContext });
}
