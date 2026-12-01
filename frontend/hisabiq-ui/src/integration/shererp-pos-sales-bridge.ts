/**
 * Super-Board SB-03 — SherERP POS, Sales, Drafts, Returns & Invoice Settings Bridge.
 *
 * Mounts untouched `ConnectedPosWorkspace.tsx` and `ConnectedSalesWorkspace.tsx` onto
 * SherERP_Cloud `/api/owner/*` endpoints with the approved local-first offline architecture:
 *   - 1A: Single main counter device (`deviceCode: 'C1'`).
 *   - 2A: Permanent device-prefixed sequential invoice IDs (`INV-C1-0001`...) from pre-allocated block.
 *   - 3A: Never reject a physical sale on sync (`allowNegativeStockReconcile: true`).
 *   - 4A: All counter payment methods allowed offline (Cash, Credit/Due, bKash/Nagad/Bank).
 *   - 5A: Strict Open Cash Session lock before offline checkout; Close Day blocked while outbox pending.
 */
import {
  CASH_DAY_SNAPSHOT_KEY,
  registerSherErpRouteHandler,
  type SherErpBridgeContext,
} from './shererp-api-bridge.ts';
import {
  PRODUCTS_BRIDGE_SNAPSHOT_KEY,
  resolveOriginalId,
  toStableUlid,
} from './shererp-products-bridge.ts';
import type {
  ServerCustomerStandingEnvelope,
  ServerPosProduct,
  ServerPosProductList,
  ServerPosStockStatus,
  ServerSaleDraft,
  ServerSaleDraftsEnvelope,
} from './saleMapping.ts';
import type {
  ServerSalesInvoiceRow,
  ServerSalesInvoices,
} from './sales-invoices.ts';
import type {
  SaleDetailLine,
  SaleDetailPayment,
  ServerSaleDetail,
  ServerSaleDetailEnvelope,
} from './sales-invoice-detail.ts';
import type { ServerSalesReturnHistory } from './sales-return-history.ts';
import type {
  ServerMoneyAccount,
  ServerMoneyAccountList,
  ServerMoneyAccountType,
} from './accounts.ts';
import type {
  ServerInvoiceSettings,
  ServerInvoiceSettingsEnvelope,
} from './invoice-settings.ts';
import type { TradingParty, TradingPartyList } from './party-reads.ts';

export const LOCAL_SALES_LEDGER_KEY = 'bridge_local_sales_ledger';
export const OFFLINE_INVOICE_BLOCK_KEY = 'bridge_offline_invoice_block';
export const SALES_BRIDGE_SNAPSHOT_KEY = 'bridge_sales_history';
export const POS_CUSTOMERS_BRIDGE_SNAPSHOT_KEY = 'bridge_pos_customers';
export const POS_ACCOUNTS_BRIDGE_SNAPSHOT_KEY = 'bridge_pos_accounts';
export const POS_DRAFTS_BRIDGE_SNAPSHOT_KEY = 'bridge_pos_drafts';
export const SALES_RETURNS_BRIDGE_SNAPSHOT_KEY = 'bridge_sales_returns';
export const INVOICE_SETTINGS_BRIDGE_SNAPSHOT_KEY = 'bridge_invoice_settings';

const WALKIN_PARTY_ID = toStableUlid('party', 'WALK_IN_CUSTOMER');
const CASH_DRAWER_ACCOUNT_ID = toStableUlid('money-account', 'CASH_DRAWER');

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

function stockStatusOf(qtyOnHand: number, minStockQty: number): ServerPosStockStatus {
  if (qtyOnHand < 0) return 'NEGATIVE_STOCK';
  if (qtyOnHand === 0) return 'ZERO_STOCK';
  if (minStockQty > 0 && qtyOnHand <= minStockQty) return 'LOW_STOCK';
  return 'IN_STOCK';
}

interface OfflineInvoiceBlock {
  readonly deviceCode: string;
  readonly nextSeq: number;
  readonly blockEnd: number;
}

async function allocateOfflineInvoiceNumber(
  ctx: SherErpBridgeContext,
): Promise<{ number: string; deviceCode: string }> {
  const snap = await ctx.db.getSnapshot<OfflineInvoiceBlock>(OFFLINE_INVOICE_BLOCK_KEY);
  const current: OfflineInvoiceBlock = snap?.data ?? {
    deviceCode: 'C1',
    nextSeq: 1,
    blockEnd: 500,
  };
  const seq = Math.max(1, Math.trunc(current.nextSeq));
  const nextBlock: OfflineInvoiceBlock = {
    deviceCode: current.deviceCode || 'C1',
    nextSeq: seq + 1,
    blockEnd: seq + 1 > current.blockEnd ? current.blockEnd + 500 : current.blockEnd,
  };
  await ctx.db.putSnapshot(OFFLINE_INVOICE_BLOCK_KEY, nextBlock);
  return {
    deviceCode: nextBlock.deviceCode,
    number: `INV-${nextBlock.deviceCode}-${String(seq).padStart(4, '0')}`,
  };
}

// --- 1. POS Products ---

