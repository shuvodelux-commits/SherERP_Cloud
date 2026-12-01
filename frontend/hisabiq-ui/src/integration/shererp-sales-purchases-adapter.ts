/**
 * SherERP Live Sales & Purchases Read Adapters (`/api/owner/sales` + `/api/owner/purchases`)
 * with Offline IndexedDB Snapshot Caching and HisabIQ_ui 6-Design InvoiceData Mapper.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Persists verified online snapshots into IndexedDB (`snapshots['sales_history']` &
 *   `snapshots['purchases_history']`) for full offline browsing.
 * - Fails closed on `401`/`403` without serving stale cached data.
 * - Maps live sales records into HisabIQ_ui's `InvoiceData` shape so all 6 invoice designs
 *   (`standard`, `classic`, `compact`, `modern`, `elegant`, `bold`) render real invoices.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';
import type { InvoiceData, SampleLine } from '../settings/magic/invoice/sampleInvoice.ts';
import type { SherErpShopProfile } from './shererp-settings-adapter.ts';

export const SALES_SNAPSHOT_KEY = 'sales_history';
export const PURCHASES_SNAPSHOT_KEY = 'purchases_history';

export interface SherErpSaleLine {
  readonly productId: string;
  readonly name: string;
  readonly nameBn: string;
  readonly sku: string;
  readonly qty: number;
  readonly unit: string;
  readonly rate: number;
  readonly lineTotal: number;
}

export interface SherErpSaleRecord {
  readonly invoiceId: string;
  readonly date: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly customerAddress: string;
  readonly subtotal: number;
  readonly discount: number;
  readonly total: number;
  readonly paid: number;
  readonly due: number;
  readonly paymentMethod: string;
  readonly status: string;
  readonly servedBy: string;
  readonly lines: readonly SherErpSaleLine[];
}

export interface SherErpSalesSummary {
  readonly totalInvoices: number;
  readonly totalSales: number;
  readonly totalPaid: number;
  readonly totalDue: number;
}

export interface SherErpSalesPayload {
  readonly sales: readonly SherErpSaleRecord[];
  readonly summary: SherErpSalesSummary;
}

export interface SherErpPurchaseRecord {
  readonly purchaseId: string;
  readonly date: string;
  readonly supplierName: string;
  readonly supplierId: string;
  readonly total: number;
  readonly paid: number;
  readonly due: number;
  readonly paymentMethod: string;
  readonly status: string;
  readonly itemCount: number;
}

export interface SherErpPurchasesSummary {
  readonly totalBills: number;
  readonly totalAmount: number;
  readonly totalPaid: number;
  readonly totalDue: number;
}

export interface SherErpPurchasesPayload {
  readonly purchases: readonly SherErpPurchaseRecord[];
  readonly summary: SherErpPurchasesSummary;
}

export type LedgerDataSource =
  | 'live'
  | 'offline-cache'
  | 'empty-offline'
  | 'unauthorized'
  | 'error';

export interface SherErpSalesResult {
  readonly source: LedgerDataSource;
  readonly data: SherErpSalesPayload | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface SherErpPurchasesResult {
  readonly source: LedgerDataSource;
  readonly data: SherErpPurchasesPayload | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface FetchAdapterOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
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

function roundMoney(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100) / 100;
}

function parseMoney(rec: Record<string, unknown>, keys: readonly string[], paisaKeys: readonly string[] = []): number {
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null && rec[k] !== '') {
      return roundMoney(finiteNumber(rec[k]));
    }
  }
  for (const pk of paisaKeys) {
    if (rec[pk] !== undefined && rec[pk] !== null && rec[pk] !== '') {
      return roundMoney(finiteNumber(rec[pk]) / 100);
    }
  }
  return 0;
}

export function normalizeSherErpSales(raw: unknown): SherErpSalesPayload {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(dataRec?.sales)
      ? (dataRec!.sales as unknown[])
      : Array.isArray(dataRec?.invoices)
        ? (dataRec!.invoices as unknown[])
        : Array.isArray(outer?.sales)
          ? (outer!.sales as unknown[])
          : Array.isArray(outer?.data)
            ? (outer!.data as unknown[])
            : [];

  const sales: SherErpSaleRecord[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const invoiceId = asString(rec.invoiceId ?? rec.invoice_id ?? rec.saleId ?? rec.id ?? rec.number);
    if (!invoiceId || seen.has(invoiceId)) continue;
    seen.add(invoiceId);

    const rawLines = Array.isArray(rec.items)
      ? rec.items
      : Array.isArray(rec.lines)
        ? rec.lines
        : [];
    const lines: SherErpSaleLine[] = [];
    for (const lEntry of rawLines) {
      const lRec = asRecord(lEntry);
      if (!lRec) continue;
      const name = asString(lRec.productName ?? lRec.name ?? lRec.product_name) || 'Item';
      const qty = finiteNumber(lRec.qty ?? lRec.quantity, 1);
      const rate = parseMoney(lRec, ['rate', 'unitPrice', 'unit_price'], ['unitPricePaisa', 'unit_price_paisa']);
      const lineTotal =
        parseMoney(lRec, ['lineTotal', 'total', 'amount'], ['lineTotalPaisa', 'line_total_paisa']) ||
        roundMoney(qty * rate);
      lines.push({
        productId: asString(lRec.productId ?? lRec.product_id),
        name,
        nameBn: asString(lRec.nameBn ?? lRec.name_bn) || name,
        sku: asString(lRec.sku),
        qty,
        unit: asString(lRec.unit ?? lRec.unitName) || 'pcs',
        rate,
        lineTotal,
      });
    }

    const total = parseMoney(rec, ['total', 'grandTotal', 'netTotal', 'totalAmount'], ['totalPaisa', 'grand_total_paisa']);
    const discount = parseMoney(rec, ['discount', 'discountAmount'], ['discountPaisa', 'discount_paisa']);
    const subtotal =
      parseMoney(rec, ['subtotal', 'subTotal'], ['subtotalPaisa']) || roundMoney(total + discount);
    const paid = parseMoney(rec, ['paid', 'paidAmount', 'amountPaid'], ['paidPaisa', 'paid_paisa']);
    const due =
      rec.due !== undefined || rec.dueAmount !== undefined || rec.duePaisa !== undefined
        ? parseMoney(rec, ['due', 'dueAmount'], ['duePaisa', 'due_paisa'])
        : roundMoney(Math.max(0, total - paid));

    sales.push({
      invoiceId,
      date: asString(rec.date ?? rec.saleDate ?? rec.sale_date ?? rec.createdAt),
      customerName: asString(rec.customerName ?? rec.customer_name ?? rec.partyName) || 'Walk-in Customer',
      customerPhone: asString(rec.customerPhone ?? rec.customer_phone ?? rec.phone),
      customerAddress: asString(rec.customerAddress ?? rec.customer_address ?? rec.address),
      subtotal,
      discount,
      total,
      paid,
      due,
      paymentMethod: asString(rec.paymentMethod ?? rec.payment_method) || 'Cash',
      status: asString(rec.status) || (due > 0 ? 'Due' : 'Paid'),
      servedBy: asString(rec.servedBy ?? rec.createdBy ?? rec.cashier) || 'Owner',
      lines,
    });
  }

  return {
    sales,
    summary: {
      totalInvoices: sales.length,
      totalSales: roundMoney(sales.reduce((s, r) => s + r.total, 0)),
      totalPaid: roundMoney(sales.reduce((s, r) => s + r.paid, 0)),
      totalDue: roundMoney(sales.reduce((s, r) => s + r.due, 0)),
    },
  };
}

export function normalizeSherErpPurchases(raw: unknown): SherErpPurchasesPayload {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data);
  const rawList = Array.isArray(raw)
    ? raw
    : Array.isArray(dataRec?.purchases)
      ? (dataRec!.purchases as unknown[])
      : Array.isArray(outer?.purchases)
        ? (outer!.purchases as unknown[])
        : Array.isArray(outer?.data)
          ? (outer!.data as unknown[])
          : [];

  const purchases: SherErpPurchaseRecord[] = [];
  const seen = new Set<string>();
  for (const entry of rawList) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const purchaseId = asString(rec.purchaseId ?? rec.purchase_id ?? rec.billId ?? rec.id);
    if (!purchaseId || seen.has(purchaseId)) continue;
    seen.add(purchaseId);

    const total = parseMoney(rec, ['total', 'grandTotal', 'totalAmount'], ['totalPaisa', 'total_paisa']);
    const paid = parseMoney(rec, ['paid', 'paidAmount'], ['paidPaisa', 'paid_paisa']);
    const due =
      rec.due !== undefined || rec.dueAmount !== undefined || rec.duePaisa !== undefined
        ? parseMoney(rec, ['due', 'dueAmount'], ['duePaisa', 'due_paisa'])
        : roundMoney(Math.max(0, total - paid));

    const itemCount = Array.isArray(rec.items)
      ? rec.items.length
      : Math.max(0, Math.round(finiteNumber(rec.itemCount ?? rec.lineCount, 0)));

    purchases.push({
      purchaseId,
      date: asString(rec.date ?? rec.purchaseDate ?? rec.purchasedOn ?? rec.purchased_on),
      supplierName: asString(rec.supplierName ?? rec.supplier_name ?? rec.partyName) || 'Supplier',
      supplierId: asString(rec.supplierId ?? rec.supplier_id),
      total,
      paid,
      due,
      paymentMethod: asString(rec.paymentMethod ?? rec.payment_method) || 'Credit',
      status: asString(rec.status) || (due > 0 ? 'Due' : 'Paid'),
      itemCount,
    });
  }

  return {
    purchases,
    summary: {
      totalBills: purchases.length,
      totalAmount: roundMoney(purchases.reduce((s, r) => s + r.total, 0)),
      totalPaid: roundMoney(purchases.reduce((s, r) => s + r.paid, 0)),
      totalDue: roundMoney(purchases.reduce((s, r) => s + r.due, 0)),
    },
  };
}

/**
 * Maps a live SherERP sale record + shop profile into HisabIQ_ui's `InvoiceData` shape
 * so all 6 invoice designs (`standard`, `classic`, `compact`, `modern`, `elegant`, `bold`)
 * and all 4 paper layouts (`a4`, `80mm`, `58mm`, `pad`) render authentic invoices.
 */
