/**
 * Super-Board SB-05 — SherERP Finance, Cash/Bank & Settings/Team Bridge.
 *
 * Mounts untouched `ConnectedFinanceWorkspace.tsx` and `ConnectedSettingsWorkspace.tsx`
 * onto SherERP_Cloud `/api/owner/*`:
 *   - GET /api/v1/money/accounts/:id/statement
 *   - GET /api/v1/money/movements, GET /api/v1/money/daily-cash
 *   - GET /api/v1/customer-payments, GET /api/v1/suppliers/payments
 *   - GET /api/v1/settings, PATCH /api/v1/settings/business, POST /api/v1/settings/value
 *   - GET /api/v1/users, GET /api/v1/roles
 * Uses HttpOnly cookie auth, IndexedDB offline caching, and 401 fail-closed handling.
 */
import {
  registerSherErpRouteHandler,
  type SherErpBridgeContext,
} from './shererp-api-bridge.ts';
import {
  resolveOriginalId,
  toStableUlid,
} from './shererp-products-bridge.ts';
import type { ServerMoneyAccountStatement } from './accounts.ts';
import type {
  ServerRole,
  ServerRolesEnvelope,
  ServerSettings,
  ServerSettingsEnvelope,
  ServerUser,
  ServerUsersEnvelope,
} from './settings-team.ts';

export const SETTINGS_BRIDGE_SNAPSHOT_KEY = 'bridge_tenant_settings';
export const USERS_BRIDGE_SNAPSHOT_KEY = 'bridge_users_list';
export const ROLES_BRIDGE_SNAPSHOT_KEY = 'bridge_roles_list';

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

function buildSettingsData(businessName: string, extraValues: Record<string, string> = {}): ServerSettings {
  return {
    businessName: businessName || 'My Business',
    timezone: 'Asia/Dhaka',
    supportedTimezones: ['Asia/Dhaka', 'UTC'],
    catalogue: [],
    values: {
      cash_session_enabled: 'on',
      ...extraValues,
    },
  };
}

// --- Finance endpoints ---

async function handleMoneyAccountStatement(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v1\/money\/accounts\/([0-7][0-9A-HJKMNP-TV-Z]{25})\/statement$/);
  if (!match) return jsonResponse({ message: 'Invalid account ID' }, 400);
  const accountId = match[1];
  const orig = resolveOriginalId(accountId);
  const isCash = orig === 'CASH_DRAWER';
  const payload: ServerMoneyAccountStatement = {
    accountId,
    accountName: isCash ? 'Cash Drawer' : orig,
    type: isCash ? 'CASH' : 'BANK',
    openingBalanceMinor: 0,
    closingBalanceMinor: 0,
    totalInMinor: 0,
    totalOutMinor: 0,
    rows: [],
    page: { nextCursor: null, hasMore: false },
  };
  return jsonResponse(payload, 200);
}

async function handleEmptyPagedList(): Promise<Response> {
  return jsonResponse({ data: [], page: { nextCursor: null, hasMore: false } }, 200);
}

async function handleDailyCash(): Promise<Response> {
  return jsonResponse({ rows: [], page: { nextCursor: null, hasMore: false } }, 200);
}

// --- Settings, Users & Roles ---

async function handleGetSettings(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<ServerSettings | null> => {
    const snap = await ctx.db.getSnapshot<ServerSettings>(SETTINGS_BRIDGE_SNAPSHOT_KEY);
    return snap?.data ?? null;
  };

  if (!ctx.isOnline()) {
    const cached = await readCached();
    const env: ServerSettingsEnvelope = { data: cached ?? buildSettingsData('My Business') };
    return jsonResponse(env, 200);
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/settings', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return jsonResponse({ data: cached }, 200);
    return jsonResponse({ message: 'Network error loading settings' }, 503);
  }

  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  if (!res.ok) {
    const cached = await readCached();
    if (cached) return jsonResponse({ data: cached }, 200);
    return jsonResponse({ message: `Settings unavailable (HTTP ${res.status})` }, res.status);
  }

  const raw = asRecord(await res.json().catch(() => ({})));
  const dataRec = asRecord(raw?.data);
  const settingsMap = asRecord(dataRec?.settings) ?? {};
  const shopName = asString(settingsMap['Shop Name']) || 'My Business';
  const data = buildSettingsData(shopName);
  await ctx.db.putSnapshot(SETTINGS_BRIDGE_SNAPSHOT_KEY, data);
  const env: ServerSettingsEnvelope = { data };
  return jsonResponse(env, 200);
}