async function handlePosProducts(ctx: SherErpBridgeContext): Promise<Response> {
  let rawRows: Record<string, unknown>[] = [];
  if (ctx.isOnline()) {
    try {
      const res = await ctx.ownerFetch('/api/owner/catalog', { method: 'GET', signal: ctx.signal });
      if (res.status === 401 || res.status === 403) {
        return jsonResponse({ message: 'Owner session required.' }, 401);
      }
      if (res.ok) {
        const body = asRecord(await res.json().catch(() => ({})));
        const list = Array.isArray(body?.data) ? (body!.data as unknown[]) : [];
        rawRows = list.map(asRecord).filter((x): x is Record<string, unknown> => x !== null);
        await ctx.db.putSnapshot(PRODUCTS_BRIDGE_SNAPSHOT_KEY, rawRows);
      }
    } catch {
      const cached = await ctx.db.getSnapshot<Record<string, unknown>[]>(PRODUCTS_BRIDGE_SNAPSHOT_KEY);
      rawRows = Array.isArray(cached?.data) ? cached!.data : [];
    }
  } else {
    const cached = await ctx.db.getSnapshot<Record<string, unknown>[]>(PRODUCTS_BRIDGE_SNAPSHOT_KEY);
    rawRows = Array.isArray(cached?.data) ? cached!.data : [];
  }

  const search = (ctx.searchParams.get('search') || '').trim().toLowerCase();
  const barcode = (ctx.searchParams.get('barcode') || '').trim().toLowerCase();
  const limitRaw = Number(ctx.searchParams.get('limit') || '100');
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.round(limitRaw)) : 100;

  let items: ServerPosProduct[] = [];
  for (const rec of rawRows) {
    const productId = asString(rec.productId ?? rec.product_id ?? rec.id);
    const name = asString(rec.name ?? rec.productName);
    if (!productId || !name) continue;
    const sku = asString(rec.sku) || null;
    const bc = asString(rec.barcode) || null;
    const brandName = asString(rec.brand ?? rec.brandName) || null;
    const categoryName = asString(rec.category ?? rec.categoryName) || null;
    const unitName = asString(rec.unit ?? rec.baseUnitName) || 'pcs';
    const qtyOnHand = toMilli(finiteNumber(rec.stock ?? rec.currentStock ?? rec.stockQty, 0));
    const minStockQty = toMilli(finiteNumber(rec.minStock ?? rec.minStockQty, 0));
    const sellingPriceMinor = toMinor(finiteNumber(rec.listedPrice ?? rec.sellPrice ?? rec.sellingPrice, 0));
    const purchasePriceMinor = toMinor(finiteNumber(rec.savedPurchasePrice ?? rec.purchasePrice, 0));
    const searchText = [name, sku, bc, brandName, categoryName].filter(Boolean).join(' ').toLowerCase();

    items.push({
      id: toStableUlid('product', productId),
      name,
      sku,
      barcode: bc,
      brandName,
      categoryName,
      unitName,
      sellingPriceMinor,
      groupPriceMinor: null,
      qtyOnHand,
      sellableOwnedQty: Math.max(0, qtyOnHand),
      minStockQty,
      stockStatus: stockStatusOf(qtyOnHand, minStockQty),
      hasImage: false,
      tracksSerial: false,
      searchText,
      purchasePriceMinor,
    });
  }

  if (search) items = items.filter(i => i.searchText.includes(search));
  if (barcode) items = items.filter(i => (i.barcode || '').toLowerCase() === barcode);

  const payload: ServerPosProductList = {
    items: items.slice(0, limit),
    nextCursor: null,
    negativeStockPolicy: 'WARN',
  };
  return jsonResponse(payload, 200);
}

// --- 2. POS Customer Directory & Standing ---

async function loadCustomers(
  ctx: SherErpBridgeContext,
): Promise<{ status: 'ok'; list: TradingParty[] } | { status: 'error'; response: Response }> {
  const readCached = async (): Promise<TradingParty[]> => {
    const snap = await ctx.db.getSnapshot<TradingParty[]>(POS_CUSTOMERS_BRIDGE_SNAPSHOT_KEY);
    return Array.isArray(snap?.data) ? snap.data : [];
  };

  if (!ctx.isOnline()) {
    return { status: 'ok', list: await readCached() };
  }

  let res: Response;
  try {
    res = await ctx.ownerFetch('/api/owner/parties', { method: 'GET', signal: ctx.signal });
  } catch {
    return { status: 'ok', list: await readCached() };
  }

  if (res.status === 401 || res.status === 403) {
    return { status: 'error', response: jsonResponse({ message: 'Owner session required.' }, 401) };
  }
  if (!res.ok) {
    return { status: 'ok', list: await readCached() };
  }

  const raw = asRecord(await res.json().catch(() => ({})));
  const dataRec = asRecord(raw?.data);
  const rawList = Array.isArray(dataRec?.parties)
    ? (dataRec!.parties as unknown[])
    : Array.isArray(raw?.parties)
      ? (raw!.parties as unknown[])
      : Array.isArray(raw?.data)
        ? (raw!.data as unknown[])
        : [];

  const parties: TradingParty[] = [];
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const rawRoles = Array.isArray(rec.roles) ? rec.roles.map(r => asString(r).toUpperCase()) : [];
    if (!rawRoles.includes('CUSTOMER')) continue;
    const partyId = asString(rec.partyId ?? rec.party_id ?? rec.id);
    const name = asString(rec.displayName ?? rec.name);
    if (!partyId || !name) continue;

    let outstandingMinor = 0;
    let advanceMinor = 0;
    if (Array.isArray(rec.roleBalances)) {
      for (const rb of rec.roleBalances) {
        const rbRec = asRecord(rb);
        if (rbRec && asString(rbRec.role).toUpperCase() === 'CUSTOMER') {
          outstandingMinor = Math.max(0, Math.round(finiteNumber(rbRec.receivablePaisa ?? rbRec.receivable_paisa, 0)));
          advanceMinor = Math.max(0, Math.round(finiteNumber(rbRec.payablePaisa ?? rbRec.payable_paisa, 0)));
        }
      }
    }
    const netMinor = outstandingMinor - advanceMinor;
    const direction = netMinor > 0 ? 'RECEIVABLE' : netMinor < 0 ? 'PAYABLE' : 'SETTLED';
    const tradingRoles = rawRoles.filter((r): r is 'CUSTOMER' | 'SUPPLIER' | 'VENDOR' =>
      r === 'CUSTOMER' || r === 'SUPPLIER' || r === 'VENDOR',
    );
    const status = asString(rec.status).toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';

    parties.push({
      id: toStableUlid('party', partyId),
      name,
      roles: tradingRoles.length > 0 ? tradingRoles : ['CUSTOMER'],
      readRole: 'CUSTOMER',
      phone: asString(rec.phone) || null,
      customerGroupId: null,
      customerGroupName: null,
      creditLimitMinor: null,
      status,
      isSystemReserved: false,
      version: 1,
      balance: {
        netMinor,
        direction,
        outstandingMinor,
        advanceMinor,
      },
      profile: { state: 'WITHHELD' },
      globalHistory: { state: 'WITHHELD' },
    });
  }

  await ctx.db.putSnapshot(POS_CUSTOMERS_BRIDGE_SNAPSHOT_KEY, parties);
  return { status: 'ok', list: parties };
}

