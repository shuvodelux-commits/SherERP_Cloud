/**
 * SherERP_Cloud D1 Settings Hydration & Persistence Adapter for Dashboard Layout (#567).
 *
 * - Reads `HisabIQ Dashboard Layout v1` from `/api/owner/settings` (same-origin HttpOnly cookie)
 *   with IndexedDB offline snapshot fallback and 401/403 fail-closed behavior.
 * - Persists widget order & visibility via `POST /api/owner/settings/dashboard-layout`.
 * - Scopes browser storage keys by `tenantId:userId` for multi-shop / multi-user isolation.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';
import type { DashboardWidget, DashboardWidgetId } from '../types/erp.ts';

export const DASHBOARD_LAYOUT_SETTING_KEY = 'HisabIQ Dashboard Layout v1';
export const DASHBOARD_LAYOUT_STORAGE_KEY = 'hisabiq.dashboard.layout.v1';
export const DASHBOARD_LAYOUT_SNAPSHOT_KEY = 'shererp_dashboard_layout_v1';

export interface SherErpDashboardLayoutItem {
  readonly id: string;
  readonly visible: boolean;
}

export interface DashboardLayoutIoOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

export interface FetchDashboardLayoutResult {
  readonly source: 'live' | 'offline-cache' | 'unauthorized' | 'empty';
  readonly layout: SherErpDashboardLayoutItem[] | null;
}

export interface SaveDashboardLayoutResult {
  readonly ok: boolean;
  readonly status: number;
  readonly layout?: SherErpDashboardLayoutItem[];
  readonly message?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function dashboardLayoutStorageKey(tenantId?: string, userId?: string): string {
  const t = typeof tenantId === 'string' ? tenantId.trim() : '';
  const u = typeof userId === 'string' ? userId.trim() : '';
  return t && u ? `${DASHBOARD_LAYOUT_STORAGE_KEY}:${t}:${u}` : DASHBOARD_LAYOUT_STORAGE_KEY;
}

export function normalizeDashboardLayoutItems(raw: unknown): SherErpDashboardLayoutItem[] | null {
  const source = typeof raw === 'string'
    ? (() => {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      })()
    : raw;
  if (!Array.isArray(source)) return null;
  const seen = new Set<string>();
  const out: SherErpDashboardLayoutItem[] = [];
  for (const item of source) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id || seen.has(id) || typeof rec.visible !== 'boolean') continue;
    seen.add(id);
    out.push({ id, visible: rec.visible });
  }
  return out.length > 0 ? out : null;
}

export function mergeDashboardLayout(
  defaults: readonly DashboardWidget[],
  saved: readonly { id: string; visible: boolean }[] | null | undefined,
): DashboardWidget[] {
  if (!Array.isArray(saved) || saved.length === 0) return [...defaults];
  const byId = new Map<DashboardWidgetId, DashboardWidget>(defaults.map(w => [w.id, w]));
  const seen = new Set<DashboardWidgetId>();
  const restored: DashboardWidget[] = [];
  for (const item of saved) {
    if (!item || typeof item.id !== 'string' || typeof item.visible !== 'boolean') continue;
    const base = byId.get(item.id as DashboardWidgetId);
    if (!base || seen.has(base.id)) continue;
    seen.add(base.id);
    restored.push({ ...base, visible: item.visible });
  }
  for (const w of defaults) {
    if (!seen.has(w.id)) restored.push(w);
  }
  return restored;
}

function extractLayoutFromSettingsResponse(body: unknown): SherErpDashboardLayoutItem[] | null {
  const outer = asRecord(body);
  const data = asRecord(outer?.data) ?? outer;
  const settingsMap = asRecord(data?.settings) ?? data;
  if (!settingsMap) return null;
  return normalizeDashboardLayoutItems(settingsMap[DASHBOARD_LAYOUT_SETTING_KEY]);
}

async function readOfflineCachedLayout(db: SherErpOfflineDb): Promise<SherErpDashboardLayoutItem[] | null> {
  try {
    const direct = await db.getSnapshot<SherErpDashboardLayoutItem[]>(DASHBOARD_LAYOUT_SNAPSHOT_KEY);
    const directNorm = normalizeDashboardLayoutItems(direct?.data);
    if (directNorm) return directNorm;
    const bundle = await db.getSnapshot<Record<string, unknown>>('shererp_exact_ui_live_bundle');
    const bundleSettings = asRecord(bundle?.data?.settings);
    const innerMap = asRecord(bundleSettings?.settings) ?? bundleSettings;
    if (innerMap) {
      return normalizeDashboardLayoutItems(innerMap[DASHBOARD_LAYOUT_SETTING_KEY]);
    }
  } catch {
    // ignore IndexedDB errors
  }
  return null;
}

export async function fetchSherErpDashboardLayout(
  options: DashboardLayoutIoOptions = {},
): Promise<FetchDashboardLayoutResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  if (!checkOnline() || !fetchImpl) {
    const cached = await readOfflineCachedLayout(db);
    return cached
      ? { source: 'offline-cache', layout: cached }
      : { source: 'empty', layout: null };
  }

  let res: Response;
  try {
    res = await fetchImpl('/api/owner/settings', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
  } catch {
    const cached = await readOfflineCachedLayout(db);
    return cached
      ? { source: 'offline-cache', layout: cached }
      : { source: 'empty', layout: null };
  }

  if (res.status === 401 || res.status === 403) {
    return { source: 'unauthorized', layout: null };
  }
  if (!res.ok) {
    const cached = await readOfflineCachedLayout(db);
    return cached
      ? { source: 'offline-cache', layout: cached }
      : { source: 'empty', layout: null };
  }

  const body = await res.json().catch(() => null);
  const layout = extractLayoutFromSettingsResponse(body);
  if (!layout) {
    return { source: 'empty', layout: null };
  }
  await db.putSnapshot(DASHBOARD_LAYOUT_SNAPSHOT_KEY, layout).catch(() => {});
  return { source: 'live', layout };
}

export async function saveSherErpDashboardLayout(
  layout: readonly SherErpDashboardLayoutItem[],
  options: DashboardLayoutIoOptions = {},
): Promise<SaveDashboardLayoutResult> {
  const normalized = normalizeDashboardLayoutItems(layout);
  if (!normalized) {
    return { ok: false, status: 400, message: 'Invalid dashboard layout.' };
  }
  const db = options.db ?? getBrowserOfflineDb();
  await db.putSnapshot(DASHBOARD_LAYOUT_SNAPSHOT_KEY, normalized).catch(() => {});

  const fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  if (!checkOnline() || !fetchImpl) {
    return { ok: false, status: 0, layout: normalized, message: 'Offline — saved locally on this device.' };
  }

  try {
    const res = await fetchImpl('/api/owner/settings/dashboard-layout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ layout: normalized }),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const ok = res.ok && body.success !== false;
    const dataRec = asRecord(body.data);
    const confirmed = normalizeDashboardLayoutItems(dataRec?.layout) ?? normalized;
    if (ok) {
      await db.putSnapshot(DASHBOARD_LAYOUT_SNAPSHOT_KEY, confirmed).catch(() => {});
    }
    return {
      ok,
      status: res.status,
      layout: confirmed,
      message: typeof body.message === 'string' ? body.message : undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      layout: normalized,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}
