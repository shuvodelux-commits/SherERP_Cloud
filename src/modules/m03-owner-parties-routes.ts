/**
 * M03/ADR-008 (M13-W4 TypeScript): Owner Unified Parties HTTP route installer.
 * Flag-OFF by default (OWNER_PARTIES_ENABLED + OWNER_CLEAN_PRODUCTS_ENABLED + OWNER_WRITE_GRANTS_ENABLED).
 * Zero query parameters (strictly compatible with protectLogin's no-query-string guard)
 * and POST JSON mutations (enforcing protectLogin's same-origin CSRF gate).
 */
import { bodyLimit } from 'hono/body-limit';
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  HonoRouteMiddlewareLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  PARTY_PROFILE_PHOTO_FEATURE,
  readShopFeatureEntitlementFromControlDb,
} from '../auth/platform-shop-entitlements.ts';
import {
  readOwnerPartyDetail,
  readOwnerPartyRoleLedger,
} from '../db/m03-owner-parties-read.ts';
import {
  createOwnerParty,
  updateOwnerParty,
  searchOwnerPartyMatches,
  addOwnerPartyNote,
  updateOwnerPartyNote,
  deleteOwnerPartyNote,
  setOwnerPartyOpening,
  deleteOwnerParty,
} from '../db/m03-owner-parties-write.ts';
import { upsertOwnerPartyPhoto } from '../db/m03-owner-party-photos.ts';
import { registerOwnerPartyLedgerRulesRoutes } from './m08-party-ledger-rules-routes.ts';

interface PartyWriteResult {
  readonly status?: string;
  readonly code?: string;
  readonly message?: string;
  readonly partyId?: string;
  readonly existingPartyId?: string;
  readonly displayName?: string;
  readonly attached?: boolean;
  readonly roles?: unknown;
  readonly sourceIds?: unknown;
  readonly note?: unknown;
  readonly noteId?: string;
  readonly role?: string;
  readonly openingPaisa?: number;
}

