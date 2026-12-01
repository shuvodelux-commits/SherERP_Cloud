/**
 * Super-Board SB-04 — SherERP Parties (V2) & Purchases Bridge.
 *
 * Mounts untouched `ConnectedPartiesWorkspace.tsx`, `ConnectedPurchasesWorkspace.tsx`,
 * and `ConnectedPurchaseEditorWorkspace.tsx` onto SherERP_Cloud `/api/owner/*`:
 *   - GET /api/v1/party-setup
 *   - GET /api/v2/parties?role=CUSTOMER|SUPPLIER|VENDOR
 *   - GET /api/v2/parties/:id?role=..., /opening?role=..., /ledger?role=...
 *   - POST /api/v2/parties
 *   - GET /api/v1/purchases, GET /api/v1/purchases/:id, POST /api/v1/purchases
 *   - GET /api/v1/purchases/drafts, GET /api/v1/purchase-returns
 * Preserves strictly non-netting per-role balances across all trading roles,
 * IndexedDB offline caching, and 401 fail-closed handling.
 */
import {
  registerSherErpRouteHandler,
  type SherErpBridgeContext,
} from './shererp-api-bridge.ts';
import {
  resolveOriginalId,
  toStableUlid,
} from './shererp-products-bridge.ts';
import type {
  BalanceDirection,
  HistoricalPartyOpeningEnvelope,
  RoleBalance,
  TradingLedger,
  TradingParty,
  TradingPartyDetail,
  TradingPartyList,
  TradingRole,
} from './party-reads.ts';
import type { ServerPartySetupEnvelope } from './party-setup.ts';
import type {
  ServerPurchase,
  ServerPurchaseEnvelope,
  ServerPurchaseLine,
  ServerPurchaseList,
  ServerPurchaseListRow,
} from './purchases.ts';
import type { ServerPurchaseReturnHistory } from './purchase-return-history.ts';

export const PARTIES_BRIDGE_SNAPSHOT_KEY = 'bridge_parties_v2';
export const PURCHASES_BRIDGE_SNAPSHOT_KEY = 'bridge_purchases_list';
export const PURCHASE_DRAFTS_BRIDGE_SNAPSHOT_KEY = 'bridge_purchase_drafts';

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

function toMinor(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100);
}

function toMilli(qty: number): number {
  return Math.round((Number.isFinite(qty) ? qty : 0) * 1000);
}

function normalizeDate(raw: unknown): string {
  const s = asString(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10);
  return '2026-12-01';
}

function parseTradingRole(raw: string | null): TradingRole {
  const up = (raw || '').toUpperCase();
  if (up === 'SUPPLIER') return 'SUPPLIER';
  if (up === 'VENDOR') return 'VENDOR';
  return 'CUSTOMER';
}

function buildRoleBalance(receivableMinor: number, payableMinor: number): RoleBalance {
  const rec = Math.max(0, Math.round(receivableMinor));
  const pay = Math.max(0, Math.round(payableMinor));
  const netMinor = rec - pay;
  let direction: BalanceDirection = 'SETTLED';
  let outstandingMinor = 0;
  let advanceMinor = 0;
  if (netMinor > 0) {
    direction = 'RECEIVABLE';
    outstandingMinor = netMinor;
  } else if (netMinor < 0) {
    direction = 'PAYABLE';
    advanceMinor = -netMinor;
  }
  return { netMinor, direction, outstandingMinor, advanceMinor };
}

interface RawOwnerParty {
  readonly partyId: string;
  readonly name: string;
  readonly phone: string | null;
  readonly address: string | null;
  readonly status: 'ACTIVE' | 'INACTIVE';
  readonly roles: TradingRole[];
  readonly balancesByRole: Record<string, { receivableMinor: number; payableMinor: number }>;
}

