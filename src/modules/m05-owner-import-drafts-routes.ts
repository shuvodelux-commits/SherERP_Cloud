/**
 * M05 (M13-W4 TypeScript): Owner Excel/CSV Bulk Import & Persistent Purchase Drafts HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import { bodyLimit } from 'hono/body-limit';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  HonoRouteMiddlewareLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import { hasStaffModulePermission } from '../auth/m04-staff-rbac-policy.ts';
import {
  commitOwnerBulkImport,
  previewOwnerBulkImport,
  readOwnerImportBatches,
  readOwnerPurchaseDrafts,
  saveOwnerPurchaseDraft,
  setOwnerPurchaseDraftStatus,
} from '../db/m03-owner-import-purchase-drafts.ts';
import {
  canStaffViewPurchaseCost,
  evaluatePurchaseStaffTimeWindow,
  filterPurchaseRowsByStaffViewWindow,
  isOwnerBypassContext,
  stripPurchaseCostsForStaff,
} from '../db/m05-purchase-guardrails.ts';
import { dhakaTodayIso } from '../db/m03-owner-dhaka-date.ts';

interface ImportDraftsWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly draftId?: string;
  readonly draftStatus?: string;
  readonly [key: string]: unknown;
}

export function registerOwnerImportDraftsRoutes(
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
    throw new TypeError('Trusted M03 Import/Drafts route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    (c.env?.OWNER_IMPORT_DRAFTS_ENABLED === 'true' ||
      c.env?.OWNER_PRODUCTS_MASTER_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Import/draft access denied.' }, 403);
  const unavailable = (c: HonoRouteContextLike, msg: string): Response =>
    c.json({ success: false, message: msg }, 503);

  const importBodyLimit = bodyLimit({
    maxSize: 128 * 1024,
    onError: (c) => c.json({ success: false, message: 'Import payload too large (max 128 KB).' }, 413),
  }) as unknown as HonoRouteMiddlewareLike;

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

  // --- Bulk Excel/CSV Import ---
  app.get('/api/owner/import/batches', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const batches = await readOwnerImportBatches(ctx.scope.shopDb);
      return c.json({ success: true, data: { batches } }, 200);
    } catch {
      return unavailable(c, 'Import batch history unavailable.');
    }
  });

  app.post('/api/owner/import/preview', protectLogin, importBodyLimit, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    if (
      ctx.isStaff === true &&
      body.importKind === 'parties' &&
      !hasStaffModulePermission(ctx.staffSession, 'parties', 'view')
    ) {
      return c.json({
        success: false,
        code: 'STAFF_PERMISSION_DENIED',
        message: 'Staff role does not have permission to import or preview parties.',
      }, 403);
    }
    try {
      const res = (await previewOwnerBulkImport(ctx.scope.shopDb, body as never)) as ImportDraftsWriteResult;
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      return c.json({ success: true, data: res }, 200);
    } catch {
      return unavailable(c, 'Import preview unavailable.');
    }
  });

  app.post('/api/owner/import/commit', protectLogin, importBodyLimit, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    if (
      ctx.isStaff === true &&
      body.importKind === 'parties' &&
      !hasStaffModulePermission(ctx.staffSession, 'parties', 'add')
    ) {
      return c.json({
        success: false,
        code: 'STAFF_PERMISSION_DENIED',
        message: 'Staff role does not have permission to import parties.',
      }, 403);
    }
    try {
      const res = (await commitOwnerBulkImport(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ImportDraftsWriteResult;
      if (res.status === 'created' || res.status === 'replayed') {
        return c.json({ success: true, data: res }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Bulk import commit unavailable.');
    } catch {
      return unavailable(c, 'Bulk import commit unavailable.');
    }
  });

  // --- Persistent Purchase Drafts ---
  app.get('/api/owner/purchase-drafts', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const rawDrafts = await readOwnerPurchaseDrafts(ctx.scope.shopDb);
      const visible = filterPurchaseRowsByStaffViewWindow(
        ctx,
        'purchaseDrafts',
        rawDrafts,
        (d) => String(d.purchaseDate || ''),
        dhakaTodayIso(),
      );
      const drafts = canStaffViewPurchaseCost(ctx) ? visible : stripPurchaseCostsForStaff(visible);
      return c.json({ success: true, data: { drafts } }, 200);
    } catch {
      return unavailable(c, 'Purchase drafts unavailable.');
    }
  });

  app.post('/api/owner/purchase-drafts/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const rawDrafts = await readOwnerPurchaseDrafts(ctx.scope.shopDb, {
        includeDeleted: body.includeDeleted === true,
        limit: Number.isSafeInteger(body.limit) ? (body.limit as number) : 100,
      });
      const visible = filterPurchaseRowsByStaffViewWindow(
        ctx,
        'purchaseDrafts',
        rawDrafts,
        (d) => String(d.purchaseDate || ''),
        dhakaTodayIso(),
      );
      const drafts = canStaffViewPurchaseCost(ctx) ? visible : stripPurchaseCostsForStaff(visible);
      return c.json({ success: true, data: { drafts } }, 200);
    } catch {
      return unavailable(c, 'Purchase drafts unavailable.');
    }
  });

  app.post('/api/owner/purchase-drafts', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (!isOwnerBypassContext(ctx) && typeof body.draftId === 'string' && body.draftId.trim()) {
        const existingDraft = await ctx.scope.shopDb
          .prepare('SELECT purchase_date FROM owner_purchase_drafts WHERE draft_id = ? LIMIT 1')
          .bind(body.draftId.trim())
          .first<{ readonly purchase_date?: string }>()
          .catch(() => null);
        if (existingDraft) {
          const todayIso = dhakaTodayIso();
          if (existingDraft.purchase_date) {
            const win = evaluatePurchaseStaffTimeWindow(
              ctx,
              'purchaseDrafts',
              'edit',
              existingDraft.purchase_date,
              todayIso,
            );
            if (!win.allowed) {
              return c.json({
                success: false,
                code: win.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot edit a purchase draft outside the configured edit window.',
              }, 403);
            }
          }
          const incomingDraftDate =
            typeof body.purchaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.purchaseDate)
              ? body.purchaseDate
              : typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
                ? body.date
                : '';
          if (incomingDraftDate) {
            const newWin = evaluatePurchaseStaffTimeWindow(
              ctx,
              'purchaseDrafts',
              'edit',
              incomingDraftDate,
              todayIso,
            );
            if (!newWin.allowed) {
              return c.json({
                success: false,
                code: newWin.code || 'STAFF_EDIT_WINDOW_DENIED',
                message: 'Your role cannot backdate a purchase draft outside the configured edit window.',
              }, 403);
            }
          }
        }
      }
      const res = (await saveOwnerPurchaseDraft(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        payload: body,
      })) as ImportDraftsWriteResult;
      if (res.status === 'saved') return c.json({ success: true, data: { draftId: res.draftId } }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not save purchase draft.');
    } catch {
      return unavailable(c, 'Could not save purchase draft.');
    }
  });

  app.post('/api/owner/purchase-drafts/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (!isOwnerBypassContext(ctx) && typeof body.draftId === 'string' && body.draftId.trim()) {
        const existingDraft = await ctx.scope.shopDb
          .prepare('SELECT purchase_date FROM owner_purchase_drafts WHERE draft_id = ? LIMIT 1')
          .bind(body.draftId.trim())
          .first<{ readonly purchase_date?: string }>()
          .catch(() => null);
        if (existingDraft?.purchase_date) {
          const nextSt = String(body.nextStatus ?? body.status ?? '').trim();
          const action: 'delete' | 'edit' = nextSt === 'Deleted' ? 'delete' : 'edit';
          const win = evaluatePurchaseStaffTimeWindow(
            ctx,
            'purchaseDrafts',
            action,
            existingDraft.purchase_date,
            dhakaTodayIso(),
          );
          if (!win.allowed) {
            return c.json({
              success: false,
              code: win.code || (action === 'delete' ? 'STAFF_DELETE_WINDOW_DENIED' : 'STAFF_EDIT_WINDOW_DENIED'),
              message: `Your role cannot ${action} a purchase draft outside the configured ${action} window.`,
            }, 403);
          }
        }
      }
      const res = (await setOwnerPurchaseDraftStatus(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        draftId: body.draftId,
        nextStatus: body.nextStatus ?? body.status,
        convertedPurchaseRef: typeof body.convertedPurchaseRef === 'string' ? body.convertedPurchaseRef : '',
      })) as ImportDraftsWriteResult;
      if (res.status === 'updated') {
        return c.json({ success: true, data: { draftId: res.draftId, status: res.draftStatus } }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      if (res.status === 'conflict') return c.json({ success: false, message: res.message }, 409);
      return unavailable(c, 'Could not update purchase draft status.');
    } catch {
      return unavailable(c, 'Could not update purchase draft status.');
    }
  });
}
