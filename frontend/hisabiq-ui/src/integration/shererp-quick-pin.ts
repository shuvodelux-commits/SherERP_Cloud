/**
 * Owner Quick-PIN status readback & atomic disable client for HisabIQ Settings.
 *
 * Mirrors PR #1010 backend routes in `src/modules/m04-owner-quick-pin-routes.js`:
 * - `GET /api/owner/trusted-devices` -> `{ success, devices, hasTrustedDevice, quickPin }`
 * - `POST /api/owner/trusted-device/disable` -> `{ success, disabled: true }`
 *
 * Pure and dependency-free so both Vite/TypeScript and Node unit tests execute it directly.
 */

export interface SherErpQuickPinStatus {
  configured: boolean;
  mobileKey: string | null;
  updatedAtMs: number | null;
  lockedUntilMs: number;
}

export interface SherErpTrustedDeviceItem {
  deviceId: string;
  deviceLabel: string;
  status: string;
  mobileKey?: string;
  securityEpoch?: number;
  createdAtMs?: number;
  lastSeenAtMs?: number;
  expiresAtMs?: number;
  revokedAtMs?: number | null;
}

export interface SherErpQuickPinSnapshot {
  devices: SherErpTrustedDeviceItem[];
  hasTrustedDevice: boolean;
  quickPin: SherErpQuickPinStatus;
}

export interface SherErpQuickPinApiResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  message?: string;
}

export const EMPTY_QUICK_PIN_STATUS: SherErpQuickPinStatus = Object.freeze({
  configured: false,
  mobileKey: null,
  updatedAtMs: null,
  lockedUntilMs: 0,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function finiteNumberOrZero(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * Safely normalizes a `GET /api/owner/trusted-devices` JSON payload into a
 * typed `SherErpQuickPinSnapshot` (never exposes or expects `pin_hash`).
 */
export function parseSherErpQuickPinSnapshot(payload: unknown): SherErpQuickPinSnapshot {
  if (!isRecord(payload)) {
    return {
      devices: [],
      hasTrustedDevice: false,
      quickPin: { ...EMPTY_QUICK_PIN_STATUS },
    };
  }

  const rawQuickPin = isRecord(payload.quickPin) ? payload.quickPin : null;
  const configured = Boolean(rawQuickPin?.configured);
  const mobileKey =
    configured && typeof rawQuickPin?.mobileKey === 'string' && rawQuickPin.mobileKey.trim()
      ? rawQuickPin.mobileKey.trim()
      : null;

  const quickPin: SherErpQuickPinStatus = {
    configured,
    mobileKey,
    updatedAtMs: configured ? finiteNumberOrNull(rawQuickPin?.updatedAtMs) : null,
    lockedUntilMs: configured ? finiteNumberOrZero(rawQuickPin?.lockedUntilMs) : 0,
  };

  const rawDevices = Array.isArray(payload.devices) ? payload.devices : [];
  const devices: SherErpTrustedDeviceItem[] = [];
  for (const entry of rawDevices) {
    if (!isRecord(entry) || typeof entry.deviceId !== 'string' || !entry.deviceId.trim()) {
      continue;
    }
    const status = typeof entry.status === 'string' && entry.status.trim() ? entry.status.trim() : 'Active';
    devices.push({
      deviceId: entry.deviceId.trim(),
      deviceLabel:
        typeof entry.deviceLabel === 'string' && entry.deviceLabel.trim()
          ? entry.deviceLabel.trim()
          : 'Trusted Device',
      status,
      mobileKey:
        typeof entry.mobileKey === 'string' && entry.mobileKey.trim()
          ? entry.mobileKey.trim()
          : mobileKey || undefined,
      securityEpoch: finiteNumberOrNull(entry.securityEpoch) ?? undefined,
      createdAtMs: finiteNumberOrNull(entry.createdAtMs) ?? undefined,
      lastSeenAtMs: finiteNumberOrNull(entry.lastSeenAtMs) ?? undefined,
      expiresAtMs: finiteNumberOrNull(entry.expiresAtMs) ?? undefined,
      revokedAtMs: finiteNumberOrNull(entry.revokedAtMs),
    });
  }

  return {
    devices,
    hasTrustedDevice: Boolean(payload.hasTrustedDevice),
    quickPin,
  };
}

export async function fetchSherErpQuickPinSnapshot(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<SherErpQuickPinApiResult<SherErpQuickPinSnapshot>> {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0, message: 'Fetch API unavailable.' };
  }
  try {
    const res = await fetchImpl('/api/owner/trusted-devices', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || (isRecord(json) && json.success === false)) {
      const message =
        isRecord(json) && typeof json.message === 'string' && json.message.trim()
          ? json.message.trim()
          : `Could not load Quick-PIN status (HTTP ${res.status}).`;
      return { ok: false, status: res.status, message };
    }
    return {
      ok: true,
      status: res.status,
      data: parseSherErpQuickPinSnapshot(json),
    };
  } catch {
    return { ok: false, status: 0, message: 'Network error while loading Quick-PIN status.' };
  }
}

export async function disableSherErpQuickPin(
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<SherErpQuickPinApiResult<{ disabled: boolean }>> {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0, message: 'Fetch API unavailable.' };
  }
  try {
    const res = await fetchImpl('/api/owner/trusted-device/disable', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || (isRecord(json) && json.success === false)) {
      const message =
        isRecord(json) && typeof json.message === 'string' && json.message.trim()
          ? json.message.trim()
          : `Could not disable Quick-PIN (HTTP ${res.status}).`;
      return { ok: false, status: res.status, message };
    }
    return {
      ok: true,
      status: res.status,
      data: { disabled: Boolean(isRecord(json) ? json.disabled ?? true : true) },
    };
  } catch {
    return { ok: false, status: 0, message: 'Network error while disabling Quick-PIN.' };
  }
}