export function buildInvoiceDataFromSale(
  sale: SherErpSaleRecord,
  profile?: Partial<SherErpShopProfile> | null,
): InvoiceData {
  const lines: SampleLine[] =
    sale.lines.length > 0
      ? sale.lines.map(line => ({
          name: line.name,
          nameBn: line.nameBn || line.name,
          sku: line.sku || line.productId || 'ITEM',
          qty: line.qty,
          unit: line.unit || 'pcs',
          unitBn: line.unit || 'পিস',
          rate: line.rate,
        }))
      : [
          {
            name: `Invoice ${sale.invoiceId}`,
            nameBn: `চালান ${sale.invoiceId}`,
            sku: sale.invoiceId,
            qty: 1,
            unit: 'bill',
            unitBn: 'বিল',
            rate: sale.subtotal || sale.total,
          },
        ];

  const methodLower = sale.paymentMethod.toLowerCase();
  const payKey: 'cash' | 'bkash' | 'nagad' | 'bank' = methodLower.includes('bkash')
    ? 'bkash'
    : methodLower.includes('nagad')
      ? 'nagad'
      : methodLower.includes('bank')
        ? 'bank'
        : 'cash';

  return {
    number: sale.invoiceId,
    date: sale.date || new Date().toISOString(),
    customer: {
      name: sale.customerName,
      nameBn: sale.customerName,
      phone: sale.customerPhone,
      address: sale.customerAddress,
      addressBn: sale.customerAddress,
    },
    business: {
      name: profile?.shopName || 'My Business',
      nameBn: profile?.shopNameBn || profile?.shopName || 'আমার ব্যবসা',
      phone: profile?.phone || '',
      address: profile?.address || '',
      addressBn: profile?.address || '',
    },
    servedBy: sale.servedBy || 'Owner',
    servedByBn: sale.servedBy || 'মালিক',
    discount: sale.discount,
    payments: sale.paid > 0 ? [{ method: payKey, amount: sale.paid }] : [],
    lines,
  };
}

