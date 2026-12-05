/**
 * SherERP_Cloud D1 Settings Hydration & Persistence Adapter for Dashboard Layout (#567).
 *
 * - Reads `HisabIQ Dashboard Layout v1` from `/api/owner/settings` (same-origin HttpOnly cookie)
 *   with IndexedDB offline snapshot fallback and 401/403 fail-closed behavior.
 * - Persists widget order & visibility via `POST /api/owner/settings/dashboard-layout`.
 * - Scopes browser storage keys by `tenantId:userId` for multi-shop / multi-user isolation.
 * - Guards all browser/fixture/IndexedDB/fetch calls so synthetic QA harnesses never throw.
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

function resolveOfflineDb(options: DashboardLayoutIoOptions): SherErpOfflineDb | null {
  try {
    if (options.db) return options.db;
    if (typeof indexedDB === 'undefined') return null;
    return getBrowserOfflineDb();
  } catch {
    return null;
  }
}

function resolveFetch(options: DashboardLayoutIoOptions): typeof fetch | null {
  try {
    if (typeof options.fetchImpl === 'function') return options.fetchImpl;
    if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
    return null;
  } catch {
    return null;
  }
}

function resolveIsOnline(options: DashboardLayoutIoOptions): boolean {
  try {
    if (typeof options.isOnline === 'function') return Boolean(options.isOnline());
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
  } catch {
    return true;
  }
}

async function safeGetSnapshot<T>(db: SherErpOfflineDb | null, key: string): Promise<T | null> {
  if (!db || typeof db.getSnapshot !== 'function') return null;
  try {
    const rec = await db.getSnapshot<T>(key);
    return rec && rec.data !== undefined ? rec.data : null;
  } catch {
    return null;
  }
}

async function safePutSnapshot<T>(db: SherErpOfflineDb | null, key: string, data: T): Promise<void> {
  if (!db || typeof db.putSnapshot !== 'function') return;
  try {
    await db.putSnapshot<T>(key, data);
  } catch {
    // ignore storage/fixture errors
  }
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

async function readOfflineCachedLayout(db: SherErpOfflineDb | null): Promise<SherErpDashboardLayoutItem[] | null> {
  if (!db) return null;
  const direct = await safeGetSnapshot<SherErpDashboardLayoutItem[]>(db, DASHBOARD_LAYOUT_SNAPSHOT_KEY);
  const directNorm = normalizeDashboardLayoutItems(direct);
  if (directNorm) return directNorm;
  const bundle = await safeGetSnapshot<Record<string, unknown>>(db, 'shererp_exact_ui_live_bundle');
  const bundleSettings = asRecord(bundle?.settings);
  const innerMap = asRecord(bundleSettings?.settings) ?? bundleSettings;
  if (innerMap) {
    return normalizeDashboardLayoutItems(innerMap[DASHBOARD_LAYOUT_SETTING_KEY]);
  }
  return null;
}

export async function fetchSherErpDashboardLayout(
  options: DashboardLayoutIoOptions = {},
): Promise<FetchDashboardLayoutResult> {
  try {
    const db = resolveOfflineDb(options);
    const fetchImpl = resolveFetch(options);
    const online = resolveIsOnline(options);

    if (!online || !fetchImpl) {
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

    if (!res || res.status === 401 || res.status === 403) {
      return { source: 'unauthorized', layout: null };
    }
    if (!res.ok) {
      const cached = await readOfflineCachedLayout(db);
      return cached
        ? { source: 'offline-cache', layout: cached }
        : { source: 'empty', layout: null };
    }

    const body = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
    const layout = extractLayoutFromSettingsResponse(body);
    if (!layout) {
      return { source: 'empty', layout: null };
    }
    await safePutSnapshot(db, DASHBOARD_LAYOUT_SNAPSHOT_KEY, layout);
    return { source: 'live', layout };
  } catch {
    return { source: 'empty', layout: null };
  }
}

export async function saveSherErpDashboardLayout(
  layout: readonly SherErpDashboardLayoutItem[],
  options: DashboardLayoutIoOptions = {},
): Promise<SaveDashboardLayoutResult> {
  const normalized = normalizeDashboardLayoutItems(layout);
  if (!normalized) {
    return { ok: false, status: 400, message: 'Invalid dashboard layout.' };
  }
  try {
    const db = resolveOfflineDb(options);
    await safePutSnapshot(db, DASHBOARD_LAYOUT_SNAPSHOT_KEY, normalized);

    const fetchImpl = resolveFetch(options);
    const online = resolveIsOnline(options);

    if (!online || !fetchImpl) {
      return { ok: false, status: 0, layout: normalized, message: 'Offline — saved locally on this device.' };
    }

    const res = await fetchImpl('/api/owner/settings/dashboard-layout', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ layout: normalized }),
    });
    if (!res) {
      return { ok: false, status: 0, layout: normalized, message: 'No response from settings endpoint.' };
    }
    const body = typeof res.json === 'function' ? (asRecord(await res.json().catch(() => null)) ?? {}) : {};
    const ok = Boolean(res.ok) && body.success !== false;
    const dataRec = asRecord(body.data);
    const confirmed = normalizeDashboardLayoutItems(dataRec?.layout) ?? normalized;
    if (ok) {
      await safePutSnapshot(db, DASHBOARD_LAYOUT_SNAPSHOT_KEY, confirmed);
    }
    return {
      ok,
      status: Number(res.status) || 0,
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