async function handlePosCustomers(ctx: SherErpBridgeContext): Promise<Response> {
  const loaded = await loadCustomers(ctx);
  if (loaded.status === 'error') return loaded.response;

  const search = (ctx.searchParams.get('search') || '').trim().toLowerCase();
  const statusFilter = ctx.searchParams.get('status');
  let filtered = loaded.list;
  if (search) {
    filtered = filtered.filter(
      p => p.name.toLowerCase().includes(search) || (p.phone && p.phone.toLowerCase().includes(search)),
    );
  }
  if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') {
    filtered = filtered.filter(p => p.status === statusFilter);
  }

  const payload: TradingPartyList = {
    data: filtered,
    page: { nextCursor: null, hasMore: false },
    summary: {
      total: loaded.list.length,
      active: loaded.list.filter(p => p.status === 'ACTIVE').length,
      inactive: loaded.list.filter(p => p.status === 'INACTIVE').length,
      ungrouped: loaded.list.length,
      totalOutstandingMinor: loaded.list.reduce((s, p) => s + p.balance.outstandingMinor, 0),
      totalAdvanceMinor: loaded.list.reduce((s, p) => s + p.balance.advanceMinor, 0),
      overCreditLimit: 0,
    },
  };
  return jsonResponse(payload, 200);
}

async function handleCustomerStanding(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v1\/customers\/([0-7][0-9A-HJKMNP-TV-Z]{25})\/standing$/);
  if (!match) return jsonResponse({ message: 'Invalid customer ID' }, 400);
  const partyId = match[1];
  const loaded = await loadCustomers(ctx);
  if (loaded.status === 'error') return loaded.response;
  const found = loaded.list.find(p => p.id === partyId);

  const payload: ServerCustomerStandingEnvelope = {
    data: {
      partyId,
      name: found?.name ?? null,
      phone: found?.phone ?? null,
      dueMinor: found?.balance.outstandingMinor ?? 0,
      advanceMinor: found?.balance.advanceMinor ?? 0,
      creditLimitMinor: null,
      openInvoices: [],
    },
  };
  return jsonResponse(payload, 200);
}

// --- 3. Money Accounts (Cash Drawer + Bank/MFS) ---

