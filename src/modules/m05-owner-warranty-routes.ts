/**
 * M05/M07 (M13-W4 TypeScript): Owner Warranty Case Management & Serial/IMEI Unit Tracking HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  createOwnerWarrantyCase,
  readOwnerWarrantyBootstrap,
  registerOwnerProductSerials,
  updateOwnerSerialStatus,
  updateOwnerWarrantyCaseStatus,
} from '../db/m03-owner-warranty-serials.ts';

interface WarrantyWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly caseId?: string;
  readonly caseStatus?: string;
  readonly count?: number;
  readonly serials?: unknown;
  readonly data?: unknown;
  readonly replacementCogsPaisa?: number;
  readonly cogsPaisa?: number;
}

export function registerOwnerWarrantyRoutes(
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
    throw new TypeError('Trusted M03 Warranty route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    (c.env?.OWNER_WARRANTY_ENABLED === 'true' ||
      c.env?.OWNER_PRODUCTS_MASTER_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Warranty access denied.' }, 403);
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

  app.get('/api/owner/warranty/bootstrap', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerWarrantyBootstrap(ctx.scope.shopDb);
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Warranty records unavailable.');
    }
  });

  app.post('/api/owner/warranty/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const data = await readOwnerWarrantyBootstrap(ctx.scope.shopDb, {
        statusFilter: typeof body.statusFilter === 'string' ? body.statusFilter : 'ALL',
        limit: Number.isSafeInteger(body.limit) ? (body.limit as number) : 200,
      });
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Warranty records unavailable.');
    }
  });

  app.post('/api/owner/warranty/cases', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await createOwnerWarrantyCase(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as WarrantyWriteResult;
      if (res.status === 'created') return c.json({ success: true, data: { caseId: res.caseId } }, 201);
      if (res.status === 'invalid' || res.status === 'customer-required') {
        return c.json({ success: false, code: res.status, message: res.message }, 400);
      }
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Could not create warranty case.');
    } catch {
      return unavailable(c, 'Could not create warranty case.');
    }
  });

  app.post('/api/owner/warranty/cases/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerWarrantyCaseStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as WarrantyWriteResult;
      if (res.status === 'updated' || res.status === 'replayed') {
        return c.json(
          {
            success: true,
            data: {
              caseId: res.caseId,
              status: res.caseStatus,
              ...(res.status === 'replayed' ? { replayed: true } : {}),
              ...(res.replacementCogsPaisa !== undefined
                ? { replacementCogsPaisa: res.replacementCogsPaisa, cogsPaisa: res.cogsPaisa ?? res.replacementCogsPaisa }
                : {}),
            },
          },
          200,
        );
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') {
        return c.json({ success: false, code: 'conflict', message: res.message }, 409);
      }
      if (res.status === 'not-found') {
        return c.json({ success: false, message: res.message || 'Warranty case not found.' }, 404);
      }
      return unavailable(c, 'Could not update warranty case.');
    } catch {
      return unavailable(c, 'Could not update warranty case.');
    }
  });

  app.post('/api/owner/serials/register', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await registerOwnerProductSerials(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as WarrantyWriteResult;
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

  app.post('/api/owner/serials/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerSerialStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as WarrantyWriteResult;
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
