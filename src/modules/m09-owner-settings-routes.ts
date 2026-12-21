/**
 * M09 (M13-W3b TypeScript): Owner Settings & Invoice Design HTTP installer.
 * Flag-OFF by default (OWNER_SETTINGS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 * Reuses M03 protectLogin, body limits, and verified Owner Shop scope.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import { readShopEntitlementsFromControlDb } from '../auth/platform-shop-entitlements.ts';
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
import { registerOwnerSmsRoutes } from './m09-owner-sms-routes.ts';

interface ShopEntitlementsLike {
  readonly tableReady?: boolean;
  readonly premiumInvoiceUnlocked?: boolean;
  readonly grantType?: unknown;
  readonly expiresAtMs?: unknown;
}

interface SettingsWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly design?: unknown;
  readonly layout?: unknown;
  readonly profile?: unknown;
  readonly dataUri?: string;
}

interface NormalizedDesignResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly value?: unknown;
}

export function registerOwnerSettingsRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, limitLogoBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof limitLogoBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_SETTINGS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner settings access denied.' }, 403);
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

  async function readJsonBody(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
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

  app.get('/api/owner/settings', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerSettingsBootstrap(ctx.scope.shopDb);
      return c.json({ success: true, data });
    } catch {
      return unavailable(c, 'Settings unavailable.');
    }
  });

  app.post('/api/owner/settings', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const payload = await readJsonBody(c);
    if (!payload) return c.json({ success: false, message: 'Invalid settings JSON.' }, 400);
    try {
      const result = (await updateOwnerSettings(ctx.scope, { token: ctx.token, payload })) as SettingsWriteResult;
      if (result.status === 'saved') return c.json({ success: true, data: 'Settings saved.' });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Settings save unavailable.');
    } catch {
      return unavailable(c, 'Settings save unavailable.');
    }
  });

  app.get('/api/owner/settings/invoice-design', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = (await readOwnerInvoiceDesignBootstrap(ctx.scope.shopDb)) as Record<string, unknown>;
      const ent = (await readShopEntitlementsFromControlDb(
        c.env?.CONTROL_DB,
        ctx.scope?.shopId,
      )) as ShopEntitlementsLike;
      const payload = ent.tableReady
        ? {
            ...data,
            entitlements: {
              premiumInvoiceUnlocked: ent.premiumInvoiceUnlocked,
              grantType: ent.grantType,
              expiresAtMs: ent.expiresAtMs,
            },
          }
        : data;
      return c.json({ success: true, data: payload });
    } catch {
      return unavailable(c, 'Invoice design unavailable.');
    }
  });

  app.post('/api/owner/settings/invoice-design', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid invoice design JSON.' }, 400);
    const checked = normalizeHisabiqInvoiceDesignV2(input.design ?? input) as NormalizedDesignResult;
    if (!checked.ok) return c.json({ success: false, message: checked.message }, 400);
    if (isPremiumHisabiqInvoiceDesign(checked.value) && c.env?.CONTROL_DB) {
      const ent = (await readShopEntitlementsFromControlDb(
        c.env.CONTROL_DB,
        ctx.scope?.shopId,
      )) as ShopEntitlementsLike;
      if (ent.tableReady && !ent.premiumInvoiceUnlocked) {
        return c.json({
          success: false,
          message: 'Premium invoice designs, custom colors, and Business Pad require a permission grant from SaaS Control Center.',
        }, 403);
      }
    }
    try {
      const result = (await saveOwnerInvoiceDesignV2(ctx.scope, {
        token: ctx.token,
        design: checked.value,
      })) as SettingsWriteResult;
      if (result.status === 'saved') return c.json({ success: true, data: { design: result.design } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Invoice design save unavailable.');
    } catch {
      return unavailable(c, 'Invoice design save unavailable.');
    }
  });

  app.post('/api/owner/settings/dashboard-layout', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid dashboard layout JSON.' }, 400);
    try {
      const result = (await saveOwnerDashboardLayoutV1(ctx.scope, {
        token: ctx.token,
        layout: input.layout,
      })) as SettingsWriteResult;
      if (result.status === 'saved') return c.json({ success: true, data: { layout: result.layout } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Dashboard layout save unavailable.');
    } catch {
      return unavailable(c, 'Dashboard layout save unavailable.');
    }
  });

  app.post('/api/owner/settings/business-profile', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid business profile JSON.' }, 400);
    try {
      const result = (await saveOwnerBusinessProfileV1(ctx.scope, {
        token: ctx.token,
        profile: input.profile ?? input,
      })) as SettingsWriteResult;
      if (result.status === 'saved') return c.json({ success: true, data: { profile: result.profile } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Business profile save unavailable.');
    } catch {
      return unavailable(c, 'Business profile save unavailable.');
    }
  });

  app.post('/api/owner/settings/invoice-logo', protectLogin, limitLogoBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid logo JSON.' }, 400);
    try {
      const result = (await uploadOwnerInvoiceLogo(ctx.scope, {
        token: ctx.token,
        base64: input.base64,
        mimeType: input.mimeType,
      })) as SettingsWriteResult;
      if (result.status === 'saved') return c.json({ success: true, data: { dataUri: result.dataUri } });
      if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Logo upload unavailable.');
    } catch {
      return unavailable(c, 'Logo upload unavailable.');
    }
  });

  app.post('/api/owner/settings/invoice-logo/remove', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    try {
      const result = (await removeOwnerInvoiceLogo(ctx.scope, { token: ctx.token })) as SettingsWriteResult;
      if (result.status === 'removed') return c.json({ success: true, data: { removed: true } });
      if (result.status === 'denied') return denied(c);
      return unavailable(c, 'Logo removal unavailable.');
    } catch {
      return unavailable(c, 'Logo removal unavailable.');
    }
  });

  // SMS Alerts, Templates & Outbox Log routes (shares OWNER_SETTINGS_ENABLED + OWNER_WRITE_GRANTS_ENABLED gate)
  registerOwnerSmsRoutes(app, { protectLogin, limitBody, currentOwnerContext });
}