async function handleMoneyAccounts(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<ServerMoneyAccountList | null> => {
    const snap = await ctx.db.getSnapshot<ServerMoneyAccountList>(POS_ACCOUNTS_BRIDGE_SNAPSHOT_KEY);
    return snap?.data ?? null;
  };

  if (!ctx.isOnline()) {
    const cached = await readCached();
    if (cached) return jsonResponse(cached, 200);
  }

  let cashMinor = 0;
  const accounts: ServerMoneyAccount[] = [];
  if (ctx.isOnline()) {
    try {
      const [bankRes, dashRes] = await Promise.all([
        ctx.ownerFetch('/api/owner/bank/accounts', { method: 'GET', signal: ctx.signal }),
        ctx.ownerFetch('/api/owner/dashboard', { method: 'GET', signal: ctx.signal }),
      ]);
      if (bankRes.status === 401 || bankRes.status === 403) {
        return jsonResponse({ message: 'Owner session required.' }, 401);
      }
      if (dashRes.ok) {
        const dRaw = asRecord(await dashRes.json().catch(() => ({})));
        const dData = asRecord(dRaw?.data) ?? dRaw ?? {};
        cashMinor = toMinor(finiteNumber(dData.cashBalance, 0));
      }
      accounts.push({
        id: CASH_DRAWER_ACCOUNT_ID,
        name: 'Cash Drawer',
        type: 'CASH',
        holderName: null,
        reference: null,
        isDrawer: true,
        status: 'ACTIVE',
        balanceMinor: cashMinor,
        openingAmountMinor: null,
        openingDate: null,
        version: 1,
      });

      if (bankRes.ok) {
        const bRaw = asRecord(await bankRes.json().catch(() => ({})));
        const bList = Array.isArray(bRaw?.data) ? (bRaw!.data as unknown[]) : [];
        for (const item of bList) {
          const rec = asRecord(item);
          if (!rec) continue;
          const rawId = asString(rec.bankAccountId ?? rec.id);
          const name = asString(rec.accountName ?? rec.name);
          if (!rawId || !name) continue;
          const rawType = asString(rec.accountType ?? rec.type).toUpperCase();
          const type: ServerMoneyAccountType =
            rawType === 'MFS' ? 'MFS' : rawType === 'CASH' ? 'CASH' : 'BANK';
          const status = asString(rec.status).toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
          accounts.push({
            id: toStableUlid('money-account', rawId),
            name,
            type,
            holderName: asString(rec.bankName) || null,
            reference: asString(rec.accountNumber) || null,
            isDrawer: false,
            status,
            balanceMinor: toMinor(finiteNumber(rec.balance, 0)),
            openingAmountMinor: null,
            openingDate: null,
            version: 1,
          });
        }
      }
    } catch {
      const cached = await readCached();
      if (cached) return jsonResponse(cached, 200);
    }
  }

  if (accounts.length === 0) {
    accounts.push({
      id: CASH_DRAWER_ACCOUNT_ID,
      name: 'Cash Drawer',
      type: 'CASH',
      holderName: null,
      reference: null,
      isDrawer: true,
      status: 'ACTIVE',
      balanceMinor: 0,
      openingAmountMinor: null,
      openingDate: null,
      version: 1,
    });
  }

  const payload: ServerMoneyAccountList = {
    accounts,
    totalCashMinor: accounts.filter(a => a.type === 'CASH').reduce((s, a) => s + a.balanceMinor, 0),
    totalBankMinor: accounts.filter(a => a.type === 'BANK').reduce((s, a) => s + a.balanceMinor, 0),
    totalMfsMinor: accounts.filter(a => a.type === 'MFS').reduce((s, a) => s + a.balanceMinor, 0),
    totalLoanMinor: 0,
  };
  await ctx.db.putSnapshot(POS_ACCOUNTS_BRIDGE_SNAPSHOT_KEY, payload);
  return jsonResponse(payload, 200);
}

// --- 4. Sales Invoices (Live + Local-First Offline Client Ledger) ---

function mapRawSaleToDetail(rec: Record<string, unknown>): ServerSaleDetail | null {
  const invoiceId = asString(rec.invoiceId ?? rec.invoice_id ?? rec.id ?? rec.number);
  if (!invoiceId) return null;
  const saleUlid = toStableUlid('sale', invoiceId);
  const customerName = asString(rec.customerName ?? rec.customer_name) || 'Walk-in Customer';
  const partyRaw = asString(rec.customerId ?? rec.partyId);
  const partyId = partyRaw ? toStableUlid('party', partyRaw) : WALKIN_PARTY_ID;
  const businessDate = normalizeDate(rec.date ?? rec.saleDate ?? rec.createdAt);
  const grandTotalMinor = toMinor(finiteNumber(rec.total ?? rec.grandTotal, 0));
  const discountMinor = toMinor(finiteNumber(rec.discount, 0));
  const paidMinor = toMinor(finiteNumber(rec.paid ?? rec.paidAmount, 0));
  const dueMinor =
    rec.due !== undefined ? toMinor(finiteNumber(rec.due, 0)) : Math.max(0, grandTotalMinor - paidMinor);
  const itemsTotalMinor = grandTotalMinor + discountMinor;

  const rawItems = Array.isArray(rec.items) ? rec.items : Array.isArray(rec.lines) ? rec.lines : [];
  const lines: SaleDetailLine[] = rawItems
    .map((entry, idx) => {
      const l = asRecord(entry);
      if (!l) return null;
      const prodRaw = asString(l.productId ?? l.product_id) || `ITEM-${idx + 1}`;
      const qty = toMilli(finiteNumber(l.qty ?? l.quantity, 1));
      const rate = toMinor(finiteNumber(l.rate ?? l.unitPrice, 0));
      const lineTotal = toMinor(finiteNumber(l.lineTotal ?? l.total, 0)) || Math.round((qty / 1000) * rate);
      const line: SaleDetailLine = {
        id: toStableUlid('sale-line', `${invoiceId}:${idx}`),
        productId: toStableUlid('product', prodRaw),
        productName: asString(l.name ?? l.productName) || 'Item',
        displayName: null,
        unitName: asString(l.unit) || 'pcs',
        qty: Math.max(1, qty),
        unitPriceMinor: rate,
        lineDiscountMinor: 0,
        lineTotalMinor: lineTotal,
        discountShareMinor: 0,
        netAmountMinor: lineTotal,
        source: 'OWN_STOCK',
        vendorPartyId: null,
        vendorName: null,
        isProvisionalCost: false,
        tracksSerial: false,
        allocations: [],
      };
      return line;
    })
    .filter((x): x is SaleDetailLine => x !== null);

  const method = asString(rec.paymentMethod) || 'Cash';
  const payments: SaleDetailPayment[] =
    paidMinor > 0
      ? [
          {
            id: toStableUlid('sale-pay', `${invoiceId}:0`),
            accountCode: method.toLowerCase() === 'cash' ? `CASH:${CASH_DRAWER_ACCOUNT_ID}` : `BANK:${CASH_DRAWER_ACCOUNT_ID}`,
            accountName: method,
            accountType: method.toLowerCase() === 'cash' ? 'CASH' : 'BANK',
            amountMinor: paidMinor,
          },
        ]
      : [];

  return {
    id: saleUlid,
    number: invoiceId,
    partyId,
    isWalkIn: !partyRaw,
    customerName,
    customerPhone: asString(rec.customerPhone ?? rec.phone) || null,
    customerGuardianName: null,
    customerAddress: asString(rec.customerAddress) || null,
    businessDate,
    dueDate: null,
    status: asString(rec.status).toUpperCase() === 'VOIDED' ? 'VOIDED' : 'POSTED',
    notes: asString(rec.notes) || null,
    lines,
    payments,
    itemsTotalMinor,
    discountMinor,
    grandTotalMinor,
    paidMinor,
    dueMinor,
    changeMinor: 0,
    advanceMinor: 0,
    ageing: dueMinor > 0 ? 'D1_30' : 'NOT_DUE',
    version: 1,
    presentation: null,
    receipts: [],
    warnings: [],
    originMode: 'ONLINE',
    originDeviceName: null,
    originDeviceCode: null,
    deviceCreatedAt: null,
  };
}