export function registerOwnerPartiesRoutes(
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
    throw new TypeError('Trusted M03 Owner Parties route integration required');
  }

  // Register SB-PARTY-02 Party Ledger Rules routes BEFORE parameterized `:partyId/update`
  // so static `/customer-payments/update` and `/supplier-payments/update` are never shadowed.
  registerOwnerPartyLedgerRulesRoutes(app, { protectLogin, limitBody, currentOwnerContext });

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_PARTIES_ENABLED === 'true' &&
    c.env?.OWNER_CLEAN_PRODUCTS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner Party access denied.' }, 403);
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

  const limitPartyPhotoBody = bodyLimit({
    maxSize: 160 * 1024,
    onError: (c) =>
      c.json(
        {
          success: false,
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Party photo payload exceeds 160 KB limit.',
        },
        413,
      ),
  }) as unknown as HonoRouteMiddlewareLike;

  // Duplicate-awareness match search (POST JSON body, zero query strings)
  app.post('/api/owner/parties/matches', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const name = typeof body.name === 'string' ? body.name : (typeof body.q === 'string' ? body.q : '');
    const phone = typeof body.phone === 'string' ? body.phone : '';
    try {
      const data = await searchOwnerPartyMatches(ctx.scope.shopDb, { name, phone });
      return c.json({ success: true, data });
    } catch {
      return unavailable(c, 'Party match search unavailable.');
    }
  });

  // Dedicated Party Profile Photo upload/clear endpoint (160 KB body limit, Premium Plan gated)
  app.post('/api/owner/parties/photo', protectLogin, limitPartyPhotoBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    const rawPhoto = body.photoDataUrl;
    const isClear =
      rawPhoto === null ||
      rawPhoto === undefined ||
      (typeof rawPhoto === 'string' && rawPhoto.trim() === '');
    if (!isClear && c.env?.CONTROL_DB) {
      const ent = await readShopFeatureEntitlementFromControlDb(
        c.env.CONTROL_DB,
        ctx.scope.shopId,
        PARTY_PROFILE_PHOTO_FEATURE,
      );
      if (ent.tableReady && !ent.unlocked) {
        return c.json(
          {
            success: false,
            code: 'PREMIUM_PLAN_REQUIRED',
            featureKey: PARTY_PROFILE_PHOTO_FEATURE,
            message:
              'Party profile pictures are available on Premium plans (Pro/Plus) or via a SaaS Control Center feature grant.',
          },
          403,
        );
      }
    }
    try {
      const res = await upsertOwnerPartyPhoto(ctx.scope, {
        token: ctx.token,
        partyId: body.partyId,
        photoDataUrl: rawPhoto,
      });
      if (res.status === 'saved') {
        return c.json(
          {
            success: true,
            data: {
              partyId: res.partyId,
              photoDataUrl: res.photoDataUrl,
              mimeType: res.mimeType,
              byteSize: res.byteSize,
            },
          },
          200,
        );
      }
      if (res.status === 'removed') {
        return c.json(
          { success: true, data: { partyId: res.partyId, photoDataUrl: '', removed: true } },
          200,
        );
      }
      if (res.status === 'invalid') {
        return c.json({ success: false, code: 'INVALID_PHOTO', message: res.message }, 400);
      }
      if (res.status === 'not-found') {
        return c.json({ success: false, message: res.message }, 404);
      }
      if (res.status === 'denied') return denied(c);
      return unavailable(c, res.message || 'Party photo update unavailable.');
    } catch {
      return unavailable(c, 'Party photo update unavailable.');
    }
  });

  // Create unified Party with any subset of the 7 roles
  app.post('/api/owner/parties', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await createOwnerParty(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        input: body,
      })) as PartyWriteResult;
      if (res.status === 'created' || res.status === 'replayed' || res.status === 'updated') {
        return c.json({
          success: true,
          data: {
            partyId: res.partyId,
            roles: res.roles,
            sourceIds: res.sourceIds,
            ...(res.attached === true ? { attached: true } : {}),
          },
        }, res.status === 'created' ? 201 : 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'conflict') {
        return c.json(
          {
            success: false,
            code: res.code || 'conflict',
            ...(res.existingPartyId ? { existingPartyId: res.existingPartyId } : {}),
            ...(res.displayName !== undefined ? { displayName: res.displayName } : {}),
            ...(res.roles !== undefined ? { roles: res.roles } : {}),
            message: res.message,
          },
          409,
        );
      }
      return unavailable(c, res.message || 'Party creation unavailable.');
    } catch {
      return unavailable(c, 'Party creation unavailable.');
    }
  });

  // Unified Party detail
  app.get('/api/owner/parties/:partyId', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerPartyDetail(ctx.scope.shopDb, c.req.param('partyId'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Party detail unavailable.');
    }
  });

  // Unified per-role chronological ledger (path param :role, zero query strings)
  app.get('/api/owner/parties/:partyId/ledger/:role', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerPartyRoleLedger(ctx.scope.shopDb, c.req.param('partyId'), c.req.param('role'));
      return data ? c.json({ success: true, data }) : c.notFound();
    } catch (e: unknown) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Party role ledger unavailable.');
    }
  });

  // Update Party profile and/or attach additional roles on the same partyId
  app.post('/api/owner/parties/:partyId/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerParty(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        partyId: c.req.param('partyId'),
        payload: body,
      })) as PartyWriteResult;
      if (res.status === 'updated') {
        return c.json({
          success: true,
          data: { partyId: res.partyId, roles: res.roles, sourceIds: res.sourceIds },
        }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Party not found.' }, 404);
      if (res.status === 'conflict') return c.json({ success: false, code: 'conflict', message: res.message }, 409);
      return unavailable(c, res.message || 'Party update unavailable.');
    } catch {
      return unavailable(c, 'Party update unavailable.');
    }
  });

  // Persistent Party Notes (add, edit, delete — zero query strings)
  app.post('/api/owner/parties/:partyId/notes', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await addOwnerPartyNote(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        partyId: c.req.param('partyId'),
        role: body.role || '',
        text: body.text,
        date: body.date,
      })) as PartyWriteResult;
      if (res.status === 'created') return c.json({ success: true, data: res.note }, 201);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Party not found.' }, 404);
      return unavailable(c, res.message || 'Party note save unavailable.');
    } catch {
      return unavailable(c, 'Party note save unavailable.');
    }
  });

  app.post('/api/owner/parties/:partyId/notes/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await updateOwnerPartyNote(ctx.scope, {
        token: ctx.token,
        partyId: c.req.param('partyId'),
        noteId: body.noteId,
        text: body.text,
      })) as PartyWriteResult;
      if (res.status === 'updated') return c.json({ success: true, data: res.note }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Note not found.' }, 404);
      return unavailable(c, res.message || 'Party note update unavailable.');
    } catch {
      return unavailable(c, 'Party note update unavailable.');
    }
  });

  app.post('/api/owner/parties/:partyId/notes/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerPartyNote(ctx.scope, {
        token: ctx.token,
        partyId: c.req.param('partyId'),
        noteId: body.noteId,
      })) as PartyWriteResult;
      if (res.status === 'deleted') return c.json({ success: true, data: { noteId: res.noteId, deleted: true } }, 200);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Note not found.' }, 404);
      return unavailable(c, res.message || 'Party note delete unavailable.');
    } catch {
      return unavailable(c, 'Party note delete unavailable.');
    }
  });

  // Set/update role-specific Opening Balance on a Party
  app.post('/api/owner/parties/:partyId/opening', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await setOwnerPartyOpening(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        partyId: c.req.param('partyId'),
        payload: body,
      })) as PartyWriteResult;
      if (res.status === 'updated') {
        return c.json({
          success: true,
          data: { partyId: res.partyId, role: res.role, openingPaisa: res.openingPaisa },
        }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Party or role not found.' }, 404);
      if (res.status === 'conflict') return c.json({ success: false, code: 'conflict', message: res.message }, 409);
      return unavailable(c, res.message || 'Opening balance save unavailable.');
    } catch {
      return unavailable(c, 'Opening balance save unavailable.');
    }
  });

  // Delete/archive unused Party (zero balances + zero active ledger history)
  app.post('/api/owner/parties/:partyId/delete', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await deleteOwnerParty(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        partyId: c.req.param('partyId'),
        reason: typeof body.reason === 'string' ? body.reason : '',
      })) as PartyWriteResult;
      if (res.status === 'deleted') {
        return c.json({ success: true, data: { partyId: res.partyId, deleted: true } }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: 'Party not found.' }, 404);
      if (res.status === 'conflict') return c.json({ success: false, code: 'conflict', message: res.message }, 409);
      return unavailable(c, res.message || 'Party delete unavailable.');
    } catch {
      return unavailable(c, 'Party delete unavailable.');
    }
  });
}