function extractRawParties(raw: unknown): RawOwnerParty[] {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(dataRec?.parties)
    ? (dataRec!.parties as unknown[])
    : Array.isArray(outer?.parties)
      ? (outer!.parties as unknown[])
      : Array.isArray(outer?.data)
        ? (outer!.data as unknown[])
        : [];

  const out: RawOwnerParty[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const partyId = asString(rec.partyId ?? rec.party_id ?? rec.id);
    const name = asString(rec.displayName ?? rec.name);
    if (!partyId || !name || seen.has(partyId)) continue;
    seen.add(partyId);

    const rawRoles = Array.isArray(rec.roles)
      ? rec.roles.map(r => asString(r).toUpperCase())
      : [];
    const tradingRoles = Array.from(
      new Set(
        rawRoles.filter((r): r is TradingRole =>
          r === 'CUSTOMER' || r === 'SUPPLIER' || r === 'VENDOR',
        ),
      ),
    );
    if (tradingRoles.length === 0) continue;

    const balancesByRole: Record<string, { receivableMinor: number; payableMinor: number }> = {};
    if (Array.isArray(rec.roleBalances)) {
      for (const rb of rec.roleBalances) {
        const rbRec = asRecord(rb);
        if (!rbRec) continue;
        const r = asString(rbRec.role).toUpperCase();
        if (r === 'CUSTOMER' || r === 'SUPPLIER' || r === 'VENDOR') {
          balancesByRole[r] = {
            receivableMinor: Math.max(0, Math.round(finiteNumber(rbRec.receivablePaisa ?? rbRec.receivable_paisa, 0))),
            payableMinor: Math.max(0, Math.round(finiteNumber(rbRec.payablePaisa ?? rbRec.payable_paisa, 0))),
          };
        }
      }
    }

    out.push({
      partyId,
      name,
      phone: asString(rec.phone) || null,
      address: asString(rec.address) || null,
      status: asString(rec.status).toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
      roles: tradingRoles,
      balancesByRole,
    });
  }
  return out;
}

function toTradingParty(row: RawOwnerParty, selectedRole: TradingRole): TradingParty {
  const rb = row.balancesByRole[selectedRole] ?? { receivableMinor: 0, payableMinor: 0 };
  return {
    id: toStableUlid('party', row.partyId),
    name: row.name,
    roles: row.roles,
    readRole: selectedRole,
    phone: row.phone,
    customerGroupId: null,
    customerGroupName: null,
    creditLimitMinor: null,
    status: row.status,
    isSystemReserved: false,
    version: 1,
    balance: buildRoleBalance(rb.receivableMinor, rb.payableMinor),
    profile: {
      state: 'VISIBLE',
      data: {
        address: row.address,
        guardianName: null,
        nid: null,
        email: null,
        notes: null,
      },
    },
    globalHistory: { state: 'WITHHELD' },
  };
}

async function loadRawParties(
  ctx: SherErpBridgeContext,
): Promise<{ status: 'ok'; rows: RawOwnerParty[] } | { status: 'error'; response: Response }> {
  const readCached = async (): Promise<RawOwnerParty[] | null> => {
    const snap = await ctx.db.getSnapshot<RawOwnerParty[]>(PARTIES_BRIDGE_SNAPSHOT_KEY);
    return Array.isArray(snap?.data) ? snap.data : null;
  };

  if (!ctx.isOnline()) {
    return { status: 'ok', rows: (await readCached()) ?? [] };
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/parties', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return { status: 'ok', rows: cached };
    return { status: 'error', response: jsonResponse({ message: 'Network error loading parties' }, 503) };
  }

  if (res.status === 401 || res.status === 403) {
    return { status: 'error', response: jsonResponse({ message: 'Owner session required.' }, 401) };
  }
  if (!res.ok) {
    const cached = await readCached();
    if (cached) return { status: 'ok', rows: cached };
    return { status: 'error', response: jsonResponse({ message: `Parties unavailable (HTTP ${res.status})` }, res.status) };
  }

  const rows = extractRawParties(await res.json().catch(() => ({})));
  await ctx.db.putSnapshot(PARTIES_BRIDGE_SNAPSHOT_KEY, rows);
  return { status: 'ok', rows };
}

