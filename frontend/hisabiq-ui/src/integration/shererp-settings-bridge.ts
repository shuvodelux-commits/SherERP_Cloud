/**
 * Live SherERP Cloud bridge for Owner Settings, Invoice Design, and Quick-PIN / Trusted Devices.
 * Maps HisabIQ Settings sections to flat D1 settings keys accepted by POST /api/owner/settings,
 * hydrates extended D1 keys back into TenantSettingsProvider & InvoiceStudio, and executes
 * live Quick-PIN setup, refresh, and disable calls against /api/owner/trusted-device/*.
 */

export interface SherErpQuickPinStatus {
  readonly configured: boolean;
  readonly mobileKey: string | null;
  readonly updatedAtMs: number | null;
  readonly lockedUntilMs: number;
  readonly hasTrustedDevice: boolean;
}

export interface SherErpTrustedDeviceRow {
  readonly deviceId: string;
  readonly deviceLabel: string;
  readonly mobileKey: string;
  readonly createdAtMs: number;
  readonly lastUsedAtMs: number;
  readonly expiresAtMs: number;
  readonly status: string;
}

export interface SherErpBridgeResult<T = unknown> {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: T;
  readonly error?: string;
}

export interface SherErpInvoiceStudioHydratedDesign {
  readonly paper?: 'A4' | '80 mm' | '58 mm' | 'Pad';
  readonly design?: string;
  readonly language?: 'en' | 'mixed' | 'bn';
  readonly accent?: string;
  readonly padOffsetMm?: number;
  readonly showLogo?: boolean;
  readonly footer?: string;
  readonly prefix?: string;
  readonly copies?: number;
  readonly content?: Record<string, unknown>;
}

const DEFAULT_PIN_STATUS: SherErpQuickPinStatus = {
  configured: false,
  mobileKey: null,
  updatedAtMs: null,
  lockedUntilMs: 0,
  hasTrustedDevice: false,
};

let hydratedQuickPin: SherErpQuickPinStatus = { ...DEFAULT_PIN_STATUS };
let rawSettingsSnapshot: Record<string, string> = {};
const quickPinSubscribers = new Set<(status: SherErpQuickPinStatus) => void>();

function notifyQuickPin(): void {
  for (const fn of quickPinSubscribers) {
    try { fn(hydratedQuickPin); } catch { /* isolate listener */ }
  }
}

export function getHydratedSherErpQuickPinStatus(): SherErpQuickPinStatus {
  return hydratedQuickPin;
}

export function setHydratedSherErpQuickPinStatus(next: Partial<SherErpQuickPinStatus>): void {
  hydratedQuickPin = {
    ...hydratedQuickPin,
    ...next,
  };
  notifyQuickPin();
}

export function subscribeSherErpQuickPinStatus(
  listener: (status: SherErpQuickPinStatus) => void,
): () => void {
  quickPinSubscribers.add(listener);
  return () => { quickPinSubscribers.delete(listener); };
}

export function setRawSherErpSettingsMap(map: Record<string, unknown>): void {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === 'string') clean[k] = v;
    else if (v !== null && v !== undefined) clean[k] = String(v);
  }
  rawSettingsSnapshot = clean;
}

export function getRawSherErpSettingsMap(): Readonly<Record<string, string>> {
  return rawSettingsSnapshot;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v).trim();
}

function safeJsonParse(raw: string | undefined): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return asRecord(parsed);
  } catch {
    return null;
  }
}

