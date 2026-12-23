/**
 * M14-W2: Owner Tenant Portal & Usage Quota HTTP Routes (`/api/owner/portal/*` & `/api/owner/usage/consume`).
 *
 * Security invariants:
 * - Flag-gated behind `OWNER_PORTAL_ENABLED === 'true'` (`404` when off).
 * - Every route runs `protectLogin` (HTTPS origin, Origin match, zero URL query strings -> 400, rate limit)
 *   and `limitBody` on POST.
 * - All `/api/owner/portal/*` routes enforce STRICT Owner-only access (rejecting Staff sessions with
 *   `403 OWNER_SESSION_REQUIRED` in addition to `OWNER_ONLY_PREFIXES` RBAC policy).
 * - `/api/owner/usage/consume` permits BOTH authenticated Owner and Staff POS cashiers (`pos:view`).
 * - STRICT field allowlisting on every route: NEVER spread raw request JSON and NEVER honor client `nowMs`
 *   or client-supplied prices over HTTP (always uses server `Date.now()` and catalog pricing).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
  VerifiedOwnerContext,
} from '../types/worker-env.js';
import {
  approveOwnerSupportRequest,
  consumeShopFeatureQuota,
  createOwnerPortalInvoice,
  getOwnerPortalSubscription,
  listOwnerSupportRequests,
  rejectOwnerSupportRequest,
  revokeOwnerSupportRequest,
  submitOwnerPortalPayment,
} from '../db/m14-tenant-portal.ts';
import {
  createOwnerSelfServiceShop,
  downgradeFreezeOwnerShops,
  swapOwnerFrozenShop,
} from '../db/m14-owner-multishop.ts';

export const OWNER_PORTAL_ROUTES: readonly string[] = Object.freeze([
  '/api/owner/portal/subscription',
  '/api/owner/portal/invoices',
  '/api/owner/portal/payments',
  '/api/owner/portal/support/requests/list',
  '/api/owner/portal/support/requests/approve',
  '/api/owner/portal/support/requests/reject',
  '/api/owner/portal/support/requests/revoke',
  '/api/owner/portal/shops/create',
  '/api/owner/portal/shops/downgrade-freeze',
  '/api/owner/portal/shops/swap-freeze',
  '/api/owner/portal/usage/consume',
  '/api/owner/usage/consume',
]);

export function registerOwnerPortalRoutes(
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

  const resolveOwnerContext = currentOwnerContext;
  const enabled = (c: HonoRouteContextLike): boolean => c.env?.OWNER_PORTAL_ENABLED === 'true';

  async function readJsonBody(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const parsed: unknown = await c.req.json();
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  async function requireOwnerOnly(
    c: HonoRouteContextLike,
  ): Promise<{ readonly ok: true; readonly ctx: VerifiedOwnerContext } | { readonly ok: false; readonly response: Response }> {
    const ctx = await resolveOwnerContext(c);
    if (!ctx || !ctx.scope?.shopId) {
      return { ok: false, response: c.json({ success: false, message: 'Owner session required.' }, 401) };
    }
    if (ctx.isStaff === true) {
      return {
        ok: false,
        response: c.json(
          {
            success: false,
            code: 'OWNER_SESSION_REQUIRED',
            message: 'Owner session required for this action.',
          },
          403,
        ),
      };
    }
    return { ok: true, ctx };
  }

  function mapPortalError(c: HonoRouteContextLike, res: Record<string, unknown>): Response {
    const st = String(res.status ?? '');
    const code = typeof res.code === 'string' ? res.code : undefined;
    const message = typeof res.message === 'string' ? res.message : 'Request could not be processed.';
    if (st === 'invalid') {
      return c.json({ success: false, ...(code ? { code } : {}), message }, 400);
    }
    if (st === 'payment-required' || st === 'quota-exceeded') {
      return c.json(
        {
          success: false,
          ...(code ? { code } : {}),
          message,
          ...(res.featureKey !== undefined ? { featureKey: res.featureKey } : {}),
          ...(res.usageUsed !== undefined ? { usageUsed: res.usageUsed } : {}),
          ...(res.usageLimit !== undefined ? { usageLimit: res.usageLimit } : {}),
          ...(res.remaining !== undefined ? { remaining: res.remaining } : {}),
          ...(res.activeShopCount !== undefined ? { activeShopCount: res.activeShopCount } : {}),
          ...(res.maxShops !== undefined ? { maxShops: res.maxShops } : {}),
        },
        402,
      );
    }
    if (st === 'forbidden' || st === 'locked') {
      return c.json(
        {
          success: false,
          ...(code ? { code } : {}),
          ...(res.featureKey !== undefined ? { featureKey: res.featureKey } : {}),
          message,
        },
        403,
      );
    }
    if (st === 'not-found') {
      return c.json({ success: false, ...(code ? { code } : {}), message }, 404);
    }
    if (st === 'conflict') {
      return c.json(
        {
          success: false,
          ...(code ? { code } : {}),
          ...(res.dhakaYearMonth !== undefined ? { dhakaYearMonth: res.dhakaYearMonth } : {}),
          message,
        },
        409,
      );
    }
    return c.json({ success: false, message: 'Owner Portal temporarily unavailable.' }, 503);
  }

  // 1. GET /api/owner/portal/subscription
  app.get('/api/owner/portal/subscription', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    try {
      const res = await getOwnerPortalSubscription(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json({ success: true, data: res.data }, 200);
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Subscription details unavailable.' }, 503);
    }
  });

  // 2. POST /api/owner/portal/invoices
  app.post('/api/owner/portal/invoices', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await createOwnerPortalInvoice(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        kind: body.kind,
        planCode: body.planCode,
        addonCode: body.addonCode,
        offerCode: body.offerCode,
        months: body.months,
        targetShopId: body.shopId,
        operationId: body.operationId,
        nowMs: Date.now(),
      });
      if (res.status === 'created' || res.status === 'ok') {
        const isReplay = res.idempotentReplay === true;
        return c.json(
          { success: true, idempotentReplay: isReplay, data: { invoice: res.invoice } },
          isReplay ? 200 : 201,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Invoice creation unavailable.' }, 503);
    }
  });

  // 3. POST /api/owner/portal/payments
  app.post('/api/owner/portal/payments', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await submitOwnerPortalPayment(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        invoiceId: body.invoiceId,
        method: body.method,
        senderNumber: body.senderNumber,
        trxId: body.trxId,
        amountMinor: body.amountMinor,
        referenceNote: body.referenceNote,
        operationId: body.operationId,
        nowMs: Date.now(),
      });
      if (res.status === 'created' || res.status === 'ok') {
        const isReplay = res.idempotentReplay === true;
        return c.json(
          { success: true, idempotentReplay: isReplay, data: { payment: res.payment } },
          isReplay ? 200 : 201,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Payment submission unavailable.' }, 503);
    }
  });

  // 4a. POST /api/owner/portal/support/requests/list
  app.post('/api/owner/portal/support/requests/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await listOwnerSupportRequests(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        targetShopId: body.shopId,
        limit: body.limit,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json(
          { success: true, data: { requests: res.requests, activeSessions: res.activeSessions } },
          200,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Support requests unavailable.' }, 503);
    }
  });

  // 4b. POST /api/owner/portal/support/requests/approve
  app.post('/api/owner/portal/support/requests/approve', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await approveOwnerSupportRequest(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        requestId: body.requestId,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json({ success: true, data: { request: res.request } }, 200);
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Support approval unavailable.' }, 503);
    }
  });

  // 4c. POST /api/owner/portal/support/requests/reject
  app.post('/api/owner/portal/support/requests/reject', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await rejectOwnerSupportRequest(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        requestId: body.requestId,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json({ success: true, data: { request: res.request } }, 200);
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Support rejection unavailable.' }, 503);
    }
  });

  // 4d. POST /api/owner/portal/support/requests/revoke
  app.post('/api/owner/portal/support/requests/revoke', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await revokeOwnerSupportRequest(c.env?.CONTROL_DB, {
        shopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        requestId: body.requestId,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json(
          {
            success: true,
            data: { request: res.request, revokedSessionsCount: res.revokedSessionsCount },
          },
          200,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Support revocation unavailable.' }, 503);
    }
  });

  // 5a. POST /api/owner/portal/shops/create
  app.post('/api/owner/portal/shops/create', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await createOwnerSelfServiceShop(c.env?.CONTROL_DB, c.env, {
        currentShopId: auth.ctx.scope!.shopId,
        ownerSubject: auth.ctx.ownerSubject,
        businessName: body.businessName,
        businessCategory: body.businessCategory,
        operationId: body.operationId,
        nowMs: Date.now(),
      });
      if (res.status === 'created') {
        return c.json(
          {
            success: true,
            data: {
              status: 'created',
              shopId: res.shopId,
              displayName: res.displayName,
              businessCategory: res.businessCategory,
              poolBinding: res.poolBinding,
              provisioningStage: res.provisioningStage,
            },
          },
          res.idempotentReplay === true ? 200 : 201,
        );
      }
      if (res.status === 'provisioning_pending') {
        return c.json(
          {
            success: true,
            data: {
              status: 'provisioning_pending',
              signupId: res.signupId,
              displayName: res.displayName,
              businessCategory: res.businessCategory,
              message: res.message,
            },
          },
          202,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Shop creation unavailable.' }, 503);
    }
  });

  // 5b. POST /api/owner/portal/shops/downgrade-freeze
  app.post('/api/owner/portal/shops/downgrade-freeze', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await downgradeFreezeOwnerShops(c.env?.CONTROL_DB, {
        currentShopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        keepActiveShopIds: body.keepActiveShopIds,
        targetPlanCode: body.targetPlanCode,
        reason: body.reason,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json(
          {
            success: true,
            data: {
              planCode: res.planCode,
              maxShops: res.maxShops,
              activeShopIds: res.activeShopIds,
              frozenShopIds: res.frozenShopIds,
            },
          },
          200,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Downgrade freeze update unavailable.' }, 503);
    }
  });

  // 5c. POST /api/owner/portal/shops/swap-freeze
  app.post('/api/owner/portal/shops/swap-freeze', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const auth = await requireOwnerOnly(c);
    if (!auth.ok) return auth.response;
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await swapOwnerFrozenShop(c.env?.CONTROL_DB, {
        currentShopId: auth.ctx.scope!.shopId,
        actorId: auth.ctx.ownerSubject || auth.ctx.scope!.shopId,
        freezeShopId: body.freezeShopId,
        unfreezeShopId: body.unfreezeShopId,
        reason: body.reason,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json(
          {
            success: true,
            data: {
              swapId: res.swapId,
              dhakaYearMonth: res.dhakaYearMonth,
              frozenShopId: res.frozenShopId,
              unfrozenShopId: res.unfrozenShopId,
            },
          },
          200,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Shop swap unavailable.' }, 503);
    }
  });

  // 6. Receipt-Print / Feature Quota Consume
  //    - `/api/owner/usage/consume`: Owner OR Staff POS cashier (`pos:view`)
  //    - `/api/owner/portal/usage/consume`: Owner-only alias
  const handleUsageConsume = async (
    c: HonoRouteContextLike,
    ownerOnly: boolean,
  ): Promise<Response> => {
    if (!enabled(c)) return c.notFound();
    let shopId: string | undefined;
    if (ownerOnly) {
      const auth = await requireOwnerOnly(c);
      if (!auth.ok) return auth.response;
      shopId = auth.ctx.scope!.shopId;
    } else {
      const ctx = await currentOwnerContext(c);
      if (!ctx || !ctx.scope?.shopId) {
        return c.json({ success: false, message: 'Owner or Staff session required.' }, 401);
      }
      shopId = ctx.scope.shopId;
    }
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON request.' }, 400);
    try {
      const res = await consumeShopFeatureQuota(c.env?.CONTROL_DB, {
        shopId,
        featureKey: body.featureKey,
        referenceId: body.referenceId,
        nowMs: Date.now(),
      });
      if (res.status === 'ok') {
        return c.json(
          {
            success: true,
            allowed: true,
            ...(res.unlimited === true ? { unlimited: true } : {}),
            ...(res.idempotentReplay !== undefined ? { idempotentReplay: res.idempotentReplay } : {}),
            ...(res.usageUsed !== undefined ? { usageUsed: res.usageUsed } : {}),
            ...(res.usageLimit !== undefined ? { usageLimit: res.usageLimit } : {}),
            ...(res.remaining !== undefined ? { remaining: res.remaining } : {}),
            ...(res.usagePeriod !== undefined ? { usagePeriod: res.usagePeriod } : {}),
            ...(res.periodKey !== undefined ? { periodKey: res.periodKey } : {}),
            featureKey: res.featureKey,
            ...(res.referenceId !== undefined ? { referenceId: res.referenceId } : {}),
          },
          200,
        );
      }
      return mapPortalError(c, res);
    } catch {
      return c.json({ success: false, message: 'Feature usage quota unavailable.' }, 503);
    }
  };

  app.post('/api/owner/usage/consume', protectLogin, limitBody, (c) =>
    handleUsageConsume(c, false),
  );
  app.post('/api/owner/portal/usage/consume', protectLogin, limitBody, (c) =>
    handleUsageConsume(c, true),
  );
}