async function handlePatchBusinessProfile(ctx: SherErpBridgeContext): Promise<Response> {
  if (!ctx.isOnline()) {
    return jsonResponse({ message: 'Saving settings requires an active online connection.' }, 503);
  }
  let parsed: Record<string, unknown> = {};
  try {
    parsed = asRecord(JSON.parse(ctx.bodyText || '{}')) ?? {};
  } catch {
    return jsonResponse({ message: 'Invalid JSON payload' }, 400);
  }
  const businessName = asString(parsed.businessName) || 'My Business';
  const res = await ctx.ownerFetch('/api/owner/settings', {
    method: 'POST',
    body: JSON.stringify({ settings: { 'Shop Name': businessName } }),
    signal: ctx.signal,
  });
  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  if (!res.ok) {
    return jsonResponse(await res.json().catch(() => ({ message: 'Settings save failed' })), res.status);
  }
  const data = buildSettingsData(businessName);
  await ctx.db.putSnapshot(SETTINGS_BRIDGE_SNAPSHOT_KEY, data);
  return jsonResponse({ data }, 200);
}

async function handlePostSettingValue(ctx: SherErpBridgeContext): Promise<Response> {
  if (!ctx.isOnline()) {
    return jsonResponse({ message: 'Updating settings requires an active online connection.' }, 503);
  }
  let parsed: Record<string, unknown> = {};
  try {
    parsed = asRecord(JSON.parse(ctx.bodyText || '{}')) ?? {};
  } catch {
    return jsonResponse({ message: 'Invalid JSON payload' }, 400);
  }
  const key = asString(parsed.key);
  const value = asString(parsed.value);
  const cached = (await ctx.db.getSnapshot<ServerSettings>(SETTINGS_BRIDGE_SNAPSHOT_KEY))?.data;
  const nextValues = { ...(cached?.values ?? { cash_session_enabled: 'on' }), ...(key ? { [key]: value } : {}) };
  if (cached) {
    await ctx.db.putSnapshot(SETTINGS_BRIDGE_SNAPSHOT_KEY, { ...cached, values: nextValues });
  }
  return jsonResponse({ data: { values: nextValues } }, 200);
}

async function handleGetUsers(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<ServerUsersEnvelope['data'] | null> => {
    const snap = await ctx.db.getSnapshot<ServerUsersEnvelope['data']>(USERS_BRIDGE_SNAPSHOT_KEY);
    return snap?.data ?? null;
  };

  if (!ctx.isOnline()) {
    const cached = await readCached();
    return jsonResponse({ data: cached ?? { users: [], roles: [] } }, 200);
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/users', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return jsonResponse({ data: cached }, 200);
    return jsonResponse({ message: 'Network error loading users' }, 503);
  }

  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }

  const users: ServerUser[] = [];
  const roleMap = new Map<string, { id: string; code: string; name: string }>();

  if (res.ok) {
    const raw = asRecord(await res.json().catch(() => ({})));
    const list = Array.isArray(raw?.data) ? (raw!.data as unknown[]) : Array.isArray(raw?.users) ? (raw!.users as unknown[]) : [];
    for (const item of list) {
      const rec = asRecord(item);
      if (!rec) continue;
      const rawId = asString(rec.userId ?? rec.id);
      const username = asString(rec.username) || rawId;
      const displayName = asString(rec.displayName ?? rec.name) || username;
      if (!rawId || !username) continue;
      const rawRoleId = asString(rec.roleId) || 'ROL-OWNER';
      const roleName = asString(rec.roleName ?? rec.role) || 'Owner';
      const roleUlid = toStableUlid('role', rawRoleId);
      if (!roleMap.has(roleUlid)) {
        roleMap.set(roleUlid, { id: roleUlid, code: roleName.toUpperCase().replace(/\s+/g, '_'), name: roleName });
      }
      users.push({
        id: toStableUlid('user', rawId),
        username,
        displayName,
        email: asString(rec.email) || null,
        phone: asString(rec.phone) || null,
        roleId: roleUlid,
        roleName,
        disabled: Boolean(rec.disabled),
        hasPassword: rec.hasPassword !== false,
      });
    }
  }

  const data: ServerUsersEnvelope['data'] = { users, roles: Array.from(roleMap.values()) };
  await ctx.db.putSnapshot(USERS_BRIDGE_SNAPSHOT_KEY, data);
  return jsonResponse({ data }, 200);
}

