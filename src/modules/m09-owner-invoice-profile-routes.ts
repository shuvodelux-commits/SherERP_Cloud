/**
 * M09 (M13-W3b TypeScript): Owner Invoice Studio HTTP installer.
 *
 * NOT mounted by public RPC or any hosted Worker in this PR. M03 owns the
 * existing private Owner Worker entrypoint and must provide the existing
 * protectLogin + limitBody middleware and a VERIFIED current Owner context.
 * Never accept a Shop D1, Owner subject, role or token from the browser body.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  readOwnerInvoiceProfile,
  saveOwnerInvoiceProfile,
  type ReadOwnerInvoiceProfileResult,
} from './m09-owner-invoice-profile.ts';
import { readShopEntitlementsFromControlDb } from '../auth/platform-shop-entitlements.ts';

interface ShopEntitlementsLike {
  readonly tableReady?: boolean;
  readonly premiumInvoiceUnlocked?: boolean;
}

export function registerOwnerInvoiceProfileRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody, currentOwnerContext }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof currentOwnerContext !== 'function' ||
    typeof limitBody !== 'function'
  ) {
    throw new TypeError('Trusted M03 Owner route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_INVOICE_PROFILE_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unavailable = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Invoice preview preferences unavailable' }, 503);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner or business access unavailable' }, 403);
  const shape = (
    record: ReadOwnerInvoiceProfileResult,
  ): record is Extract<ReadOwnerInvoiceProfileResult, { readonly status: 'ok' }> =>
    record?.status === 'ok' &&
    Boolean(record.profile) &&
    (record.revision === null || typeof record.revision === 'string');

  app.get('/api/owner/invoice-profile', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    try {
      const current = await currentOwnerContext(c);
      if (!current || !current.token || !current.scope?.shopId) return denied(c);
      const result = await readOwnerInvoiceProfile(current.scope, { token: current.token });
      if (result.status === 'denied') return denied(c);
      if (!shape(result)) return unavailable(c);
      return c.json({
        success: true,
        data: {
          shopId: current.scope.shopId,
          profile: result.profile,
          revision: result.revision,
        },
      });
    } catch {
      return unavailable(c);
    }
  });

  app.post('/api/owner/invoice-profile', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return c.json({ success: false, message: 'Expected JSON' }, 415);
    }
    let rawInput: unknown;
    try {
      rawInput = await c.req.json();
    } catch {
      return c.json({ success: false, message: 'Invalid JSON' }, 400);
    }
    if (
      !rawInput ||
      typeof rawInput !== 'object' ||
      Array.isArray(rawInput) ||
      Object.keys(rawInput).length !== 2 ||
      !Object.hasOwn(rawInput, 'expectedRevision') ||
      !Object.hasOwn(rawInput, 'profile')
    ) {
      return c.json({ success: false, message: 'Invalid invoice preview change' }, 400);
    }
    const input = rawInput as Record<string, unknown>;
    try {
      const current = await currentOwnerContext(c);
      if (!current || !current.token || !current.scope?.shopId) return denied(c);
      const profileObj =
        input.profile && typeof input.profile === 'object' && !Array.isArray(input.profile)
          ? (input.profile as Record<string, unknown>)
          : null;
      const reqTemplate = profileObj?.template;
      const reqPaper = profileObj?.paper;
      if (
        (reqTemplate === 'Classic' || reqTemplate === 'Compact' || reqPaper === 'Business Pad') &&
        c.env?.CONTROL_DB
      ) {
        const ent = (await readShopEntitlementsFromControlDb(
          c.env.CONTROL_DB,
          current.scope.shopId,
        )) as ShopEntitlementsLike;
        if (ent.tableReady && !ent.premiumInvoiceUnlocked) {
          return c.json({
            success: false,
            message: 'Premium invoice designs require permission grant from SaaS Control Center.',
          }, 403);
        }
      }
      const result = await saveOwnerInvoiceProfile(current.scope, {
        token: current.token,
        expectedRevision: input.expectedRevision,
        profile: input.profile,
      });
      if (result.status === 'saved') {
        return c.json({
          success: true,
          data: {
            shopId: current.scope.shopId,
            profile: result.profile,
            revision: result.revision,
          },
        }, 200);
      }
      if (result.status === 'invalid') {
        return c.json({ success: false, message: 'Unsupported invoice preview change' }, 400);
      }
      if (result.status === 'denied') return denied(c);
      if (result.status === 'denied-or-stale') {
        return c.json({ success: false, message: 'Business preferences changed or access expired' }, 409);
      }
      return unavailable(c);
    } catch {
      return unavailable(c);
    }
  });
}