async function loadAllSalesDetails(
  ctx: SherErpBridgeContext,
): Promise<{ status: 'ok'; details: ServerSaleDetail[] } | { status: 'error'; response: Response }> {
  const localSnap = await ctx.db.getSnapshot<ServerSaleDetail[]>(LOCAL_SALES_LEDGER_KEY);
  const localSales = Array.isArray(localSnap?.data) ? localSnap.data : [];

  let remoteSales: ServerSaleDetail[] = [];
  if (!ctx.isOnline()) {
    const cached = await ctx.db.getSnapshot<ServerSaleDetail[]>(SALES_BRIDGE_SNAPSHOT_KEY);
    remoteSales = Array.isArray(cached?.data) ? cached.data : [];
  } else {
    let res: Response;
    try {
      res = await ctx.ownerFetch('/api/owner/sales', { method: 'GET', signal: ctx.signal });
    } catch {
      const cached = await ctx.db.getSnapshot<ServerSaleDetail[]>(SALES_BRIDGE_SNAPSHOT_KEY);
      remoteSales = Array.isArray(cached?.data) ? cached.data : [];
      res = new Response(null, { status: 200 });
    }
    if (res.status === 401 || res.status === 403) {
      return { status: 'error', response: jsonResponse({ message: 'Owner session required.' }, 401) };
    }
    if (res.ok && res.body) {
      const raw = asRecord(await res.json().catch(() => ({})));
      const list = Array.isArray(raw?.data) ? (raw!.data as unknown[]) : Array.isArray(raw?.sales) ? (raw!.sales as unknown[]) : [];
      remoteSales = list
        .map(asRecord)
        .filter((x): x is Record<string, unknown> => x !== null)
        .map(mapRawSaleToDetail)
        .filter((x): x is ServerSaleDetail => x !== null);
      await ctx.db.putSnapshot(SALES_BRIDGE_SNAPSHOT_KEY, remoteSales);
    }
  }

  // Merge local-first offline ledger with remote sales, deduplicating by invoice number / ID
  const byNumber = new Map<string, ServerSaleDetail>();
  for (const s of localSales) byNumber.set(s.number, s);
  for (const s of remoteSales) byNumber.set(s.number, s);
  return { status: 'ok', details: Array.from(byNumber.values()) };
}

async function handleListSales(ctx: SherErpBridgeContext): Promise<Response> {
  const loaded = await loadAllSalesDetails(ctx);
  if (loaded.status === 'error') return loaded.response;

  const search = (ctx.searchParams.get('search') || '').trim().toLowerCase();
  const unpaidOnly = ctx.searchParams.get('unpaidOnly') === 'true';
  const origin = ctx.searchParams.get('origin');
  let list = loaded.details;
  if (search) {
    list = list.filter(
      s =>
        s.number.toLowerCase().includes(search) ||
        s.customerName.toLowerCase().includes(search) ||
        (s.customerPhone && s.customerPhone.toLowerCase().includes(search)),
    );
  }
  if (unpaidOnly) list = list.filter(s => s.dueMinor > 0);
  if (origin === 'ONLINE' || origin === 'OFFLINE') list = list.filter(s => s.originMode === origin);

  const items: ServerSalesInvoiceRow[] = list.map(s => ({
    originMode: s.originMode,
    id: s.id,
    number: s.number,
    partyId: s.partyId,
    customerName: s.customerName,
    customerPhone: s.customerPhone,
    businessDate: s.businessDate,
    dueDate: s.dueDate,
    status: s.status,
    grandTotalMinor: s.grandTotalMinor,
    paidMinor: s.paidMinor,
    dueMinor: s.dueMinor,
    ageing: s.ageing,
  }));

  const payload: ServerSalesInvoices = {
    items,
    nextCursor: null,
    totals: {
      salesMinor: items.reduce((sum, i) => sum + i.grandTotalMinor, 0),
      receivedMinor: items.reduce((sum, i) => sum + i.paidMinor, 0),
      dueMinor: items.reduce((sum, i) => sum + i.dueMinor, 0),
      invoiceCount: items.length,
    },
  };
  return jsonResponse(payload, 200);
}