export async function fetchSherErpSales(
  options: FetchAdapterOptions = {},
): Promise<SherErpSalesResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const readCached = async (): Promise<SherErpSalesResult> => {
    const cached = await db.getSnapshot<SherErpSalesPayload>(SALES_SNAPSHOT_KEY);
    if (cached && cached.data && Array.isArray(cached.data.sales)) {
      return {
        source: 'offline-cache',
        data: normalizeSherErpSales({ sales: cached.data.sales }),
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return { source: 'empty-offline', data: null, updatedAtMs: null };
  };

  if (!checkOnline()) return readCached();

  let res: Response;
  try {
    res = await fetchImpl('/api/owner/sales', {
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
      error: err instanceof Error ? err.message : 'Network error loading sales',
    };
  }

  if (res.status === 401 || res.status === 403) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live sales.',
    };
  }

  if (!res.ok) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Sales history unavailable (HTTP ${res.status})`,
    };
  }

  try {
    const payload = normalizeSherErpSales(await res.json());
    const saved = await db.putSnapshot<SherErpSalesPayload>(SALES_SNAPSHOT_KEY, payload);
    return { source: 'live', data: payload, updatedAtMs: saved.updatedAtMs };
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Invalid sales response',
    };
  }
}

export async function fetchSherErpPurchases(
  options: FetchAdapterOptions = {},
): Promise<SherErpPurchasesResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const readCached = async (): Promise<SherErpPurchasesResult> => {
    const cached = await db.getSnapshot<SherErpPurchasesPayload>(PURCHASES_SNAPSHOT_KEY);
    if (cached && cached.data && Array.isArray(cached.data.purchases)) {
      return {
        source: 'offline-cache',
        data: normalizeSherErpPurchases({ purchases: cached.data.purchases }),
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return { source: 'empty-offline', data: null, updatedAtMs: null };
  };

  if (!checkOnline()) return readCached();

  let res: Response;
  try {
    res = await fetchImpl('/api/owner/purchases', {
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
      error: err instanceof Error ? err.message : 'Network error loading purchases',
    };
  }

  if (res.status === 401 || res.status === 403) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live purchases.',
    };
  }

  if (!res.ok) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Purchases history unavailable (HTTP ${res.status})`,
    };
  }

  try {
    const payload = normalizeSherErpPurchases(await res.json());
    const saved = await db.putSnapshot<SherErpPurchasesPayload>(PURCHASES_SNAPSHOT_KEY, payload);
    return { source: 'live', data: payload, updatedAtMs: saved.updatedAtMs };
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Invalid purchases response',
    };
  }
}