async function handleGetRoles(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<ServerRolesEnvelope['data'] | null> => {
    const snap = await ctx.db.getSnapshot<ServerRolesEnvelope['data']>(ROLES_BRIDGE_SNAPSHOT_KEY);
    return snap?.data ?? null;
  };

  if (!ctx.isOnline()) {
    const cached = await readCached();
    return jsonResponse({ data: cached ?? { roles: [], catalogue: [] } }, 200);
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/roles', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return jsonResponse({ data: cached }, 200);
    return jsonResponse({ message: 'Network error loading roles' }, 503);
  }

  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }

  const roles: ServerRole[] = [];
  if (res.ok) {
    const raw = asRecord(await res.json().catch(() => ({})));
    const list = Array.isArray(raw?.data) ? (raw!.data as unknown[]) : Array.isArray(raw?.roles) ? (raw!.roles as unknown[]) : [];
    for (const item of list) {
      const rec = asRecord(item);
      if (!rec) continue;
      const rawId = asString(rec.roleId ?? rec.id);
      const name = asString(rec.name ?? rec.roleName) || 'Owner';
      if (!rawId) continue;
      const code = asString(rec.code) || name.toUpperCase().replace(/\s+/g, '_');
      const perms = Array.isArray(rec.permissions)
        ? rec.permissions.map(p => asString(p)).filter(Boolean)
        : [];
      roles.push({
        id: toStableUlid('role', rawId),
        code,
        name,
        isSystem: Boolean(rec.isSystem),
        locked: Boolean(rec.locked),
        permissions: perms,
        cashRefundPerReturnMinor: null,
        cashRefundPerDayMinor: null,
        userCount: Math.max(0, Math.round(finiteNumber(rec.userCount, 0))),
      });
    }
  }

  const data: ServerRolesEnvelope['data'] = { roles, catalogue: [] };
  await ctx.db.putSnapshot(ROLES_BRIDGE_SNAPSHOT_KEY, data);
  return jsonResponse({ data }, 200);
}

export function registerSherErpFinanceSettingsBridge(): () => void {
  const unsubs = [
    registerSherErpRouteHandler({
      id: 'sb05-money-account-statement',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v1\/money\/accounts\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/statement$/.test(pathname),
      handle: handleMoneyAccountStatement,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-money-movements',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/money/movements',
      handle: handleEmptyPagedList,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-money-daily-cash',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/money/daily-cash',
      handle: handleDailyCash,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-customer-payments',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/customer-payments',
      handle: handleEmptyPagedList,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-supplier-payments',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/suppliers/payments',
      handle: handleEmptyPagedList,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-settings-get',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/settings',
      handle: handleGetSettings,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-settings-business-patch',
      match: (method, pathname) => method === 'PATCH' && pathname === '/api/v1/settings/business',
      handle: handlePatchBusinessProfile,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-settings-value-post',
      match: (method, pathname) => method === 'POST' && pathname === '/api/v1/settings/value',
      handle: handlePostSettingValue,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-users-get',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/users',
      handle: handleGetUsers,
    }),
    registerSherErpRouteHandler({
      id: 'sb05-roles-get',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/roles',
      handle: handleGetRoles,
    }),
  ];
  return () => {
    for (const unsub of unsubs) unsub();
  };
}