async function handleGetSaleDetail(ctx: SherErpBridgeContext): Promise<Response> {
  const match = ctx.pathname.match(/^\/api\/v1\/sales\/([0-7][0-9A-HJKMNP-TV-Z]{25})$/);
  if (!match) return jsonResponse({ message: 'Invalid sale ID' }, 400);
  const loaded = await loadAllSalesDetails(ctx);
  if (loaded.status === 'error') return loaded.response;
  const found = loaded.details.find(s => s.id === match[1]);
  if (!found) return jsonResponse({ message: 'Invoice not found' }, 404);
  const env: ServerSaleDetailEnvelope = { data: found };
  return jsonResponse(env, 200);
}

async function handlePostSale(ctx: SherErpBridgeContext): Promise<Response> {
  const body = asRecord(JSON.parse(ctx.bodyText || '{}')) ?? {};
  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const rawPayments = Array.isArray(body.payments) ? body.payments : [];
  const businessDate = normalizeDate(body.businessDate);
  const discountMinor = Math.max(0, Math.round(finiteNumber(body.discountMinor, 0)));

  const lines: SaleDetailLine[] = rawLines.map((entry, idx) => {
    const l = asRecord(entry) ?? {};
    const productId = asString(l.productId);
    const qty = Math.max(1, Math.round(finiteNumber(l.qtyMilli, 1000)));
    const unitPriceMinor = Math.max(0, Math.round(finiteNumber(l.unitPriceMinor, 0)));
    const lineDiscountMinor = Math.max(0, Math.round(finiteNumber(l.lineDiscountMinor, 0)));
    const lineTotalMinor = Math.round((qty / 1000) * unitPriceMinor);
    const netAmountMinor = Math.max(0, lineTotalMinor - lineDiscountMinor);
    return {
      id: toStableUlid('sale-line', `${Date.now()}:${idx}`),
      productId,
      productName: asString(l.displayName) || resolveOriginalId(productId),
      displayName: asString(l.displayName) || null,
      unitName: 'pcs',
      qty,
      unitPriceMinor,
      lineDiscountMinor,
      lineTotalMinor,
      discountShareMinor: 0,
      netAmountMinor,
      source: 'OWN_STOCK',
      vendorPartyId: null,
      vendorName: null,
      isProvisionalCost: false,
      tracksSerial: false,
      allocations: [],
    };
  });

  const itemsTotalMinor = lines.reduce((s, l) => s + l.netAmountMinor, 0);
  const grandTotalMinor = Math.max(0, itemsTotalMinor - discountMinor);
  const payments: SaleDetailPayment[] = rawPayments.map((entry, idx) => {
    const p = asRecord(entry) ?? {};
    const code = asString(p.accountCode) || `CASH:${CASH_DRAWER_ACCOUNT_ID}`;
    const isCash = code.startsWith('CASH:');
    return {
      id: toStableUlid('sale-pay', `${Date.now()}:${idx}`),
      accountCode: code,
      accountName: isCash ? 'Cash Drawer' : 'Bank / MFS',
      accountType: isCash ? 'CASH' : 'BANK',
      amountMinor: Math.max(0, Math.round(finiteNumber(p.amountMinor, 0))),
    };
  });
  const paidMinor = payments.reduce((s, p) => s + p.amountMinor, 0);
  const dueMinor = Math.max(0, grandTotalMinor - paidMinor);
  const partyId = asString(body.partyId) || WALKIN_PARTY_ID;

  // Offline local-first checkout (1A 2A 3A 4A 5A)
  if (!ctx.isOnline()) {
    // 5A: Strict Cash Session lock — must have cached OPEN Cash Session before offline checkout
    const cashSnap = await ctx.db.getSnapshot<Record<string, unknown>>(CASH_DAY_SNAPSHOT_KEY);
    if (!cashSnap?.data || cashSnap.data.status !== 'OPEN') {
      return jsonResponse(
        {
          message: 'An open Cash Session is required before completing offline sales.',
          code: 'OFFLINE_CASH_SESSION_REQUIRED',
        },
        409,
      );
    }

    const allocated = await allocateOfflineInvoiceNumber(ctx);
    const saleUlid = toStableUlid('sale', allocated.number);
    const nowIso = new Date().toISOString();
    const detail: ServerSaleDetail = {
      id: saleUlid,
      number: allocated.number,
      partyId,
      isWalkIn: !body.partyId,
      customerName: body.partyId ? resolveOriginalId(partyId) : 'Walk-in Customer',
      customerPhone: null,
      customerGuardianName: null,
      customerAddress: null,
      businessDate,
      dueDate: null,
      status: 'POSTED',
      notes: asString(body.notes) || null,
      lines,
      payments,
      itemsTotalMinor,
      discountMinor,
      grandTotalMinor,
      paidMinor,
      dueMinor,
      changeMinor: Math.max(0, paidMinor - grandTotalMinor),
      advanceMinor: 0,
      ageing: dueMinor > 0 ? 'D1_30' : 'NOT_DUE',
      version: 1,
      presentation: null,
      receipts: [],
      warnings: [],
      originMode: 'OFFLINE',
      originDeviceName: 'Main Counter',
      originDeviceCode: allocated.deviceCode,
      deviceCreatedAt: nowIso,
    };

    // Persist in local-first client sales ledger
    const ledgerSnap = await ctx.db.getSnapshot<ServerSaleDetail[]>(LOCAL_SALES_LEDGER_KEY);
    const existing = Array.isArray(ledgerSnap?.data) ? ledgerSnap.data : [];
    await ctx.db.putSnapshot(LOCAL_SALES_LEDGER_KEY, [detail, ...existing]);

    // Enqueue FIFO sync write with 3A allowNegativeStockReconcile: true
    if (ctx.syncEngine) {
      await ctx.syncEngine.enqueue({
        endpoint: '/api/owner/pos/cash-sale',
        method: 'POST',
        payload: {
          offlineInvoiceNumber: allocated.number,
          originDeviceCode: allocated.deviceCode,
          allowNegativeStockReconcile: true,
          businessDate,
          partyId: body.partyId ? resolveOriginalId(partyId) : null,
          discountMinor,
          grandTotalMinor,
          paidMinor,
          dueMinor,
          lines: lines.map(l => ({
            productId: resolveOriginalId(l.productId),
            qty: l.qty / 1000,
            unitPrice: l.unitPriceMinor / 100,
            lineTotal: l.netAmountMinor / 100,
          })),
          payments: payments.map(p => ({
            accountCode: p.accountCode,
            amount: p.amountMinor / 100,
          })),
        },
      });
    }

    return jsonResponse({ data: detail }, 201);
  }

  // Online direct post to SherERP_Cloud
  const res = await ctx.ownerFetch('/api/owner/pos/cash-sale', {
    method: 'POST',
    body: JSON.stringify({
      businessDate,
      partyId: body.partyId ? resolveOriginalId(partyId) : null,
      discountMinor,
      grandTotalMinor,
      paidMinor,
      dueMinor,
      lines: lines.map(l => ({
        productId: resolveOriginalId(l.productId),
        qty: l.qty / 1000,
        unitPrice: l.unitPriceMinor / 100,
        lineTotal: l.netAmountMinor / 100,
      })),
      payments: payments.map(p => ({
        accountCode: p.accountCode,
        amount: p.amountMinor / 100,
      })),
    }),
    signal: ctx.signal,
  });
  if (res.status === 401 || res.status === 403) {
    return jsonResponse({ message: 'Owner session required.' }, 401);
  }
  const respBody = asRecord(await res.json().catch(() => ({}))) ?? {};
  if (!res.ok) {
    return jsonResponse(respBody, res.status);
  }
  const invoiceNo = asString(respBody.invoiceId ?? respBody.number) || `INV-${Date.now()}`;
  const detail: ServerSaleDetail = {
    id: toStableUlid('sale', invoiceNo),
    number: invoiceNo,
    partyId,
    isWalkIn: !body.partyId,
    customerName: body.partyId ? resolveOriginalId(partyId) : 'Walk-in Customer',
    customerPhone: null,
    customerGuardianName: null,
    customerAddress: null,
    businessDate,
    dueDate: null,
    status: 'POSTED',
    notes: asString(body.notes) || null,
    lines,
    payments,
    itemsTotalMinor,
    discountMinor,
    grandTotalMinor,
    paidMinor,
    dueMinor,
    changeMinor: Math.max(0, paidMinor - grandTotalMinor),
    advanceMinor: 0,
    ageing: dueMinor > 0 ? 'D1_30' : 'NOT_DUE',
    version: 1,
    presentation: null,
    receipts: [],
    warnings: [],
    originMode: 'ONLINE',
    originDeviceName: null,
    originDeviceCode: null,
    deviceCreatedAt: null,
  };
  return jsonResponse({ data: detail }, 201);
}

