/**
 * M09 (M13-W3b TypeScript): Owner Settings & Invoice Design HTTP installer.
 * Flag-OFF by default (OWNER_SETTINGS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 * Reuses M03 protectLogin, body limits, and verified Owner Shop scope.
 */
import type {
  D1QueryResultLike,
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  PARTY_PROFILE_PHOTO_FEATURE,
  RECEIPT_MULTI_ROLE_BALANCE_FEATURE,
  readShopEntitlementsFromControlDb,
  readShopFeatureEntitlementFromControlDb,
} from '../auth/platform-shop-entitlements.ts';
import { SHOW_MULTI_ROLE_BALANCE_SETTING_KEY } from '../db/m03-owner-party-photos.ts';
import { resolveOwnerOrStaffAuthContext } from '../db/m03-owner-sql-auth.ts';
import {
  checkShopFeatureEntitlement,
  resolveDynamicShopEntitlements,
} from './m14-subscription-guard.ts';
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
} from '../db/m03-owner-settings.ts';
import { registerOwnerSmsRoutes } from './m09-owner-sms-routes.ts';

const WAVE1_BANK_ID_RE = /^BNK-[A-Za-z0-9_-]{3,40}$/;
const WAVE1_PAYMENT_METHODS: ReadonlySet<string> = new Set([
  'Cash',
  'Bank',
  'Mobile Banking',
  'Card',
  'Cheque',
]);
const WAVE1_TRANSACTION_SETTING_KEYS: ReadonlySet<string> = new Set([
  'defaultBankId',
  'defaultMobileId',
  'enabledPaymentMethods',
  'defaultMfsFeePercent',
  'backdateDays',
  'requireCustomerForDue',
]);
const OWNER_ONLY_TRANSACTION_SETTING_KEYS: ReadonlySet<string> = new Set([
  ...WAVE1_TRANSACTION_SETTING_KEYS,
  'Require Cash Session',
  'Posting Lock Date',
  'lockDate',
]);

