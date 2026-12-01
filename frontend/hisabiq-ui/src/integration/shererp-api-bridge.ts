/**
 * SherERP_Cloud API Translation Bridge (`/api/v1/*` & `/api/v2/*` -> `/api/owner/*`).
 *
 * Allows untouched HisabIQ_ui production workspaces (`Connected*Workspace`, `CashSessionContext`,
 * `InvoiceStudio`, etc.) to run directly against SherERP_Cloud's Cloudflare D1 Worker:
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) and strips Bearer tokens.
 * - Fails closed on `401`/`403` without serving stale IndexedDB snapshots.
 * - Caches translated GET responses in IndexedDB (`shererp-offline-v1`) for offline reads.
 * - Enforces 5A Cash Session close guard when offline FIFO outbox has pending items.
 * - Supports modular route registration (`registerSherErpRouteHandler`) for SB-02..SB-05.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';
import type { SherErpOfflineSyncEngine } from './shererp-offline-sync.ts';

export const CASH_DAY_SNAPSHOT_KEY = 'bridge_cash_day';

export interface SherErpBridgeContext {
  readonly method: string;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly bodyText: string | null;
  readonly signal?: AbortSignal;
  readonly db: SherErpOfflineDb;
  readonly syncEngine?: SherErpOfflineSyncEngine | null;
  readonly isOnline: () => boolean;
  readonly ownerFetch: (path: `/api/owner/${string}`, init?: RequestInit) => Promise<Response>;
}

export interface SherErpRouteHandler {
  readonly id: string;
  readonly match: (method: string, pathname: string) => boolean;
  readonly handle: (ctx: SherErpBridgeContext) => Promise<Response>;
}

export interface CreateSherErpFetchBridgeOptions {
  readonly db?: SherErpOfflineDb;
  readonly syncEngine?: SherErpOfflineSyncEngine | null;
  readonly isOnline?: () => boolean;
}

const registeredHandlers: SherErpRouteHandler[] = [];

export function registerSherErpRouteHandler(handler: SherErpRouteHandler): () => void {
  const idx = registeredHandlers.findIndex(h => h.id === handler.id);
  if (idx >= 0) registeredHandlers[idx] = handler;
  else registeredHandlers.push(handler);
  return () => {
    const removeIdx = registeredHandlers.findIndex(h => h.id === handler.id);
    if (removeIdx >= 0) registeredHandlers.splice(removeIdx, 1);
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function finiteNumber(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeCashDayResponse(raw: unknown): Record<string, unknown> {
  const outer = asRecord(raw);
  const data = asRecord(outer?.data) ?? outer ?? {};
  const sessionId = asString(data.sessionId ?? data.session_id ?? data.id);
  const rawStatus = asString(data.status).toUpperCase();
  const status =
    rawStatus === 'OPEN' || rawStatus === 'CLOSED'
      ? rawStatus
      : sessionId
        ? 'OPEN'
        : 'NONE';

  return {
    sessionId: sessionId || null,
    status,
    businessDate: asString(data.businessDate ?? data.business_date ?? data.date) || null,
    openingBalanceMinor: Math.round(
      finiteNumber(data.openingBalancePaisa ?? data.opening_balance_paisa ?? data.openingBalanceMinor, 0),
    ),
    expectedClosingMinor: Math.round(
      finiteNumber(data.expectedClosingPaisa ?? data.expected_closing_paisa ?? data.expectedClosingMinor, 0),
    ),
    actualClosingMinor:
      data.actualClosingPaisa !== undefined || data.actual_closing_paisa !== undefined
        ? Math.round(finiteNumber(data.actualClosingPaisa ?? data.actual_closing_paisa, 0))
        : null,
    openedAt: asString(data.openedAt ?? data.opened_at) || null,
    closedAt: asString(data.closedAt ?? data.closed_at) || null,
  };
}

async function handleGetMe(ctx: SherErpBridgeContext): Promise<Response> {
  if (!ctx.isOnline()) {
    return jsonResponse({ message: 'Offline mode active' }, 503);
  }
  const res = await ctx.ownerFetch('/api/owner/auth/session', { method: 'GET', signal: ctx.signal });
  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  if (!res.ok) {
    return jsonResponse({ message: `Session check failed (HTTP ${res.status})` }, res.status);
  }
  const raw = asRecord(await res.json().catch(() => ({}))) ?? {};
  const dashboard = asRecord(raw.dashboard) ?? {};
  return jsonResponse({
    userId: asString(raw.ownerSubject ?? raw.userId) || 'owner',
    tenantId: asString(raw.shopId ?? dashboard.shopId) || 'shop-001',
    displayName: asString(raw.ownerName ?? raw.displayName) || 'Shop Owner',
    businessName: asString(dashboard.displayName ?? raw.businessName) || 'My Business',
    roleName: asString(raw.role) || 'Owner',
    timezone: 'Asia/Dhaka',
  });
}

async function handleCashDayGet(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<Response | null> => {
    const cached = await ctx.db.getSnapshot<Record<string, unknown>>(CASH_DAY_SNAPSHOT_KEY);
    if (cached?.data) return jsonResponse(cached.data, 200);
    return null;
  };

  if (!ctx.isOnline()) {
    const cached = await readCached();
    if (cached) return cached;
    return jsonResponse({ status: 'NONE', sessionId: null }, 200);
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/cash-session', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return cached;
    return jsonResponse({ message: 'Network error loading cash session' }, 503);
  }

  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  if (!res.ok) {
    const cached = await readCached();
    if (cached) return cached;
    return jsonResponse({ message: `Cash session unavailable (HTTP ${res.status})` }, res.status);
  }

  const normalized = normalizeCashDayResponse(await res.json().catch(() => ({})));
  await ctx.db.putSnapshot(CASH_DAY_SNAPSHOT_KEY, normalized);
  return jsonResponse(normalized, 200);
}

async function handleCashDayMutation(
  ctx: SherErpBridgeContext,
  ownerPath: '/api/owner/cash-session/start' | '/api/owner/cash-session/close' | '/api/owner/cash-session/reopen',
): Promise<Response> {
  if (!ctx.isOnline()) {
    return jsonResponse(
      { message: 'Cash session actions require an active online connection.' },
      503,
    );
  }
  // 5A: Never allow Close Day while offline FIFO outbox still has unsynced sales/writes
  if (
    ownerPath === '/api/owner/cash-session/close' &&
    ctx.syncEngine &&
    ctx.syncEngine.getSnapshot().pendingCount > 0
  ) {
    return jsonResponse(
      {
        message: 'Sync all pending offline sales before closing the Cash Session.',
        code: 'OFFLINE_OUTBOX_NOT_EMPTY',
      },
      409,
    );
  }
  const res = await ctx.ownerFetch(ownerPath, {
    method: 'POST',
    body: ctx.bodyText ?? '{}',
    signal: ctx.signal,
  });
  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    return jsonResponse(body, res.status);
  }
  const normalized = normalizeCashDayResponse(body);
  await ctx.db.putSnapshot(CASH_DAY_SNAPSHOT_KEY, normalized);
  return jsonResponse(normalized, res.status);
}

const BUILTIN_HANDLERS: readonly SherErpRouteHandler[] = [
  {
    id: 'sb01-auth-me',
    match: (method, pathname) => method === 'GET' && pathname === '/api/v1/me',
    handle: handleGetMe,
  },
  {
    id: 'sb01-cash-day-get',
    match: (method, pathname) => method === 'GET' && pathname === '/api/v1/money/day',
    handle: handleCashDayGet,
  },
  {
    id: 'sb01-cash-day-start',
    match: (method, pathname) => method === 'POST' && pathname === '/api/v1/money/day/start',
    handle: ctx => handleCashDayMutation(ctx, '/api/owner/cash-session/start'),
  },
  {
    id: 'sb01-cash-day-close',
    match: (method, pathname) =>
      method === 'POST' && /^\/api\/v1\/money\/day\/[^/]+\/close$/.test(pathname),
    handle: ctx => handleCashDayMutation(ctx, '/api/owner/cash-session/close'),
  },
  {
    id: 'sb01-cash-day-reopen',
    match: (method, pathname) =>
      method === 'POST' && /^\/api\/v1\/money\/day\/[^/]+\/reopen$/.test(pathname),
    handle: ctx => handleCashDayMutation(ctx, '/api/owner/cash-session/reopen'),
  },
];

function parseBridgeUrl(input: RequestInfo | URL): URL | null {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  try {
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://shererp.local';
    const parsed = new URL(rawUrl, base);
    if (
      typeof window !== 'undefined' &&
      window.location?.origin &&
      parsed.origin !== window.location.origin
    ) {
      return null;
    }
    if (parsed.pathname.startsWith('/api/v1/') || parsed.pathname === '/api/v2/parties' || parsed.pathname.startsWith('/api/v2/parties/')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function createSherErpFetchBridge(
  baseFetch: typeof fetch,
  options: CreateSherErpFetchBridgeOptions = {},
): typeof fetch {
  const db = options.db ?? getBrowserOfflineDb();
  const isOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const ownerFetch = (path: `/api/owner/${string}`, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers();
    headers.set('Accept', 'application/json');
    if (init.body !== undefined) {
      headers.set('Content-Type', 'application/json');
    }
    return baseFetch(path, {
      ...init,
      headers,
      credentials: 'same-origin',
    });
  };

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const parsed = parseBridgeUrl(input);
    if (!parsed) {
      return baseFetch(input, init);
    }

    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();

    let bodyText: string | null = null;
    if (typeof init?.body === 'string') {
      bodyText = init.body;
    } else if (input instanceof Request && method !== 'GET' && method !== 'HEAD') {
      bodyText = await input.clone().text().catch(() => null);
    }

    const ctx: SherErpBridgeContext = {
      method,
      pathname: parsed.pathname,
      searchParams: parsed.searchParams,
      bodyText,
      signal: init?.signal ?? (input instanceof Request ? input.signal : undefined),
      db,
      syncEngine: options.syncEngine ?? null,
      isOnline,
      ownerFetch,
    };

    for (const handler of registeredHandlers) {
      if (handler.match(method, parsed.pathname)) {
        return handler.handle(ctx);
      }
    }
    for (const handler of BUILTIN_HANDLERS) {
      if (handler.match(method, parsed.pathname)) {
        return handler.handle(ctx);
      }
    }

    return jsonResponse(
      {
        message: `SherERP bridge: ${method} ${parsed.pathname} is not wired yet.`,
        code: 'SHERERP_BRIDGE_NOT_IMPLEMENTED',
      },
      501,
    );
  };
}

let originalGlobalFetch: typeof fetch | null = null;

export function installSherErpFetchBridge(options: CreateSherErpFetchBridgeOptions = {}): () => void {
  if (typeof globalThis.fetch !== 'function') {
    return () => undefined;
  }
  if (!originalGlobalFetch) {
    originalGlobalFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = createSherErpFetchBridge(originalGlobalFetch, options);
  }
  return () => {
    uninstallSherErpFetchBridge();
  };
}

export function uninstallSherErpFetchBridge(): void {
  if (originalGlobalFetch) {
    globalThis.fetch = originalGlobalFetch;
    originalGlobalFetch = null;
  }
}
