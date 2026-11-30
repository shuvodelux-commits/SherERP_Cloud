/**
 * SherERP Live Dashboard Adapter (`/api/owner/dashboard`) with Offline IndexedDB Snapshot Caching.
 * Preserves all 11 canonical Dashboard fields from `projectDashboardStats` distinctly — never
 * combining Customer `dueReceivable` with `borrowerReceivable` or `supplierPayable` with `outstandingLoan`.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const DASHBOARD_SNAPSHOT_KEY = 'dashboard';

export interface SherErpDashboardStats {
  readonly currencySymbol: string;
  readonly todaySalesTotal: number;
  readonly todayCollectionTotal: number;
  readonly todayExpenseTotal: number;
  readonly todayPurchaseTotal: number;
  readonly dueReceivable: number;
  readonly borrowerReceivable: number;
  readonly supplierPayable: number;
  readonly outstandingLoan: number;
  readonly cashBalance: number;
  readonly lowStockCount: number;
}

export type DashboardDataSource =
  | 'live'
  | 'offline-cache'
  | 'empty-offline'
  | 'unauthorized'
  | 'error';

export interface SherErpDashboardResult {
  readonly source: DashboardDataSource;
  readonly data: SherErpDashboardStats | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface FetchSherErpDashboardOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
  readonly fallbackCurrency?: string;
}

function finiteNumber(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : 0;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function normalizeSherErpDashboard(
  raw: unknown,
  fallbackCurrency = '৳',
): SherErpDashboardStats {
  const outer = asRecord(raw);
  const payload = outer && asRecord(outer.data) ? asRecord(outer.data)! : (outer ?? {});
  const currencyRaw = typeof payload.currencySymbol === 'string' ? payload.currencySymbol.trim() : '';
  return {
    currencySymbol: currencyRaw || fallbackCurrency || '৳',
    todaySalesTotal: finiteNumber(payload.todaySalesTotal),
    todayCollectionTotal: finiteNumber(payload.todayCollectionTotal),
    todayExpenseTotal: finiteNumber(payload.todayExpenseTotal),
    todayPurchaseTotal: finiteNumber(payload.todayPurchaseTotal),
    dueReceivable: finiteNumber(payload.dueReceivable),
    borrowerReceivable: finiteNumber(payload.borrowerReceivable),
    supplierPayable: finiteNumber(payload.supplierPayable),
    outstandingLoan: finiteNumber(payload.outstandingLoan),
    cashBalance: finiteNumber(payload.cashBalance),
    lowStockCount: Math.max(0, Math.trunc(finiteNumber(payload.lowStockCount))),
  };
}

export async function fetchSherErpDashboard(
  options: FetchSherErpDashboardOptions = {},
): Promise<SherErpDashboardResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline = options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const fallbackCurrency = options.fallbackCurrency ?? '৳';

  const readCached = async (): Promise<SherErpDashboardResult> => {
    const cached = await db.getSnapshot<SherErpDashboardStats>(DASHBOARD_SNAPSHOT_KEY);
    if (cached && cached.data) {
      return {
        source: 'offline-cache',
        data: normalizeSherErpDashboard(cached.data, fallbackCurrency),
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return {
      source: 'empty-offline',
      data: null,
      updatedAtMs: null,
    };
  };

  if (!checkOnline()) {
    return readCached();
  }

  let res: Response;
  try {
    res = await fetchImpl('/api/owner/dashboard', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Network error loading dashboard',
    };
  }

  if (res.status === 401 || res.status === 403) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live dashboard data.',
    };
  }

  if (!res.ok) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Dashboard unavailable (HTTP ${res.status})`,
    };
  }

  try {
    const body = await res.json();
    const normalized = normalizeSherErpDashboard(body, fallbackCurrency);
    const saved = await db.putSnapshot<SherErpDashboardStats>(DASHBOARD_SNAPSHOT_KEY, normalized);
    return {
      source: 'live',
      data: normalized,
      updatedAtMs: saved.updatedAtMs,
    };
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Invalid dashboard response',
    };
  }
}
