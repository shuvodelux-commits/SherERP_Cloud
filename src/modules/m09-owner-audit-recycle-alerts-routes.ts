/**
 * M09 (M13-W3a TypeScript): Owner Unified Audit Ledger, Recycle Bin (Safe Restore) & Live Operational Alerts HTTP routes.
 * Flag-gated fail-closed (404 when off); zero URL query string parsing.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  acknowledgeOwnerAlert,
  readOwnerAuditLedger,
  readOwnerOperationalAlerts,
  readOwnerRecycleBin,
  recordOwnerAuditEvent,
  restoreOwnerRecycleBinItem,
} from '../db/m03-owner-audit-recycle-alerts.js';

interface AuditWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly eventId?: string;
}

interface RestoreWriteResult {
  readonly status?: string;
  readonly message?: string;
  readonly kind?: string;
  readonly recordId?: string;
  readonly auditEventId?: string;
}

interface AlertAckResult {
  readonly status?: string;
  readonly message?: string;
  readonly alertKey?: string;
  readonly snoozeUntilMs?: number;
}

export function registerOwnerAuditRecycleAlertsRoutes(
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
    throw new TypeError('Trusted M03 Audit/Recycle/Alerts route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    (c.env?.OWNER_AUDIT_ALERTS_ENABLED === 'true' || c.env?.OWNER_DELETE_ENGINE_ENABLED === 'true') &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';

  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Audit/Alerts access denied.' }, 403);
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

  // --- Unified Audit Ledger ---
  app.get('/api/owner/audit/ledger', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerAuditLedger(ctx.scope.shopDb);
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Audit ledger unavailable.');
    }
  });

  app.post('/api/owner/audit/list', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const data = await readOwnerAuditLedger(ctx.scope.shopDb, {
        sourceFilter: typeof body.sourceFilter === 'string' ? body.sourceFilter : 'ALL',
        limit: Number.isSafeInteger(body.limit) ? (body.limit as number) : 100,
      });
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Audit ledger unavailable.');
    }
  });

  app.post('/api/owner/audit/events', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await recordOwnerAuditEvent(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        sourceModule: body.sourceModule,
        action: body.action,
        referenceId: typeof body.referenceId === 'string' ? body.referenceId : '',
        summaryText: body.summaryText,
        payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
      })) as AuditWriteResult;
      if (res.status === 'created') return c.json({ success: true, data: { eventId: res.eventId } }, 201);
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Could not record audit event.');
    } catch {
      return unavailable(c, 'Could not record audit event.');
    }
  });

  // --- Recycle Bin & Safe Restore ---
  app.get('/api/owner/recycle-bin', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerRecycleBin(ctx.scope.shopDb);
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Recycle bin unavailable.');
    }
  });

  app.post('/api/owner/recycle-bin/restore', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await restoreOwnerRecycleBinItem(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        kind: body.kind,
        recordId: body.recordId,
      })) as RestoreWriteResult;
      if (res.status === 'restored') {
        return c.json({
          success: true,
          data: { kind: res.kind, recordId: res.recordId, auditEventId: res.auditEventId },
        }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      if (res.status === 'not-found') return c.json({ success: false, message: res.message }, 404);
      return unavailable(c, 'Could not restore record.');
    } catch {
      return unavailable(c, 'Could not restore record.');
    }
  });

  // --- Live Operational Alerts ---
  app.get('/api/owner/alerts', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const data = await readOwnerOperationalAlerts(ctx.scope.shopDb);
      return c.json({ success: true, data }, 200);
    } catch {
      return unavailable(c, 'Operational alerts unavailable.');
    }
  });

  app.post('/api/owner/alerts/acknowledge', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Invalid JSON.' }, 400);
    try {
      const res = (await acknowledgeOwnerAlert(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        alertKey: body.alertKey,
        snoozeMinutes: (body.snoozeMinutes ?? 0) as number,
      })) as AlertAckResult;
      if (res.status === 'acknowledged') {
        return c.json({ success: true, data: { alertKey: res.alertKey, snoozeUntilMs: res.snoozeUntilMs } }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'Could not acknowledge alert.');
    } catch {
      return unavailable(c, 'Could not acknowledge alert.');
    }
  });
}