// --- 5. Drafts, Returns & Invoice Settings ---

async function handleListDrafts(ctx: SherErpBridgeContext): Promise<Response> {
  const snap = await ctx.db.getSnapshot<ServerSaleDraft[]>(POS_DRAFTS_BRIDGE_SNAPSHOT_KEY);
  const drafts = Array.isArray(snap?.data) ? snap.data : [];
  const payload: ServerSaleDraftsEnvelope = { data: drafts };
  return jsonResponse(payload, 200);
}

async function handleSaveDraft(ctx: SherErpBridgeContext): Promise<Response> {
  const body = asRecord(JSON.parse(ctx.bodyText || '{}')) ?? {};
  const draftId = toStableUlid('sale-draft', `DRF-${Date.now()}`);
  const nowIso = new Date().toISOString();
  const draft: ServerSaleDraft = {
    id: draftId,
    label: asString(body.label) || 'POS Draft',
    customerName: asString(body.customerName) || null,
    itemCount: Math.max(0, Math.round(finiteNumber(body.itemCount, 0))),
    grandTotalMinor: Math.max(0, Math.round(finiteNumber(body.grandTotalMinor, 0))),
    businessDate: nowIso.slice(0, 10),
    savedAt: nowIso,
    cart: asRecord(body.cart) ?? {},
  };
  const snap = await ctx.db.getSnapshot<ServerSaleDraft[]>(POS_DRAFTS_BRIDGE_SNAPSHOT_KEY);
  const existing = Array.isArray(snap?.data) ? snap.data : [];
  await ctx.db.putSnapshot(POS_DRAFTS_BRIDGE_SNAPSHOT_KEY, [draft, ...existing]);
  if (ctx.syncEngine) {
    await ctx.syncEngine.enqueue({
      endpoint: '/api/owner/pos/drafts',
      method: 'POST',
      payload: { ...draft },
    });
  }
  return jsonResponse({ data: draft }, 201);
}

async function handleSalesReturns(): Promise<Response> {
  const payload: ServerSalesReturnHistory = {
    returns: [],
    nextCursor: null,
    totalValueMinor: 0,
    totalRefundMinor: 0,
  };
  return jsonResponse(payload, 200);
}

