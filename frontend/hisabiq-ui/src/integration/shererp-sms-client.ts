/**
 * Live SherERP_Cloud HTTP Client for SMS Alerts, Templates & Delivery Logs.
 *
 * - Communicates exclusively over same-origin HttpOnly cookie `/api/owner/sms/*`.
 * - Fails closed on 401/403 without leaking cached entries.
 * - Never sends or receives SMS provider secrets.
 */
import type {
  SmsAlertConfig,
  SmsAlertTypeId,
  SmsLanguage,
  SmsOutboxEntry,
} from '../notifications/smsReminderEngine.ts';
import type { PartyRole } from '../types/erp.ts';

export interface SmsGatewayStatus {
  readonly configured: boolean;
  readonly provider: string;
  readonly hasApiKey: boolean;
  readonly hasSenderId: boolean;
  readonly hasCustomUrl: boolean;
}

export interface SmsClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

export interface FetchSmsBootstrapResult {
  readonly source: 'live' | 'unauthorized' | 'offline' | 'unavailable';
  readonly config: SmsAlertConfig | null;
  readonly logs: readonly SmsOutboxEntry[];
  readonly gateway: SmsGatewayStatus | null;
}

export interface SaveSmsConfigResult {
  readonly ok: boolean;
  readonly status: number;
  readonly config?: SmsAlertConfig;
  readonly gateway?: SmsGatewayStatus;
  readonly message?: string;
}

export interface DispatchSmsReminderInput {
  readonly operationId?: string;
  readonly mode: 'gateway' | 'queue' | 'phone' | 'copy';
  readonly partyId: string;
  readonly partyName: string;
  readonly role: PartyRole;
  readonly phone: string | null;
  readonly alertType: SmsAlertTypeId;
  readonly language: SmsLanguage;
  readonly message: string;
}

export interface DispatchSmsReminderResult {
  readonly ok: boolean;
  readonly status: number;
  readonly dispatched?: boolean;
  readonly queued?: boolean;
  readonly entry?: SmsOutboxEntry;
  readonly gateway?: SmsGatewayStatus;
  readonly message?: string;
}

export interface ClearSmsLogsResult {
  readonly ok: boolean;
  readonly status: number;
  readonly cleared?: number;
  readonly message?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function resolveFetch(options: SmsClientOptions): typeof fetch | null {
  try {
    if (typeof options.fetchImpl === 'function') return options.fetchImpl;
    if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
    return null;
  } catch {
    return null;
  }
}

function resolveIsOnline(options: SmsClientOptions): boolean {
  try {
    if (typeof options.isOnline === 'function') return Boolean(options.isOnline());
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

function parseGateway(raw: unknown): SmsGatewayStatus | null {
  const r = asRecord(raw);
  if (!r) return null;
  return {
    configured: Boolean(r.configured),
    provider: typeof r.provider === 'string' ? r.provider : 'none',
    hasApiKey: Boolean(r.hasApiKey),
    hasSenderId: Boolean(r.hasSenderId),
    hasCustomUrl: Boolean(r.hasCustomUrl),
  };
}

export async function fetchSherErpSmsBootstrap(
  options: SmsClientOptions = {},
): Promise<FetchSmsBootstrapResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { source: 'offline', config: null, logs: [], gateway: null };
  }
  try {
    const [settingsRes, logsRes] = await Promise.all([
      fetchImpl('/api/owner/sms/settings', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }),
      fetchImpl('/api/owner/sms/logs', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      }),
    ]);

    if (
      settingsRes.status === 401 ||
      settingsRes.status === 403 ||
      logsRes.status === 401 ||
      logsRes.status === 403
    ) {
      return { source: 'unauthorized', config: null, logs: [], gateway: null };
    }
    if (!settingsRes.ok && !logsRes.ok) {
      return { source: 'unavailable', config: null, logs: [], gateway: null };
    }

    const settingsBody = settingsRes.ok
      ? asRecord(await settingsRes.json().catch(() => null))
      : null;
    const logsBody = logsRes.ok
      ? asRecord(await logsRes.json().catch(() => null))
      : null;

    const settingsData = asRecord(settingsBody?.data);
    const logsData = asRecord(logsBody?.data);

    const config = settingsData?.config ? (settingsData.config as SmsAlertConfig) : null;
    const logs = Array.isArray(logsData?.logs) ? (logsData.logs as SmsOutboxEntry[]) : [];
    const gateway = parseGateway(settingsData?.gateway ?? logsData?.gateway);

    return { source: 'live', config, logs, gateway };
  } catch {
    return { source: 'unavailable', config: null, logs: [], gateway: null };
  }
}

export async function saveSherErpSmsConfig(
  config: SmsAlertConfig,
  options: SmsClientOptions = {},
): Promise<SaveSmsConfigResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { ok: false, status: 0, message: 'Offline — saved locally on this device.' };
  }
  try {
    const res = await fetchImpl('/api/owner/sms/settings', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ config }),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const data = asRecord(body.data);
    return {
      ok: Boolean(res.ok) && body.success !== false,
      status: Number(res.status) || 0,
      config: data?.config ? (data.config as SmsAlertConfig) : undefined,
      gateway: parseGateway(data?.gateway) ?? undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function dispatchSherErpSmsReminder(
  input: DispatchSmsReminderInput,
  options: SmsClientOptions = {},
): Promise<DispatchSmsReminderResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { ok: false, status: 0, message: 'Offline — logged locally on this device.' };
  }
  try {
    const res = await fetchImpl('/api/owner/sms/send', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        operationId: input.operationId || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : undefined),
        mode: input.mode,
        partyId: input.partyId,
        partyName: input.partyName,
        role: input.role,
        phone: input.phone,
        alertType: input.alertType,
        language: input.language,
        message: input.message,
      }),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const data = asRecord(body.data);
    return {
      ok: Boolean(res.ok) && body.success !== false,
      status: Number(res.status) || 0,
      dispatched: typeof data?.dispatched === 'boolean' ? data.dispatched : undefined,
      queued: typeof data?.queued === 'boolean' ? data.queued : undefined,
      entry: data?.entry ? (data.entry as SmsOutboxEntry) : undefined,
      gateway: parseGateway(data?.gateway) ?? undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export async function clearSherErpSmsLogs(
  options: SmsClientOptions = {},
): Promise<ClearSmsLogsResult> {
  const fetchImpl = resolveFetch(options);
  if (!resolveIsOnline(options) || !fetchImpl) {
    return { ok: false, status: 0, message: 'Offline — cleared locally on this device.' };
  }
  try {
    const res = await fetchImpl('/api/owner/sms/logs/clear', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({}),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const data = asRecord(body.data);
    return {
      ok: Boolean(res.ok) && body.success !== false,
      status: Number(res.status) || 0,
      cleared: typeof data?.cleared === 'number' ? data.cleared : undefined,
      message: typeof body.message === 'string' ? body.message : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}
