/**
 * M09 (M13-W3b TypeScript): Owner SMS Alerts & Due/Loan Reminder HTTP routes.
 *
 * - Flag-gated fail-closed (`OWNER_SETTINGS_ENABLED` + `OWNER_WRITE_GRANTS_ENABLED`).
 * - Zero URL query string parsing (all inputs in JSON body).
 * - Never exposes Worker SMS API keys or secrets; returns only secret-free gateway readiness.
 * - Verifies payload validity, SQL-time write access, and `operationId` idempotency BEFORE
 *   calling any external paid SMS gateway endpoint.
 */
import type {
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
} from '../types/worker-env.js';
import {
  clearOwnerSmsLogs,
  findOwnerSmsLogByOperationId,
  normalizeOwnerSmsPhone,
  readOwnerSmsLogs,
  readOwnerSmsSettings,
  recordOwnerSmsLog,
  saveOwnerSmsSettings,
  validateOwnerSmsRequestFields,
  verifyOwnerSmsWriteAccess,
} from '../db/m09-owner-sms.js';
import {
  getSmsGatewayStatus,
  sendBangladeshSmsMessage,
} from '../notifications/sms-provider.ts';

interface SmsSettingsLike {
  readonly providerId?: string;
  readonly senderId?: string;
  readonly [key: string]: unknown;
}

interface SmsSettingsSaveResult {
  readonly status?: string;
  readonly message?: string;
  readonly config?: unknown;
}

interface SmsFieldCheckResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly operationId?: string;
}

interface SmsLogEntryLike {
  readonly status?: string;
  readonly [key: string]: unknown;
}

interface SmsRecordLogResult {
  readonly status?: string;
  readonly message?: string;
  readonly entry?: SmsLogEntryLike;
}

interface SmsClearResult {
  readonly status?: string;
  readonly cleared?: number;
}

const SEND_MODES: ReadonlySet<string> = new Set(['gateway', 'queue', 'phone', 'copy']);
const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;