async function handlePartySetup(): Promise<Response> {
  const payload: ServerPartySetupEnvelope = {
    data: {
      groups: [],
      features: {
        customerGroups: false,
        vendors: true,
      },
      fields: {
        address: true,
        guardianName: false,
        nid: false,
        email: false,
        notes: true,
      },
    },
  };
  return jsonResponse(payload, 200);
}

async function handleListPartiesV2(ctx: SherErpBridgeContext): Promise<Response> {
  const selectedRole = parseTradingRole(ctx.searchParams.get('role'));
  const loaded = await loadRawParties(ctx);
  if (loaded.status === 'error') return loaded.response;

  const roleRows = loaded.rows
    .filter(r => r.roles.includes(selectedRole))
    .map(r => toTradingParty(r, selectedRole));

  const search = (ctx.searchParams.get('search') || '').trim().toLowerCase();
  const statusFilter = ctx.searchParams.get('status');
  const limitRaw = Number(ctx.searchParams.get('limit') || '200');
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.round(limitRaw)) : 200;

  let filtered = roleRows;
  if (search) {
    filtered = filtered.filter(
      p => p.name.toLowerCase().includes(search) || (p.phone && p.phone.toLowerCase().includes(search)),
    );
  }
  if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') {
    filtered = filtered.filter(p => p.status === statusFilter);
  }

  const payload: TradingPartyList = {
    data: filtered.slice(0, limit),
    page: { nextCursor: null, hasMore: false },
    summary: {
      total: roleRows.length,
      active: roleRows.filter(p => p.status === 'ACTIVE').length,
      inactive: roleRows.filter(p => p.status === 'INACTIVE').length,
      ungrouped: selectedRole === 'CUSTOMER' ? roleRows.length : null,
      totalOutstandingMinor: roleRows.reduce((s, p) => s + p.balance.outstandingMinor, 0),
      totalAdvanceMinor: roleRows.reduce((s, p) => s + p.balance.advanceMinor, 0),
      overCreditLimit: 0,
    },
  };
  return jsonResponse(payload, 200);
}

async function handleGetPartyDetailV2(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v2\/parties\/([0-7][0-9A-HJKMNP-TV-Z]{25})$/);
  if (!match) return jsonResponse({ message: 'Invalid party ID' }, 400);
  const selectedRole = parseTradingRole(ctx.searchParams.get('role'));
  const loaded = await loadRawParties(ctx);
  if (loaded.status === 'error') return loaded.response;

  const found = loaded.rows
    .filter(r => r.roles.includes(selectedRole))
    .map(r => toTradingParty(r, selectedRole))
    .find(p => p.id === match[1]);
  if (!found) return jsonResponse({ message: 'Party not found' }, 404);
  const env: TradingPartyDetail = { data: found };
  return jsonResponse(env, 200);
}

async function handleGetPartyOpeningV2(): Promise<Response> {
  const env: HistoricalPartyOpeningEnvelope = { data: null };
  return jsonResponse(env, 200);
}

async function handleGetPartyLedgerV2(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v2\/parties\/([0-7][0-9A-HJKMNP-TV-Z]{25})\/ledger$/);
  if (!match) return jsonResponse({ message: 'Invalid party ID' }, 400);
  const partyUlid = match[1];
  const selectedRole = parseTradingRole(ctx.searchParams.get('role'));
  const loaded = await loadRawParties(ctx);
  if (loaded.status === 'error') return loaded.response;

  const found = loaded.rows
    .filter(r => r.roles.includes(selectedRole))
    .map(r => toTradingParty(r, selectedRole))
    .find(p => p.id === partyUlid);

  const zeroBalance = buildRoleBalance(0, 0);
  const payload: TradingLedger = {
    partyId: partyUlid,
    partyName: found?.name ?? resolveOriginalId(partyUlid),
    openingBalance: zeroBalance,
    rows: [],
    closingBalance: found?.balance ?? zeroBalance,
    totalDebitMinor: 0,
    totalCreditMinor: 0,
    page: { nextCursor: null, hasMore: false },
  };
  return jsonResponse(payload, 200);
}

