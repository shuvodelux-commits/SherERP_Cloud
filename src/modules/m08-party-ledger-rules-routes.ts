/**
 * M08 Party Ledger Rules HTTP Route Installer (SB-PARTY-02 — Strict Erasable TypeScript).
 *
 * Security & Worker invariants:
 * - Flag-gated fail-closed (OWNER_PARTIES_ENABLED + OWNER_WRITE_GRANTS_ENABLED -> 404 when off).
 * - Zero URL query string parsing (POST JSON body and path params only).
 * - Enforces Staff View / Edit / Delete Day-Windows (`evaluateStaffTimeWindow`) server-side.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import { dhakaTodayIso } from '../db/m03-owner-dhaka-date.ts';
import { hasStaffModulePermission } from '../auth/m04-staff-rbac-policy.ts';
import { checkShopFeatureEntitlement } from './m14-subscription-guard.ts';
import {
  archiveOwnerPartyStrict,
  evaluateStaffTimeWindow,
  postOwnerCustomerSplitPayment,
  postOwnerPartyAdjustment,
  postOwnerPartyCheque,
  postOwnerPartyContraOffset,
  postOwnerSupplierSplitPayment,
  readOwnerPartyCombinedLedger,
  refundOwnerSupplierAdvance,
  resolveStaffActionWindow,
  transitionOwnerPartyChequeStatus,
  updateOwnerCustomerPayment,
  updateOwnerPartyOpeningWithReason,
  updateOwnerSupplierPayment,
  voidOwnerCustomerPayment,
  voidOwnerPartyAdjustment,
  voidOwnerPartyContraOffset,
  voidOwnerSupplierPayment,
  type StaffSessionWindowLike,
} from '../db/m08-party-ledger-rules-engine.ts';

interface PartyRouteCtxLike {
  readonly scope: {
    readonly shopId?: string | null;
    readonly shopDb: {
      prepare(sql: string): { bind(...args: unknown[]): { first<T = Record<string, unknown>>(): Promise<T | null> } };
    };
  };
  readonly token?: string;
  readonly ownerSubject?: string;
  readonly isStaff?: boolean;
  readonly staffSession?: StaffSessionWindowLike | null;
}

export function registerOwnerPartyLedgerRulesRoutes(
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
    throw new TypeError('Trusted M08 Party Ledger Rules route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_PARTIES_ENABLED === 'true' && c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike) => c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike, code?: string, msg?: string) =>
    c.json({ success: false, ...(code ? { code } : {}), message: msg || 'Party ledger access denied.' }, 403);
  const unavailable = (c: HonoRouteContextLike, msg: string) => c.json({ success: false, message: msg }, 503);

  const isStaffSessionMissing = (ctx: PartyRouteCtxLike): boolean => ctx.isStaff === true && !ctx.staffSession;
  const staffSessionDenied = (c: HonoRouteContextLike) =>
    denied(c, 'STAFF_SESSION_REQUIRED', 'Staff session permissions are required for party ledger access.');

  const resolveStaffPartiesWindow = (ctx: PartyRouteCtxLike, action: 'view' | 'edit' | 'delete'): string => {
    if (ctx.isStaff !== true) return 'unlimited';
    if (!ctx.staffSession) return 'none';
    if (ctx.staffSession.role === 'Administrator' || ctx.staffSession.permissions?.all === true) {
      return 'unlimited';
    }
    return resolveStaffActionWindow({
      roleDefaults: ctx.staffSession.permissions,
      userOverrides: ctx.staffSession.userOverrides,
      moduleKey: 'parties',
      action,
    });
  };

  const hasStaffPartyFlag = (ctx: PartyRouteCtxLike, flagKey: string): boolean => {
    if (ctx.isStaff !== true) return true;
    if (!ctx.staffSession) return false;
    if (ctx.staffSession.role === 'Administrator' || ctx.staffSession.permissions?.all === true) {
      return true;
    }
    const overrideParties = ctx.staffSession.userOverrides?.parties;
    if (overrideParties && typeof overrideParties === 'object') {
      const ovVal = (overrideParties as Record<string, unknown>)[flagKey];
      if (typeof ovVal === 'boolean') return ovVal;
    }
    const roleParties = ctx.staffSession.permissions?.parties;
    if (roleParties && typeof roleParties === 'object') {
      const roleVal = (roleParties as Record<string, unknown>)[flagKey];
      if (typeof roleVal === 'boolean') return roleVal;
    }
    return false;
  };

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  function mapResult(c: HonoRouteContextLike, res: Record<string, unknown>, fallbackErr: string) {
    const st = String(res.status || '');
    if (st === 'created' || st === 'replayed') return c.json({ success: true, data: res }, st === 'created' ? 201 : 200);
    if (st === 'updated' || st === 'voided' || st === 'archived') return c.json({ success: true, data: res }, 200);
    if (st === 'invalid') return c.json({ success: false, ...(res.code ? { code: res.code } : {}), message: res.message || 'Invalid request.' }, 400);
    if (st === 'denied') return denied(c);
    if (st === 'not-found') return c.json({ success: false, message: res.message || 'Record not found.' }, 404);
    if (
      st === 'conflict' ||
      st === 'session-required' ||
      st === 'insufficient-drawer' ||
      st === 'overpayment-confirmation-required'
    ) {
      return c.json(
        {
          success: false,
          code: res.code || st,
          ...(res.excessPaisa !== undefined ? { excessPaisa: res.excessPaisa, openDuePaisa: res.openDuePaisa } : {}),
          message: res.message || 'Conflict.',
        },
        409,
      );
    }
    return unavailable(c, fallbackErr);
  }

  async function requireUnified7RoleEntitlement(
    c: HonoRouteContextLike,
    ctx: PartyRouteCtxLike,
    body: Record<string, unknown>,
  ): Promise<Response | null> {
    if (c.env?.OWNER_PORTAL_ENABLED !== 'true' || !c.env?.CONTROL_DB || !ctx.scope?.shopId) {
      return null;
    }
    const requestedRoles = Array.isArray(body.roles)
      ? body.roles.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : [];
    const needsUnified = body.timeline === true || requestedRoles.length > 1;
    if (!needsUnified) return null;
    const gate = await checkShopFeatureEntitlement(
      c.env.CONTROL_DB,
      ctx.scope.shopId,
      'parties.unified_7role',
    );
    if (!gate.allowed) {
      return c.json({ success: false, code: gate.code, message: gate.message }, gate.status);
    }
    return null;
  }

  // 1. Selectable Multi-Role Combined Ledger (with server-side Staff View-Window B/F rollup)
  app.post('/api/owner/parties/:partyId/combined-ledger', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = (await readJson(c)) || {};
    const planGate = await requireUnified7RoleEntitlement(c, ctx, body);
    if (planGate) return planGate;
    const viewWindow = resolveStaffPartiesWindow(ctx, 'view');
    const allowFinanceRoles =
      ctx.isStaff !== true || hasStaffModulePermission(ctx.staffSession as never, 'finance', 'view');
    const includeCancelled =
      (body.includeCancelled === true || body.includeVoided === true) && ctx.isStaff !== true;
    try {
      const data = await readOwnerPartyCombinedLedger(ctx.scope.shopDb as never, c.req.param('partyId'), {
        roles: Array.isArray(body.roles) ? (body.roles as string[]) : null,
        fromDate: typeof body.fromDate === 'string' ? body.fromDate : '',
        toDate: typeof body.toDate === 'string' ? body.toDate : '',
        viewWindow,
        customerCleanView: includeCancelled ? false : body.customerCleanView !== false,
        includeVoided: includeCancelled,
        includeCancelled,
        allowFinanceRoles,
      });
      return data ? c.json({ success: true, data }, 200) : c.notFound();
    } catch (e) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Combined party ledger unavailable.');
    }
  });

  // 2. Clean Customer / Supplier / Account Statement (Zero "Invoice" label; ALWAYS Active-only per Rule #13A)
  app.post('/api/owner/parties/:partyId/statement', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = (await readJson(c)) || {};
    const planGate = await requireUnified7RoleEntitlement(c, ctx, body);
    if (planGate) return planGate;
    const viewWindow = resolveStaffPartiesWindow(ctx, 'view');
    const allowFinanceRoles =
      ctx.isStaff !== true || hasStaffModulePermission(ctx.staffSession as never, 'finance', 'view');
    try {
      const data = await readOwnerPartyCombinedLedger(ctx.scope.shopDb as never, c.req.param('partyId'), {
        roles: Array.isArray(body.roles) ? (body.roles as string[]) : null,
        fromDate: typeof body.fromDate === 'string' ? body.fromDate : '',
        toDate: typeof body.toDate === 'string' ? body.toDate : '',
        viewWindow,
        customerCleanView: true,
        includeVoided: false,
        includeCancelled: false,
        allowFinanceRoles,
      });
      return data ? c.json({ success: true, data }, 200) : c.notFound();
    } catch (e) {
      if (e instanceof TypeError) return c.json({ success: false, message: e.message }, 400);
      return unavailable(c, 'Party statement unavailable.');
    }
  });

  // 3. Non-Cash Contra / Offset & Void
  app.post('/api/owner/parties/:partyId/contra-offset', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await postOwnerPartyContraOffset(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        partyId: c.req.param('partyId'),
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Contra offset unavailable.');
    } catch {
      return unavailable(c, 'Contra offset unavailable.');
    }
  });

  app.post('/api/owner/parties/:partyId/contra-offset/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession) {
        if (resolveStaffPartiesWindow(ctx, 'delete') === 'none') {
          return denied(c, 'STAFF_DELETE_WINDOW_DENIED', 'Your role cannot void a contra offset.');
        }
        if (typeof body.contraId === 'string') {
          let row: { readonly entry_date?: string } | null = null;
          try {
            row = await ctx.scope.shopDb
              .prepare('SELECT entry_date FROM owner_party_contra_offsets WHERE contra_id = ? AND party_id = ? LIMIT 1')
              .bind(body.contraId, c.req.param('partyId'))
              .first<{ readonly entry_date?: string }>();
          } catch {
            row = null;
          }
          if (row?.entry_date) {
            const win = evaluateStaffTimeWindow(ctx.staffSession, 'parties', 'delete', row.entry_date, dhakaTodayIso());
            if (!win.allowed) {
              return denied(c, win.code, 'Your role cannot void a contra offset outside the configured delete window.');
            }
          }
        }
      }
      const res = await voidOwnerPartyContraOffset(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        partyId: c.req.param('partyId'),
        contraId: body.contraId,
        reason: body.reason,
      });
      return mapResult(c, res as Record<string, unknown>, 'Contra offset void unavailable.');
    } catch {
      return unavailable(c, 'Contra offset void unavailable.');
    }
  });

  // 4. Customer Split Payments (Create, Edit, Void with Staff Edit/Delete Day-Window enforcement)
  app.post('/api/owner/parties/customer-payments/split', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await postOwnerCustomerSplitPayment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Customer split payment unavailable.');
    } catch {
      return unavailable(c, 'Customer split payment unavailable.');
    }
  });

  app.post('/api/owner/parties/customer-payments/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession) {
        if (resolveStaffPartiesWindow(ctx, 'edit') === 'none') {
          return denied(c, 'STAFF_EDIT_WINDOW_DENIED', 'Your role cannot edit a party receipt.');
        }
        if (typeof body.entryId === 'string') {
          const row = await ctx.scope.shopDb
            .prepare('SELECT entry_date FROM owner_customer_ledger WHERE entry_id = ? LIMIT 1')
            .bind(body.entryId)
            .first<{ readonly entry_date?: string }>();
          if (row?.entry_date) {
            const win = evaluateStaffTimeWindow(ctx.staffSession, 'parties', 'edit', row.entry_date, dhakaTodayIso());
            if (!win.allowed) {
              return denied(c, win.code, 'Your role cannot edit a party receipt outside the configured edit window.');
            }
          }
        }
      }
      const res = await updateOwnerCustomerPayment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        entryId: body.entryId,
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Customer payment update unavailable.');
    } catch {
      return unavailable(c, 'Customer payment update unavailable.');
    }
  });

  app.post('/api/owner/parties/customer-payments/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession) {
        if (resolveStaffPartiesWindow(ctx, 'delete') === 'none') {
          return denied(c, 'STAFF_DELETE_WINDOW_DENIED', 'Your role cannot void a party receipt.');
        }
        if (typeof body.entryId === 'string') {
          const row = await ctx.scope.shopDb
            .prepare('SELECT entry_date FROM owner_customer_ledger WHERE entry_id = ? LIMIT 1')
            .bind(body.entryId)
            .first<{ readonly entry_date?: string }>();
          if (row?.entry_date) {
            const win = evaluateStaffTimeWindow(ctx.staffSession, 'parties', 'delete', row.entry_date, dhakaTodayIso());
            if (!win.allowed) {
              return denied(c, win.code, 'Your role cannot void a party receipt outside the configured delete window.');
            }
          }
        }
      }
      const res = await voidOwnerCustomerPayment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        entryId: body.entryId,
        reason: body.reason,
      });
      return mapResult(c, res as Record<string, unknown>, 'Customer payment void unavailable.');
    } catch {
      return unavailable(c, 'Customer payment void unavailable.');
    }
  });

  // 5. Supplier Split Payments (Create, Edit, Void with Staff Edit/Delete Day-Window enforcement)
  app.post('/api/owner/parties/supplier-payments/split', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await postOwnerSupplierSplitPayment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Supplier split payment unavailable.');
    } catch {
      return unavailable(c, 'Supplier split payment unavailable.');
    }
  });

  app.post('/api/owner/parties/supplier-payments/update', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession) {
        if (resolveStaffPartiesWindow(ctx, 'edit') === 'none') {
          return denied(c, 'STAFF_EDIT_WINDOW_DENIED', 'Your role cannot edit a supplier payment.');
        }
        if (typeof body.paymentId === 'string') {
          const row = await ctx.scope.shopDb
            .prepare('SELECT paid_date FROM owner_v2_supplier_payments WHERE payment_id = ? LIMIT 1')
            .bind(body.paymentId)
            .first<{ readonly paid_date?: string }>();
          if (row?.paid_date) {
            const win = evaluateStaffTimeWindow(ctx.staffSession, 'parties', 'edit', row.paid_date, dhakaTodayIso());
            if (!win.allowed) {
              return denied(c, win.code, 'Your role cannot edit a supplier payment outside the configured edit window.');
            }
          }
        }
      }
      const res = await updateOwnerSupplierPayment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        paymentId: body.paymentId,
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Supplier payment update unavailable.');
    } catch {
      return unavailable(c, 'Supplier payment update unavailable.');
    }
  });

  app.post('/api/owner/parties/supplier-payments/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession) {
        if (resolveStaffPartiesWindow(ctx, 'delete') === 'none') {
          return denied(c, 'STAFF_DELETE_WINDOW_DENIED', 'Your role cannot void a supplier payment.');
        }
        if (typeof body.paymentId === 'string') {
          const row = await ctx.scope.shopDb
            .prepare('SELECT paid_date FROM owner_v2_supplier_payments WHERE payment_id = ? LIMIT 1')
            .bind(body.paymentId)
            .first<{ readonly paid_date?: string }>();
          if (row?.paid_date) {
            const win = evaluateStaffTimeWindow(ctx.staffSession, 'parties', 'delete', row.paid_date, dhakaTodayIso());
            if (!win.allowed) {
              return denied(c, win.code, 'Your role cannot void a supplier payment outside the configured delete window.');
            }
          }
        }
      }
      const res = await voidOwnerSupplierPayment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        paymentId: body.paymentId,
        reason: body.reason,
      });
      return mapResult(c, res as Record<string, unknown>, 'Supplier payment void unavailable.');
    } catch {
      return unavailable(c, 'Supplier payment void unavailable.');
    }
  });

  // 5b. Supplier Advance Split Refund (Wave 2 Lane 1 — explicit Staff RBAC inside handler since path is /api/owner/party-rules/*)
  app.post('/api/owner/party-rules/supplier-advance-refund', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    if (ctx.isStaff === true) {
      const canRefund =
        hasStaffModulePermission(ctx.staffSession as never, 'suppliers', 'add') ||
        hasStaffModulePermission(ctx.staffSession as never, 'parties', 'add');
      if (!canRefund) {
        return denied(
          c,
          'STAFF_SUPPLIER_REFUND_DENIED',
          'Your role does not have permission to record a supplier advance refund.',
        );
      }
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await refundOwnerSupplierAdvance(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Supplier advance refund unavailable.');
    } catch {
      return unavailable(c, 'Supplier advance refund unavailable.');
    }
  });

  // 6. Audited Opening Balance Edit (2A) & Strict Zero-Balance Archive (3A)
  app.post('/api/owner/parties/:partyId/opening-audited', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    if (!hasStaffPartyFlag(ctx, 'editOpening')) {
      return denied(c, 'STAFF_OPENING_EDIT_DENIED', 'Only Owner or explicitly permitted staff can edit party opening balances.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await updateOwnerPartyOpeningWithReason(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        partyId: c.req.param('partyId'),
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Opening balance update unavailable.');
    } catch {
      return unavailable(c, 'Opening balance update unavailable.');
    }
  });

  app.post('/api/owner/parties/:partyId/archive', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    if (ctx.isStaff === true && resolveStaffPartiesWindow(ctx, 'delete') === 'none') {
      return denied(c, 'STAFF_DELETE_WINDOW_DENIED', 'Your role cannot archive a party.');
    }
    const body = (await readJson(c)) || {};
    try {
      const res = await archiveOwnerPartyStrict(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        partyId: c.req.param('partyId'),
        reason: body.reason,
      });
      return mapResult(c, res as Record<string, unknown>, 'Party archive unavailable.');
    } catch {
      return unavailable(c, 'Party archive unavailable.');
    }
  });

  // 7. Party Cheques (Immediate Due Reduction + Atomic Bounce Reversal — R2-6B)
  app.post('/api/owner/parties/cheques', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await postOwnerPartyCheque(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Party cheque save unavailable.');
    } catch {
      return unavailable(c, 'Party cheque save unavailable.');
    }
  });

  app.post('/api/owner/parties/cheques/status', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await transitionOwnerPartyChequeStatus(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        chequeId: body.chequeId,
        nextStatus: body.nextStatus ?? body.status,
        depositAccountId: typeof body.depositAccountId === 'string' ? body.depositAccountId : '',
        bounceFee: body.bounceFee,
        reason: body.reason,
      });
      return mapResult(c, res as Record<string, unknown>, 'Party cheque status update unavailable.');
    } catch {
      return unavailable(c, 'Party cheque status update unavailable.');
    }
  });

  // 8. Manual Adjustments & Bad Debt Write-Off (13A)
  app.post('/api/owner/parties/:partyId/adjustments', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    if (!hasStaffPartyFlag(ctx, 'manualAdjustment')) {
      return denied(c, 'STAFF_ADJUSTMENT_DENIED', 'Only Owner or explicitly permitted staff can post manual adjustments or bad debt write-offs.');
    }
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = await postOwnerPartyAdjustment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        partyId: c.req.param('partyId'),
        payload: body,
      });
      return mapResult(c, res as Record<string, unknown>, 'Party adjustment unavailable.');
    } catch {
      return unavailable(c, 'Party adjustment unavailable.');
    }
  });

  app.post('/api/owner/parties/:partyId/adjustments/void', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = (await currentOwnerContext(c)) as PartyRouteCtxLike | null;
    if (!ctx || !ctx.token) return unauth(c);
    if (isStaffSessionMissing(ctx)) return staffSessionDenied(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      if (ctx.isStaff === true && ctx.staffSession) {
        if (resolveStaffPartiesWindow(ctx, 'delete') === 'none') {
          return denied(c, 'STAFF_DELETE_WINDOW_DENIED', 'Your role cannot void a party adjustment.');
        }
        if (typeof body.adjustmentId === 'string') {
          let row: { readonly entry_date?: string } | null = null;
          try {
            row = await ctx.scope.shopDb
              .prepare('SELECT entry_date FROM owner_party_adjustments WHERE adjustment_id = ? AND party_id = ? LIMIT 1')
              .bind(body.adjustmentId, c.req.param('partyId'))
              .first<{ readonly entry_date?: string }>();
          } catch {
            row = null;
          }
          if (row?.entry_date) {
            const win = evaluateStaffTimeWindow(ctx.staffSession, 'parties', 'delete', row.entry_date, dhakaTodayIso());
            if (!win.allowed) {
              return denied(c, win.code, 'Your role cannot void a party adjustment outside the configured delete window.');
            }
          }
        }
      }
      const res = await voidOwnerPartyAdjustment(ctx.scope as never, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        partyId: c.req.param('partyId'),
        adjustmentId: body.adjustmentId,
        reason: body.reason,
      });
      return mapResult(c, res as Record<string, unknown>, 'Party adjustment void unavailable.');
    } catch {
      return unavailable(c, 'Party adjustment void unavailable.');
    }
  });
}