export function registerOwnerSmsRoutes(
  app: HonoRouteAppLike,
  {
    protectLogin,
    limitBody,
    currentOwnerContext,
    fetchImpl = globalThis.fetch,
  }: OwnerRouteInstallerDeps = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function' ||
    typeof currentOwnerContext !== 'function'
  ) {
    throw new TypeError('Trusted M09 Owner SMS route integration required');
  }

  const enabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_SETTINGS_ENABLED === 'true' &&
    c.env?.OWNER_WRITE_GRANTS_ENABLED === 'true';
  const unauth = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner session required.' }, 401);
  const denied = (c: HonoRouteContextLike): Response =>
    c.json({ success: false, message: 'Owner SMS access denied.' }, 403);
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

  async function enforceSmsGatewayLimit(
    c: HonoRouteContextLike,
    shopId: string | undefined,
  ): Promise<Response | null> {
    const limiter = c.env?.OWNER_SMS_LIMITER;
    if (typeof limiter?.limit !== 'function') return null;
    const rawIp = c.req.header('CF-Connecting-IP') ?? '';
    const ip = CLIENT_IP_RE.test(rawIp) ? rawIp.toLowerCase() : 'unidentified';
    const verdict = await limiter
      .limit({ key: `sms:${shopId || ip}`.slice(0, 128) })
      .catch(() => ({ success: false }));
    if (verdict?.success !== true) {
      return c.json(
        { success: false, message: 'SMS rate limit reached. Please wait a minute and try again.' },
        429,
      );
    }
    return null;
  }

  app.get('/api/owner/sms/settings', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const config = await readOwnerSmsSettings(ctx.scope.shopDb);
      const gateway = getSmsGatewayStatus(c.env);
      return c.json({ success: true, data: { config, gateway } }, 200);
    } catch {
      return unavailable(c, 'SMS settings unavailable.');
    }
  });

  app.post('/api/owner/sms/settings', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope) return unauth(c);
    const input = await readJsonBody(c);
    if (!input) return c.json({ success: false, message: 'Invalid SMS settings JSON.' }, 400);
    try {
      const res = (await saveOwnerSmsSettings(ctx.scope, {
        token: ctx.token,
        config: input.config ?? input,
      })) as SmsSettingsSaveResult;
      if (res.status === 'saved') {
        return c.json({
          success: true,
          data: { config: res.config, gateway: getSmsGatewayStatus(c.env) },
        }, 200);
      }
      if (res.status === 'invalid') return c.json({ success: false, message: res.message }, 400);
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'SMS settings save unavailable.');
    } catch {
      return unavailable(c, 'SMS settings save unavailable.');
    }
  });

  app.get('/api/owner/sms/logs', protectLogin, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.scope?.shopDb) return unauth(c);
    try {
      const logs = await readOwnerSmsLogs(ctx.scope.shopDb, { limit: 150 });
      return c.json({
        success: true,
        data: { logs, gateway: getSmsGatewayStatus(c.env) },
      }, 200);
    } catch {
      return unavailable(c, 'SMS logs unavailable.');
    }
  });

  app.post('/api/owner/sms/send', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token || !ctx.scope?.shopDb) return unauth(c);
    const body = await readJsonBody(c);
    if (!body) return c.json({ success: false, message: 'Invalid SMS request JSON.' }, 400);

    const mode = typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'queue';
    if (!SEND_MODES.has(mode)) {
      return c.json({ success: false, message: 'Invalid SMS send mode.' }, 400);
    }

    const fieldCheck = validateOwnerSmsRequestFields(body) as SmsFieldCheckResult;
    if (!fieldCheck.ok) {
      return c.json({ success: false, message: fieldCheck.message }, 400);
    }

    const gateway = getSmsGatewayStatus(c.env);
    let deliveryStatus = 'queued_provider_pending';
    let providerId = 'none';
    let providerMessageId = '';
    let errorText = '';
    let dispatched = false;
    let gatewayFailed = false;

    try {
      if (mode === 'phone') {
        deliveryStatus = 'sent_via_phone';
      } else if (mode === 'copy') {
        deliveryStatus = 'copied';
      } else if (mode === 'queue') {
        const cfg = (await readOwnerSmsSettings(ctx.scope.shopDb)) as SmsSettingsLike;
        deliveryStatus = 'queued_provider_pending';
        providerId = cfg.providerId || 'none';
      } else if (mode === 'gateway') {
        const normalizedPhone = normalizeOwnerSmsPhone(body.phone);
        if (!normalizedPhone) {
          return c.json({
            success: false,
            message: 'Valid Bangladesh mobile number (01XXXXXXXXX) is required for SMS gateway.',
          }, 400);
        }

        // Fence unauthorized/revoked sessions BEFORE any idempotency lookup or external paid SMS HTTP call
        const canWrite = await verifyOwnerSmsWriteAccess(ctx.scope, ctx.token, ctx.isStaff === true);
        if (!canWrite) return denied(c);

        // Short-circuit retried operationIds BEFORE calling the paid external SMS gateway
        if (fieldCheck.operationId) {
          const prior = (await findOwnerSmsLogByOperationId(
            ctx.scope.shopDb,
            fieldCheck.operationId,
          )) as SmsLogEntryLike | null;
          if (prior) {
            return c.json({
              success: true,
              data: {
                entry: prior,
                dispatched: false,
                queued: prior.status === 'queued_provider_pending',
                replayed: true,
                gateway,
              },
            }, 200);
          }
        }

        const rateBlocked = await enforceSmsGatewayLimit(c, ctx.scope?.shopId);
        if (rateBlocked) return rateBlocked;

        const cfg = (await readOwnerSmsSettings(ctx.scope.shopDb)) as SmsSettingsLike;
        if (!gateway.configured) {
          deliveryStatus = 'queued_provider_pending';
          providerId = cfg.providerId || 'none';
        } else {
          const sendRes = await sendBangladeshSmsMessage(
            c.env,
            {
              mobile: normalizedPhone,
              message: body.message,
              senderId: cfg.senderId || '',
              referenceId: typeof body.operationId === 'string' ? body.operationId : '',
            },
            { fetchImpl },
          );
          providerId =
            sendRes.provider && sendRes.provider !== 'disabled'
              ? sendRes.provider
              : gateway.provider;
          if (sendRes.sent) {
            deliveryStatus = 'sent_via_gateway';
            providerMessageId = sendRes.providerMessageId || '';
            dispatched = true;
          } else {
            deliveryStatus = 'failed';
            errorText = sendRes.error || 'SMS_SEND_FAILED';
            gatewayFailed = true;
          }
        }
      }

      const logged = (await recordOwnerSmsLog(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
        isStaff: ctx.isStaff === true,
        payload: {
          operationId: body.operationId,
          partyId: body.partyId,
          partyName: body.partyName,
          role: body.role,
          phone: body.phone,
          alertType: body.alertType,
          language: body.language,
          message: body.message,
          status: deliveryStatus,
          providerId,
          providerMessageId,
          error: errorText,
        },
      })) as SmsRecordLogResult;

      if (logged.status === 'invalid') return c.json({ success: false, message: logged.message }, 400);
      if (logged.status === 'denied') return denied(c);
      if (gatewayFailed) {
        return c.json({
          success: false,
          message: 'SMS gateway rejected or failed delivery; logged in outbox.',
          data: { entry: logged.entry, dispatched: false, gateway },
        }, 502);
      }

      return c.json({
        success: true,
        data: {
          entry: logged.entry,
          dispatched,
          queued: deliveryStatus === 'queued_provider_pending',
          replayed: logged.status === 'replayed',
          gateway,
        },
      }, logged.status === 'created' ? 201 : 200);
    } catch {
      return unavailable(c, 'SMS dispatch unavailable.');
    }
  });

  app.post('/api/owner/sms/logs/clear', protectLogin, limitBody, async (c) => {
    if (!enabled(c)) return c.notFound();
    const ctx = await currentOwnerContext(c);
    if (!ctx || !ctx.token) return unauth(c);
    if (ctx.isStaff === true) return denied(c);
    if (!ctx.scope) return unauth(c);
    try {
      const res = (await clearOwnerSmsLogs(ctx.scope, {
        token: ctx.token,
        ownerSubject: ctx.ownerSubject,
      })) as SmsClearResult;
      if (res.status === 'cleared') {
        return c.json({ success: true, data: { cleared: res.cleared } }, 200);
      }
      if (res.status === 'denied') return denied(c);
      return unavailable(c, 'SMS outbox clear unavailable.');
    } catch {
      return unavailable(c, 'SMS outbox clear unavailable.');
    }
  });
}