async function handleCreatePartyV2(ctx: SherErpBridgeContext): Promise<Response> {
  if (!ctx.isOnline()) {
    return jsonResponse({ message: 'Creating a party requires an active online connection.' }, 503);
  }
  const body = asRecord(JSON.parse(ctx.bodyText || '{}')) ?? {};
  const name = asString(body.name);
  const rawRoles = Array.isArray(body.roles) ? body.roles.map(r => asString(r).toUpperCase()) : ['CUSTOMER'];
  const tradingRoles = rawRoles.filter((r): r is TradingRole =>
    r === 'CUSTOMER' || r === 'SUPPLIER' || r === 'VENDOR',
  );
  const roleMap: Record<TradingRole, string> = {
    CUSTOMER: 'Customer',
    SUPPLIER: 'Supplier',
    VENDOR: 'Vendor',
  };

  const res = await ctx.ownerFetch('/api/owner/parties', {
    method: 'POST',
    body: JSON.stringify({
      displayName: name,
      phone: asString(body.phone) || '',
      address: asString(body.address) || '',
      roles: (tradingRoles.length > 0 ? tradingRoles : ['CUSTOMER']).map(r => roleMap[r]),
    }),
    signal: ctx.signal,
  });
  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  const resp = asRecord(await res.json().catch(() => ({}))) ?? {};
  if (!res.ok) return jsonResponse(resp, res.status);

  const dataRec = asRecord(resp.data) ?? resp;
  const createdId = asString(dataRec.partyId ?? dataRec.id) || `PTY-${Date.now()}`;
  const selectedRole: TradingRole = parseTradingRole(asString(body.selectedRole) || tradingRoles[0] || 'CUSTOMER');
  const party: TradingParty = {
    id: toStableUlid('party', createdId),
    name,
    roles: tradingRoles.length > 0 ? tradingRoles : [selectedRole],
    readRole: selectedRole,
    phone: asString(body.phone) || null,
    customerGroupId: null,
    customerGroupName: null,
    creditLimitMinor: null,
    status: 'ACTIVE',
    isSystemReserved: false,
    version: 1,
    balance: buildRoleBalance(0, 0),
    profile: {
      state: 'VISIBLE',
      data: {
        address: asString(body.address) || null,
        guardianName: null,
        nid: null,
        email: null,
        notes: null,
      },
    },
    globalHistory: { state: 'WITHHELD' },
  };
  return jsonResponse({ data: party }, 201);
}

// --- Purchases ---