function parseWave1TransactionSettings(
  payload: Record<string, unknown>,
):
  | { readonly ok: true; readonly writes: Array<{ readonly key: string; readonly value: string }>; readonly rest: Record<string, unknown> }
  | { readonly ok: false; readonly message: string } {
  const writes: Array<{ readonly key: string; readonly value: string }> = [];
  const rest: Record<string, unknown> = {};

  for (const [key, raw] of Object.entries(payload)) {
    if (!WAVE1_TRANSACTION_SETTING_KEYS.has(key)) {
      rest[key] = raw;
      continue;
    }
    if (key === 'defaultBankId' || key === 'defaultMobileId') {
      const val = raw === null || raw === undefined ? '' : String(raw).trim();
      if (val !== '' && !WAVE1_BANK_ID_RE.test(val)) {
        return { ok: false, message: `"${key}" must be a valid active BNK- account ID or empty.` };
      }
      writes.push({ key, value: val });
      continue;
    }
    if (key === 'enabledPaymentMethods') {
      let arr: unknown[] | null = null;
      if (Array.isArray(raw)) {
        arr = raw;
      } else if (typeof raw === 'string') {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) arr = parsed;
        } catch {
          arr = null;
        }
      }
      if (!arr) {
        return { ok: false, message: '"enabledPaymentMethods" must be an array of payment methods.' };
      }
      const cleaned: string[] = [];
      for (const item of arr) {
        if (typeof item !== 'string' || !WAVE1_PAYMENT_METHODS.has(item.trim())) {
          return { ok: false, message: `Unsupported payment method in "enabledPaymentMethods".` };
        }
        const m = item.trim();
        if (!cleaned.includes(m)) cleaned.push(m);
      }
      if (!cleaned.includes('Cash')) {
        return { ok: false, message: '"Cash" payment method cannot be disabled.' };
      }
      writes.push({ key, value: JSON.stringify(cleaned) });
      continue;
    }
    if (key === 'defaultMfsFeePercent') {
      const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
      if (!Number.isFinite(num) || num < 0 || num > 25) {
        return { ok: false, message: '"defaultMfsFeePercent" must be a number between 0 and 25.' };
      }
      writes.push({ key, value: String(Math.round(num * 1000) / 1000) });
      continue;
    }
    if (key === 'backdateDays') {
      const num = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
      if (!Number.isInteger(num) || num < 0 || num > 3650) {
        return { ok: false, message: '"backdateDays" must be an integer between 0 and 3650.' };
      }
      writes.push({ key, value: String(num) });
      continue;
    }
    if (key === 'requireCustomerForDue') {
      const str = String(raw ?? '').trim().toLowerCase();
      if (typeof raw !== 'boolean' && !['true', 'false', '1', '0'].includes(str)) {
        return { ok: false, message: '"requireCustomerForDue" must be a boolean.' };
      }
      const norm = typeof raw === 'boolean' ? raw : str === 'true' || str === '1';
      writes.push({ key, value: norm ? 'true' : 'false' });
    }
  }
  return { ok: true, writes, rest };
}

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
      const data = (await readOwnerSettingsBootstrap(ctx.scope.shopDb)) as unknown as Record<string, unknown>;
      if (c.env?.CONTROL_DB && ctx.scope?.shopId) {
        const ent = await resolveDynamicShopEntitlements(c.env.CONTROL_DB, ctx.scope.shopId).catch(() => null);
        if (ent?.tableReady && ent.found) {
          return c.json({
            success: true,
            data: {
              ...data,
              entitlements: {
                planCode: ent.planCode,
                effectivePlanCode: ent.effectivePlanCode,
                effectiveStatus: ent.effectiveStatus,
                isTrial: ent.isTrial,
                isReadOnly: ent.isReadOnly,
                features: ent.features,
                quotas: ent.quotas,
              },
            },
          });
        }
      }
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

    const isStaffCaller =
      Boolean((ctx as { readonly isStaff?: boolean }).isStaff) ||
      Boolean((ctx.scope as { readonly isStaff?: boolean }).isStaff);
    const touchesOwnerOnlyTransactionSetting = Object.keys(payload).some((k) =>
      OWNER_ONLY_TRANSACTION_SETTING_KEYS.has(k),
    );
    if (isStaffCaller && touchesOwnerOnlyTransactionSetting) {
      return c.json(
        {
          success: false,
          code: 'OWNER_ONLY',
          message: 'Only the shop owner can modify transaction and financial policy settings.',
        },
        403,
      );
    }

    const parsedWave1 = parseWave1TransactionSettings(payload);
    if (!parsedWave1.ok) {
      return c.json({ success: false, message: parsedWave1.message }, 400);
    }

    if (c.env?.CONTROL_DB && ctx.scope.shopId) {
      const entSnap = await resolveDynamicShopEntitlements(c.env.CONTROL_DB, ctx.scope.shopId).catch(() => null);
      if (entSnap?.planQuotasTableReady && entSnap.found) {
        for (const w of parsedWave1.writes) {
          const featureKey =
            w.key === 'defaultMfsFeePercent'
              ? 'settings.mfs_fee'
              : w.key === 'backdateDays'
                ? 'settings.backdate_days'
                : null;
          if (!featureKey) continue;
          const gate = await checkShopFeatureEntitlement(c.env.CONTROL_DB, ctx.scope.shopId, featureKey);
          if (!gate.allowed) {
            return c.json(
              {
                success: false,
                code: gate.code || 'PLAN_UPGRADE_REQUIRED',
                featureKey,
                planCode: gate.planCode,
                message: gate.message,
              },
              gate.status,
            );
          }
        }
      }
    }

    if (Object.hasOwn(parsedWave1.rest, SHOW_MULTI_ROLE_BALANCE_SETTING_KEY) && c.env?.CONTROL_DB) {
      const raw = parsedWave1.rest[SHOW_MULTI_ROLE_BALANCE_SETTING_KEY];
      const wantsEnable =
        raw === true ||
        String(raw ?? '').trim().toLowerCase() === 'true' ||
        String(raw ?? '').trim() === '1';
      if (wantsEnable) {
        const ent = await readShopFeatureEntitlementFromControlDb(
          c.env.CONTROL_DB,
          ctx.scope.shopId,
          RECEIPT_MULTI_ROLE_BALANCE_FEATURE,
        );
        if (ent.tableReady && !ent.unlocked) {
          return c.json(
            {
              success: false,
              code: 'PREMIUM_PLAN_REQUIRED',
              featureKey: RECEIPT_MULTI_ROLE_BALANCE_FEATURE,
              message:
                'Multi-role balance summary on receipts is available on Premium plans (Pro/Plus) or via a SaaS Control Center feature grant.',
            },
            403,
          );
        }
      }
    }
    try {
      if (Object.keys(parsedWave1.rest).length > 0) {
        const result = (await updateOwnerSettings(ctx.scope, {
          token: ctx.token,
          payload: parsedWave1.rest,
        })) as SettingsWriteResult;
        if (result.status === 'invalid') return c.json({ success: false, message: result.message }, 400);
        if (result.status === 'denied') return denied(c);
        if (result.status !== 'saved') return unavailable(c, 'Settings save unavailable.');
      }

      if (parsedWave1.writes.length > 0) {
        const auth = await resolveOwnerOrStaffAuthContext(ctx.scope, ctx.token);
        if (!auth) return denied(c);
        const stmts = parsedWave1.writes.map((entry) =>
          auth.db
            .prepare(
              `INSERT INTO settings(key, value)
               SELECT ?, ? WHERE ${auth.sql}
               ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE ${auth.sql}`,
            )
            .bind(entry.key, entry.value, ...auth.bindings, ...auth.bindings),
        );
        stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
        const batchRes = await auth.db.batch<D1QueryResultLike<{ readonly allowed?: number }>>(stmts);
        if (batchRes.some((r) => r?.success !== true)) {
          return unavailable(c, 'Settings save unavailable.');
        }
        const gateRow = batchRes[batchRes.length - 1]?.results?.[0];
        if (gateRow?.allowed !== 1) return denied(c);
      }

      return c.json({ success: true, data: 'Settings saved.' });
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
      const [ent, photoEnt, multiRoleEnt] = await Promise.all([
        readShopEntitlementsFromControlDb(c.env?.CONTROL_DB, ctx.scope?.shopId) as Promise<ShopEntitlementsLike>,
        readShopFeatureEntitlementFromControlDb(c.env?.CONTROL_DB, ctx.scope?.shopId, PARTY_PROFILE_PHOTO_FEATURE),
        readShopFeatureEntitlementFromControlDb(c.env?.CONTROL_DB, ctx.scope?.shopId, RECEIPT_MULTI_ROLE_BALANCE_FEATURE),
      ]);
      const payload = ent.tableReady
        ? {
            ...data,
            entitlements: {
              premiumInvoiceUnlocked: ent.premiumInvoiceUnlocked,
              partyPhotosUnlocked: photoEnt.unlocked,
              multiRoleReceiptBalanceUnlocked: multiRoleEnt.unlocked,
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
    const checked = normalizeHisabiqInvoiceDesignV2(input.design ?? input);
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