async function fetchJson<T = unknown>(
  path: string,
  init: RequestInit,
): Promise<SherErpBridgeResult<T>> {
  try {
    const res = await fetch(path, {
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers || {}),
      },
      ...init,
    });
    const body = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (!res.ok || body?.success === false) {
      return {
        ok: false,
        status: res.status,
        error: asString(body?.message ?? body?.error) || `Request failed (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      status: res.status,
      data: (body?.data ?? body) as T,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error.',
    };
  }
}

export function normalizePaperForD1(rawPaper: string): 'A4' | '80mm' | '58mm' | 'Pad' {
  const lower = rawPaper.trim().toLowerCase();
  if (lower === '58mm' || lower === '58 mm') return '58mm';
  if (lower === '80mm' || lower === '80 mm') return '80mm';
  if (lower === 'pad' || lower === 'business pad') return 'Pad';
  return 'A4';
}

export function normalizePaperForUi(rawPaper: string): 'A4' | '80 mm' | '58 mm' | 'Pad' {
  const lower = rawPaper.trim().toLowerCase();
  if (lower === '58mm' || lower === '58 mm') return '58 mm';
  if (lower === '80mm' || lower === '80 mm') return '80 mm';
  if (lower === 'pad' || lower === 'business pad') return 'Pad';
  return 'A4';
}

export function buildFlatOwnerSettingsPayload(
  section: string,
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (section === 'business') {
    const name = asString(value.name);
    const out: Record<string, unknown> = {
      'Shop Name Bangla': asString(value.nameBn),
      'Phone 1': asString(value.phone),
      'Address': asString(value.address),
      'Business Settings JSON': JSON.stringify({
        type: asString(value.type),
        email: asString(value.email),
        bin: asString(value.bin),
        currency: asString(value.currency) || 'BDT',
        fiscalStart: asString(value.fiscalStart) || 'July',
        timezone: asString(value.timezone) || 'Asia/Dhaka',
      }),
    };
    if (name) out['Shop Name'] = name;
    return out;
  }

  if (section === 'invoices') {
    const design = asRecord(value.design);
    const rawPaper = asString(design?.paper ?? value.paper);
    const d1Paper = normalizePaperForD1(rawPaper);
    const footer = asString(design?.footer ?? value.footer);
    const langRaw = asString(design?.language ?? value.language).toLowerCase();
    const d1Lang =
      langRaw === 'bn' || langRaw === 'bangla'
        ? 'bn'
        : langRaw === 'en' || langRaw === 'english'
          ? 'en'
          : 'mixed';
    const out: Record<string, unknown> = {
      'Receipt Size': d1Paper === 'Pad' ? 'A4' : d1Paper,
      'Invoice Footer': footer,
      'Invoice Language': d1Lang,
      'Invoice Show Bangla': d1Lang !== 'en',
      'Invoice Show Logo': Boolean(design?.showLogo ?? value.showLogo ?? true),
    };
    const templateSlug = asString(design?.design ?? design?.template ?? value.designId).toLowerCase();
    if (/^[a-z0-9_-]{1,40}$/i.test(templateSlug)) {
      out['Invoice Design'] = templateSlug;
    }
    const accent = asString(design?.accent ?? value.accent);
    if (/^#[0-9a-fA-F]{6}$/.test(accent)) {
      out['Invoice Accent'] = accent.toLowerCase();
    }
    if (typeof value.padOffsetMm === 'number' || typeof design?.padOffsetMm === 'number') {
      const n = Number(design?.padOffsetMm ?? value.padOffsetMm);
      if (Number.isFinite(n) && n >= 0 && n <= 100) {
        out['Invoice Pad Offset'] = Math.round(n);
      }
    }
    const prefix = asString(value.prefix);
    if (prefix && prefix.length <= 24) {
      out['Invoice Prefix'] = prefix;
    }
    if (typeof value.copies === 'number' && Number.isInteger(value.copies) && value.copies >= 1 && value.copies <= 10) {
      out['Invoice Copies'] = value.copies;
    }
    if (asRecord(value.content) || asRecord(design?.content)) {
      out['Invoice Content JSON'] = JSON.stringify({
        paper: rawPaper || 'A4',
        ...(asRecord(value.content) ?? asRecord(design?.content) ?? {}),
      });
    }
    if (asRecord(value.numbering)) {
      out['Invoice Numbering JSON'] = JSON.stringify(value.numbering);
    }
    return out;
  }

  const jsonKeyBySection: Record<string, string> = {
    sales: 'Sales Settings JSON',
    products: 'Products Settings JSON',
    purchases: 'Purchases Settings JSON',
    money: 'Money Settings JSON',
    notifications: 'Notifications Settings JSON',
    terminology: 'Terminology Settings JSON',
    interface: 'Interface Settings JSON',
  };
  const jsonKey = jsonKeyBySection[section];
  if (jsonKey) {
    return { [jsonKey]: JSON.stringify(value) };
  }
  return {};
}

export async function saveSherErpSettingsFlat(
  payload: Record<string, unknown>,
): Promise<SherErpBridgeResult<string>> {
  if (Object.keys(payload).length === 0) {
    return { ok: true, status: 200, data: 'No changes.' };
  }
  const res = await fetchJson<string>('/api/owner/settings', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (res.ok) {
    const next = { ...rawSettingsSnapshot };
    for (const [k, v] of Object.entries(payload)) {
      next[k] = typeof v === 'string' ? v : String(v);
    }
    rawSettingsSnapshot = next;
  }
  return res;
}

export function extractHydratedInvoiceStudioDesign(
  rawMap: Readonly<Record<string, string>> = rawSettingsSnapshot,
): SherErpInvoiceStudioHydratedDesign {
  const contentJson = safeJsonParse(rawMap['Invoice Content JSON']);
  const paperRaw = asString(contentJson?.paper) || asString(rawMap['Receipt Size']) || 'A4';
  const langRaw = asString(rawMap['Invoice Language']).toLowerCase();
  const language: 'en' | 'mixed' | 'bn' =
    langRaw === 'bn' ? 'bn' : langRaw === 'en' ? 'en' : 'mixed';
  const accentRaw = asString(rawMap['Invoice Accent']);
  const padOffset = Number(rawMap['Invoice Pad Offset']);
  const copies = Number(rawMap['Invoice Copies']);
  const showLogoRaw = asString(rawMap['Invoice Show Logo']).toLowerCase();
  return {
    paper: normalizePaperForUi(paperRaw),
    design: asString(rawMap['Invoice Design']) || undefined,
    language,
    accent: /^#[0-9a-fA-F]{6}$/.test(accentRaw) ? accentRaw.toLowerCase() : undefined,
    padOffsetMm: Number.isFinite(padOffset) && padOffset >= 0 && padOffset <= 100 ? padOffset : undefined,
    showLogo: showLogoRaw === '' ? undefined : showLogoRaw !== 'false',
    footer: rawMap['Invoice Footer'] !== undefined ? rawMap['Invoice Footer'] : undefined,
    prefix: asString(rawMap['Invoice Prefix']) || undefined,
    copies: Number.isInteger(copies) && copies >= 1 && copies <= 10 ? copies : undefined,
    content: contentJson ?? undefined,
  };
}

export function extractHydratedSectionJson(
  section: string,
  rawMap: Readonly<Record<string, string>> = rawSettingsSnapshot,
): Record<string, unknown> | null {
  const jsonKeyBySection: Record<string, string> = {
    business: 'Business Settings JSON',
    sales: 'Sales Settings JSON',
    products: 'Products Settings JSON',
    purchases: 'Purchases Settings JSON',
    money: 'Money Settings JSON',
    notifications: 'Notifications Settings JSON',
    terminology: 'Terminology Settings JSON',
    interface: 'Interface Settings JSON',
    numbering: 'Invoice Numbering JSON',
  };
  const key = jsonKeyBySection[section];
  return key ? safeJsonParse(rawMap[key]) : null;
}

// --- Live Quick-PIN & Trusted Device APIs ---

export async function refreshSherErpTrustedDevicesAndPin(): Promise<
  SherErpBridgeResult<{
    devices: SherErpTrustedDeviceRow[];
    quickPin: SherErpQuickPinStatus;
  }>
> {
  const res = await fetchJson<Record<string, unknown>>('/api/owner/trusted-devices', {
    method: 'GET',
  });
  if (!res.ok || !res.data) {
    return { ok: false, status: res.status, error: res.error };
  }
  const body = asRecord(res.data) ?? {};
  const rawDevices = Array.isArray(body.devices) ? body.devices : [];
  const devices: SherErpTrustedDeviceRow[] = [];
  for (const item of rawDevices) {
    const r = asRecord(item);
    if (!r) continue;
    const deviceId = asString(r.deviceId ?? r.device_id ?? r.id);
    if (!deviceId) continue;
    devices.push({
      deviceId,
      deviceLabel: asString(r.deviceLabel ?? r.device_label) || 'Trusted Browser',
      mobileKey: asString(r.mobileKey ?? r.mobile_key),
      createdAtMs: Number(r.createdAtMs ?? r.created_at_ms) || Date.now(),
      lastUsedAtMs: Number(r.lastSeenAtMs ?? r.lastUsedAtMs ?? r.last_seen_at_ms ?? r.createdAtMs) || Date.now(),
      expiresAtMs: Number(r.expiresAtMs ?? r.expires_at_ms) || 0,
      status: asString(r.status) || 'Active',
    });
  }
  const qp = asRecord(body.quickPin);
  const nextStatus: SherErpQuickPinStatus = {
    configured: Boolean(qp?.configured),
    mobileKey: typeof qp?.mobileKey === 'string' && qp.mobileKey ? qp.mobileKey : null,
    updatedAtMs: typeof qp?.updatedAtMs === 'number' ? qp.updatedAtMs : null,
    lockedUntilMs: typeof qp?.lockedUntilMs === 'number' ? qp.lockedUntilMs : 0,
    hasTrustedDevice: Boolean(body.hasTrustedDevice),
  };
  hydratedQuickPin = nextStatus;
  notifyQuickPin();
  return { ok: true, status: res.status, data: { devices, quickPin: nextStatus } };
}

export async function setupSherErpQuickPinAndDevice(input: {
  mobile: string;
  pin: string;
  deviceLabel?: string;
}): Promise<SherErpBridgeResult<{ deviceId: string; mobileKey: string; expiresAtMs: number }>> {
  const res = await fetchJson<{ deviceId: string; mobileKey: string; expiresAtMs: number }>(
    '/api/owner/trusted-device/setup',
    {
      method: 'POST',
      body: JSON.stringify({
        mobile: input.mobile.trim(),
        pin: input.pin.trim(),
        deviceLabel: (input.deviceLabel || '').trim() || undefined,
      }),
    },
  );
  if (res.ok && res.data) {
    hydratedQuickPin = {
      configured: true,
      mobileKey: res.data.mobileKey || input.mobile.trim(),
      updatedAtMs: Date.now(),
      lockedUntilMs: 0,
      hasTrustedDevice: true,
    };
    notifyQuickPin();
  }
  return res;
}

export async function disableSherErpQuickPin(): Promise<SherErpBridgeResult<{ disabled: boolean }>> {
  const res = await fetchJson<{ disabled: boolean }>('/api/owner/trusted-device/disable', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  if (res.ok) {
    hydratedQuickPin = {
      configured: false,
      mobileKey: null,
      updatedAtMs: null,
      lockedUntilMs: 0,
      hasTrustedDevice: false,
    };
    notifyQuickPin();
  }
  return res;
}