async function handleGetInvoiceSettings(ctx: SherErpBridgeContext): Promise<Response> {
  const readCached = async (): Promise<ServerInvoiceSettings | null> => {
    const snap = await ctx.db.getSnapshot<ServerInvoiceSettings>(INVOICE_SETTINGS_BRIDGE_SNAPSHOT_KEY);
    return snap?.data ?? null;
  };

  let shopName: string | null = 'My Business';
  let shopPhone: string | null = null;
  let shopAddress: string | null = null;
  let language: 'EN' | 'BN' = 'EN';
  let defaultTemplate: 'A4' | 'THERMAL_80' = 'A4';
  let thermalPaper: '58mm' | '80mm' = '80mm';
  let footerText: string | null = null;
  let hasLogo = false;

  if (!ctx.isOnline()) {
    const cached = await readCached();
    if (cached) return jsonResponse({ data: cached }, 200);
  } else {
    try {
      const [settingsRes, designRes] = await Promise.all([
        ctx.ownerFetch('/api/owner/settings', { method: 'GET', signal: ctx.signal }),
        ctx.ownerFetch('/api/owner/settings/invoice-design', { method: 'GET', signal: ctx.signal }),
      ]);
      if (settingsRes.status === 401 || settingsRes.status === 403) {
        return jsonResponse({ message: 'Owner session required.' }, 401);
      }
      if (settingsRes.ok) {
        const sRaw = asRecord(await settingsRes.json().catch(() => ({})));
        const sData = asRecord(asRecord(sRaw?.data)?.settings) ?? {};
        shopName = asString(sData['Shop Name']) || shopName;
        shopPhone = asString(sData['Shop Phone']) || null;
        shopAddress = asString(sData['Shop Address']) || null;
      }
      if (designRes.ok) {
        const dRaw = asRecord(await designRes.json().catch(() => ({})));
        const dOuter = asRecord(dRaw?.data) ?? {};
        const dSettings = asRecord(dOuter.settings) ?? {};
        const langRaw = asString(dSettings['Invoice Language']).toLowerCase();
        language = langRaw === 'bn' ? 'BN' : 'EN';
        const paperRaw = asString(dSettings['Invoice Paper Size']).toLowerCase();
        defaultTemplate = paperRaw === '80mm' || paperRaw === '58mm' ? 'THERMAL_80' : 'A4';
        thermalPaper = paperRaw === '58mm' ? '58mm' : '80mm';
        footerText = asString(dSettings['Invoice Footer']) || null;
        hasLogo = Boolean(dOuter.logoDataUri);
      }
    } catch {
      const cached = await readCached();
      if (cached) return jsonResponse({ data: cached }, 200);
    }
  }

  const data: ServerInvoiceSettings = {
    language,
    defaultTemplate,
    showLogo: hasLogo,
    showBusinessBlock: true,
    showCustomerBlock: true,
    showSku: true,
    showBarcode: false,
    showDiscount: true,
    showPaymentBreakdown: true,
    showDue: true,
    showAmountInWords: true,
    headerText: null,
    showHeaderText: false,
    invoiceTitle: null,
    businessNameEn: shopName,
    proprietorName: null,
    proprietorNote: null,
    businessDescription: null,
    businessPhone2: null,
    contactPhones: [],
    mfsNumbers: [],
    terms: [],
    paymentTermsDays: 0,
    paymentTermsLabel: null,
    thermalPaper,
    showSignatureLines: true,
    hasLogo,
    businessName: shopName,
    businessAddress: shopAddress,
    businessPhone: shopPhone,
    footerText,
    termsText: null,
    businessPadEnabled: false,
    businessPadTopMm: 0,
    pageMarginMm: 10,
  };
  await ctx.db.putSnapshot(INVOICE_SETTINGS_BRIDGE_SNAPSHOT_KEY, data);
  const env: ServerInvoiceSettingsEnvelope = { data };
  return jsonResponse(env, 200);
}

export function registerSherErpPosSalesBridge(): () => void {
  const unsubs = [
    registerSherErpRouteHandler({
      id: 'sb03-pos-products',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/sales/pos-products',
      handle: handlePosProducts,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-pos-customers-v2',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v2/parties',
      handle: handlePosCustomers,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-customer-standing',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v1\/customers\/[0-7][0-9A-HJKMNP-TV-Z]{25}\/standing$/.test(pathname),
      handle: handleCustomerStanding,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-money-accounts',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/money/accounts',
      handle: handleMoneyAccounts,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-sales-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/sales',
      handle: handleListSales,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-sales-detail',
      match: (method, pathname) =>
        method === 'GET' && /^\/api\/v1\/sales\/[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(pathname),
      handle: handleGetSaleDetail,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-sales-create',
      match: (method, pathname) => method === 'POST' && pathname === '/api/v1/sales',
      handle: handlePostSale,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-drafts-list',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/sales/drafts',
      handle: handleListDrafts,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-drafts-create',
      match: (method, pathname) => method === 'POST' && pathname === '/api/v1/sales/drafts',
      handle: handleSaveDraft,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-sales-returns',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/sales-returns',
      handle: handleSalesReturns,
    }),
    registerSherErpRouteHandler({
      id: 'sb03-invoice-settings-get',
      match: (method, pathname) => method === 'GET' && pathname === '/api/v1/sales/invoice-settings',
      handle: handleGetInvoiceSettings,
    }),
  ];
  return () => {
    for (const unsub of unsubs) unsub();
  };
}