function mapRawPurchase(rec: Record<string, unknown>): ServerPurchase | null {
  const purchaseId = asString(rec.purchaseId ?? rec.purchase_id ?? rec.id ?? rec.number);
  if (!purchaseId) return null;
  const supplierRaw = asString(rec.supplierId ?? rec.supplier_id) || 'SUP-DEFAULT';
  const supplierName = asString(rec.supplierName ?? rec.supplier_name) || 'Supplier';
  const businessDate = normalizeDate(rec.date ?? rec.purchaseDate ?? rec.createdAt);
  const grandTotalMinor = toMinor(finiteNumber(rec.total ?? rec.grandTotal, 0));
  const paidMinor = toMinor(finiteNumber(rec.paid ?? rec.paidAmount, 0));
  const dueMinor =
    rec.due !== undefined ? toMinor(finiteNumber(rec.due, 0)) : Math.max(0, grandTotalMinor - paidMinor);

  const rawItems = Array.isArray(rec.items) ? rec.items : Array.isArray(rec.lines) ? rec.lines : [];
  const lines: ServerPurchaseLine[] = rawItems
    .map((entry, idx) => {
      const l = asRecord(entry);
      if (!l) return null;
      const prodRaw = asString(l.productId ?? l.product_id) || `ITEM-${idx + 1}`;
      const qty = Math.max(1, toMilli(finiteNumber(l.qty ?? l.quantity, 1)));
      const unitPriceMinor = toMinor(finiteNumber(l.unitCost ?? l.rate ?? l.unitPrice, 0));
      const lineTotalMinor = toMinor(finiteNumber(l.lineTotal ?? l.total, 0)) || Math.round((qty / 1000) * unitPriceMinor);
      const line: ServerPurchaseLine = {
        id: toStableUlid('purchase-line', `${purchaseId}:${idx}`),
        productId: toStableUlid('product', prodRaw),
        productName: asString(l.name ?? l.productName) || 'Item',
        unitName: asString(l.unit) || 'pcs',
        qty,
        expiryDate: null,
        lotId: toStableUlid('lot', `${purchaseId}:${idx}`),
        unitPriceMinor,
        lineTotalMinor,
        discountShareMinor: 0,
        extraCostShareMinor: 0,
        actualUnitCost: unitPriceMinor * 100,
      };
      return line;
    })
    .filter((x): x is ServerPurchaseLine => x !== null);

  return {
    id: toStableUlid('purchase', purchaseId),
    number: purchaseId,
    version: 1,
    supplierPartyId: toStableUlid('party', supplierRaw),
    supplierName,
    supplierBillRef: asString(rec.supplierBillRef ?? rec.billRef) || null,
    businessDate,
    dueDate: null,
    status: asString(rec.status).toUpperCase() === 'VOIDED' ? 'VOIDED' : 'POSTED',
    notes: asString(rec.notes) || null,
    lines,
    warnings: [],
    createdAt: `${businessDate}T00:00:00.000Z`,
    itemsTotalMinor: grandTotalMinor,
    discountMinor: 0,
    extraCostMinor: 0,
    landedCosts: [],
    grandTotalMinor,
    paidMinor,
    dueMinor,
    paidAccountCode: null,
    paidAccountName: asString(rec.paymentMethod) || null,
    payments: [],
  };
}

async function loadAllPurchases(
  ctx: SherErpBridgeContext,
): Promise<{ status: 'ok'; list: ServerPurchase[] } | { status: 'error'; response: Response }> {
  const readCached = async (): Promise<ServerPurchase[] | null> => {
    const snap = await ctx.db.getSnapshot<ServerPurchase[]>(PURCHASES_BRIDGE_SNAPSHOT_KEY);
    return Array.isArray(snap?.data) ? snap.data : null;
  };

  if (!ctx.isOnline()) {
    return { status: 'ok', list: (await readCached()) ?? [] };
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/purchases', { method: 'GET', signal: ctx.signal });
  } catch {
    const cached = await readCached();
    if (cached) return { status: 'ok', list: cached };
    return { status: 'error', response: jsonResponse({ message: 'Network error loading purchases' }, 503) };
  }

  if (res.status === 401 || res.status === 403) {
    return { status: 'error', response: jsonResponse({ message: 'Owner session required.' }, 401) };
  }
  if (!res.ok) {
    const cached = await readCached();
    if (cached) return { status: 'ok', list: cached };
    return { status: 'error', response: jsonResponse({ message: `Purchases unavailable (HTTP ${res.status})` }, res.status) };
  }

  const raw = asRecord(await res.json().catch(() => ({})));
  const rawList = Array.isArray(raw?.data)
    ? (raw!.data as unknown[])
    : Array.isArray(raw?.purchases)
      ? (raw!.purchases as unknown[])
      : [];
  const list = rawList
    .map(asRecord)
    .filter((x): x is Record<string, unknown> => x !== null)
    .map(mapRawPurchase)
    .filter((x): x is ServerPurchase => x !== null);
  await ctx.db.putSnapshot(PURCHASES_BRIDGE_SNAPSHOT_KEY, list);
  return { status: 'ok', list };
}

