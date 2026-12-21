/**
 * M08 (M13-W3a TypeScript): Owner DeleteEngine HTTP installer (all 20 edit/correction + 21 delete/audit RPCs).
 * Flag-OFF by default (OWNER_DELETE_ENGINE_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  EDITABLE_KINDS,
  DELETE_MODULE_KEYS,
  readOwnerRecordForEdit,
  updateOwnerEditableRecord,
  deleteOwnerRecord,
  readOwnerDeletedRecords,
  readOwnerDeletableModules,
} from '../db/m03-owner-delete-engine.js';

interface DeleteEngineWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly kind?: string;
  readonly recordId?: string;
  readonly auditId?: string;
  readonly deleteId?: string;
  readonly moduleKey?: string;
}

export function registerOwnerDeleteEngineRoutes(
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
    c.env?.OWNER_DELETE_ENGINE_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner edit/delete engine access denied.' }, 403);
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

  function mapWriteRes(
    c: HonoRouteContextLike,
    res: DeleteEngineWriteResult,
    okData: Record<string, unknown>,
    errMsg: string,
  ): Response {
    if (res.status === 'updated' || res.status === 'deleted') {
      return c.json({ success: true, data: okData }, 200);
    }
    if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
    if (res.status === 'denied') return denied(c);
    if (res.status === 'not-found') return c.json({ success: false, message: 'Record not found.' }, 404);
    if (res.status === 'session-required' || res.status === 'insufficient-drawer' || res.status === 'conflict') {
      return c.json({ success: false, code: res.status, message: res.message || 'Conflict.' }, 409);
    }
    return unavailable(c, errMsg);
  }

  // Edit Engine (20 RPCs across 10 kinds)
  app.get('/api/owner/edit-engine/:kind/:recordId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const kind = c.req.param('kind');
    if (!EDITABLE_KINDS.has(kind)) return c.notFound();
    try {
      const data = await readOwnerRecordForEdit(ctx.scope.shopDb, kind, c.req.param('recordId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Editable record unavailable.');
    }
  });

  app.post('/api/owner/edit-engine/:kind/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const kind = c.req.param('kind');
    if (!EDITABLE_KINDS.has(kind)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerEditableRecord(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        kind,
        recordId: body.recordId,
        payload: body.payload,
      })) as DeleteEngineWriteResult;
      return mapWriteRes(
        c,
        res,
        { kind: res.kind, recordId: res.recordId, auditId: res.auditId },
        'Record update unavailable.',
      );
    } catch {
      return unavailable(c, 'Record update unavailable.');
    }
  });

  // Delete Engine Admin Reads (2 RPCs)
  app.get('/api/owner/delete-engine/modules', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx) return unauth(c);
    return c.json({ success: true, data: readOwnerDeletableModules() });
  });

  app.get('/api/owner/delete-engine/deleted', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerDeletedRecords(ctx.scope.shopDb, '');
      return c.json({ success: true, data });
    } catch {
      return unavailable(c, 'Deleted records unavailable.');
    }
  });

  app.post('/api/owner/delete-engine/deleted/query', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const mod = typeof body.module === 'string' ? body.module.trim() : '';
    try {
      const data = await readOwnerDeletedRecords(ctx.scope.shopDb, mod);
      return c.json({ success: true, data });
    } catch {
      return unavailable(c, 'Deleted records unavailable.');
    }
  });

  // Delete Engine DayBook Dispatch (1 RPC)
  app.post('/api/owner/delete-engine/daybook', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerRecord(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        moduleKey: body.moduleKey,
        recordId: body.recordId,
        reason: (body.reason || '') as string,
      })) as DeleteEngineWriteResult;
      return mapWriteRes(
        c,
        res,
        { deleteId: res.deleteId, recordId: res.recordId, moduleKey: res.moduleKey, deleted: true },
        'DayBook delete unavailable.',
      );
    } catch {
      return unavailable(c, 'DayBook delete unavailable.');
    }
  });

  // Delete Engine Per-Module Atomic Deletes (18 RPCs)
  app.post('/api/owner/delete-engine/:moduleKey', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const moduleKey = c.req.param('moduleKey');
    if (!DELETE_MODULE_KEYS.has(moduleKey)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerRecord(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        moduleKey,
        recordId: body.recordId,
        reason: (body.reason || '') as string,
        clearStock: body.clearStock === true,
      })) as DeleteEngineWriteResult;
      return mapWriteRes(
        c,
        res,
        { deleteId: res.deleteId, recordId: res.recordId, moduleKey: res.moduleKey, deleted: true },
        'Record delete unavailable.',
      );
    } catch {
      return unavailable(c, 'Record delete unavailable.');
    }
  });
}