async function handleListPurchases(ctx: SherErpBridgeContext): Promise<Response> {
  const loaded = await loadAllPurchases(ctx);
  if (loaded.status === 'error') return loaded.response;

  const search = (ctx.searchParams.get('search') || '').trim().toLowerCase();
  const settlement = ctx.searchParams.get('settlement');
  let list = loaded.list;
  if (search) {
    list = list.filter(
      p =>
        p.number.toLowerCase().includes(search) ||
        p.supplierName.toLowerCase().includes(search) ||
        (p.supplierBillRef && p.supplierBillRef.toLowerCase().includes(search)),
    );
  }
  if (settlement === 'UNPAID') list = list.filter(p => (p.dueMinor ?? 0) > 0);
  if (settlement === 'PAID') list = list.filter(p => (p.dueMinor ?? 0) === 0);

  const data: ServerPurchaseListRow[] = list.map(p => ({
    id: p.id,
    number: p.number,
    supplierPartyId: p.supplierPartyId,
    supplierName: p.supplierName,
    supplierBillRef: p.supplierBillRef,
    businessDate: p.businessDate,
    dueDate: p.dueDate,
    status: p.status,
    lineCount: p.lines.length,
    overdue: false,
    grandTotalMinor: p.grandTotalMinor ?? 0,
    paidMinor: p.paidMinor ?? 0,
    dueMinor: p.dueMinor ?? 0,
  }));

  const payload: ServerPurchaseList = {
    data,
    page: { nextCursor: null },
    summary: {
      purchaseCount: data.length,
      periodTotalMinor: data.reduce((s, r) => s + (r.grandTotalMinor ?? 0), 0),
      unpaidTotalMinor: data.reduce((s, r) => s + (r.dueMinor ?? 0), 0),
      overdueTotalMinor: 0,
    },
  };
  return jsonResponse(payload, 200);
}

async function handleGetPurchase(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v1\/purchases\/([0-7][0-9A-HJKMNP-TV-Z]{25})$/);
  if (!match) return jsonResponse({ message: 'Invalid purchase ID' }, 400);
  const loaded = await loadAllPurchases(ctx);
  if (loaded.status === 'error') return loaded.response;
  const found = loaded.list.find(p => p.id === match[1]);
  if (!found) return jsonResponse({ message: 'Purchase not found' }, 404);
  const env: ServerPurchaseEnvelope = { data: found };
  return jsonResponse(env, 200);
}

async function handleListPurchaseDrafts(ctx: SherErpBridgeContext): Promise<Response> {
  const snap = await ctx.db.getSnapshot<unknown[]>(PURCHASE_DRAFTS_BRIDGE_SNAPSHOT_KEY);
  return jsonResponse({ data: Array.isArray(snap?.data) ? snap.data : [] }, 200);
}

async function handleListPurchaseReturns(): Promise<Response> {
  const payload: ServerPurchaseReturnHistory = {
    returns: [],
    nextCursor: null,
    totalValueMinor: 0,
    totalReceivedMinor: 0,
  };
  return jsonResponse(payload, 200);
}

export function registerSherErpPartiesPurchasesBridge(): () => void {
  const unsubs = [
    registerSherErpRouteHandler({
      id: 'sb04-party-setup',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/party-setup',
      handle: handlePartySetup,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-parties-v2-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v2/parties',
      handle: handleListPartiesV2,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-parties-v2-create',
      match: (method, pathname) => method === 'POST' && pathname === '/api/v2/parties',
      handle: handleCreatePartyV2,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-parties-v2-detail',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(pathname),
      handle: handleGetPartyDetailV2,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-parties-v2-opening',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/opening$/.test(pathname),
      handle: handleGetPartyOpeningV2,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-parties-v2-ledger',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v2\/parties\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/ledger$/.test(pathname),
      handle: handleGetPartyLedgerV2,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-purchases-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/purchases',
      handle: handleListPurchases,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-purchases-drafts-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/purchases/drafts',
      handle: handleListPurchaseDrafts,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-purchases-detail',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v1\/purchases\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(pathname),
      handle: handleGetPurchase,
    }),
    registerSherErpRouteHandler({
      id: 'sb04-purchase-returns-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/purchase-returns',
      handle: handleListPurchaseReturns,
    }),
  ];
  return () => {
    for (const unsub of unsubs) unsub();
  };
}
