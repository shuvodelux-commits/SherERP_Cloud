/**
 * M03/M06 Owner POS Drafts, Phone Sales History & FIFO Profit Preview D1 adapter
 * (M13-DB2 TypeScript).
 * Drafts are non-financial and guarded by SQL-time shop_identity + shop_owner_write_grant.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordSuffix } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

export interface OwnerSalesDraftSummaryItem {
  readonly draftId: string;
  readonly draftNo: string;
  readonly version: number;
  readonly actorId: string;
  readonly createdBy: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly itemCount: number;
  readonly grandTotal: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OwnerSalesDraftDetail extends OwnerSalesDraftSummaryItem {
  readonly payload: unknown;
}

export interface OwnerSalesDraftPreview {
  readonly draftId: string;
  readonly draftNo: string;
  readonly version: number;
  readonly actorId: string;
  readonly createdBy: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly items: readonly unknown[];
  readonly subtotal: number;
  readonly discount: number;
  readonly grandTotal: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SaveOwnerSalesDraftOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly payload?: unknown;
}

export interface UpdateOwnerSalesDraftOptions {
  readonly token?: unknown;
  readonly draftId?: unknown;
  readonly expectedVersion?: unknown;
  readonly payload?: unknown;
}

export interface DeleteOwnerSalesDraftOptions {
  readonly token?: unknown;
  readonly draftId?: unknown;
  readonly expectedVersion?: unknown;
  readonly reason?: unknown;
  readonly isStaff?: boolean;
  readonly actorSubject?: unknown;
  readonly staffRoleName?: unknown;
}

export interface OwnerSalesDraftWriteResult {
  readonly status: 'created' | 'updated' | 'deleted' | 'invalid' | 'denied' | 'conflict';
  readonly message?: string;
  readonly draftId?: string;
  readonly draftNo?: string;
  readonly version?: number;
}

export interface OwnerPhoneSaleRecord {
  readonly invoiceId: string;
  readonly date: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly grandTotal: number;
  readonly paidAmount: number;
  readonly dueAmount: number;
  readonly paymentType: string;
}

export interface OwnerPosProfitPreviewLine {
  readonly productId: string;
  readonly quantity: number;
  readonly revenue: number;
  readonly estimatedCost: number;
  readonly profit: number;
}

export interface OwnerPosProfitPreview {
  readonly totalRevenue: number;
  readonly totalCost: number;
  readonly grossProfit: number;
  readonly marginPercent: number;
  readonly lines: OwnerPosProfitPreviewLine[];
}

interface SummarizedDraftPayload {
  readonly items: readonly unknown[];
  readonly itemCount: number;
  readonly subtotal: number;
  readonly discount: number;
  readonly grandTotal: number;
  readonly grandTotalPaisa: number;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly payloadJson: string;
}

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

interface DraftSummaryRow {
  readonly draft_id: string;
  readonly draft_no: string;
  readonly version: number;
  readonly actor_id?: string | null;
  readonly customer_name?: string | null;
  readonly customer_phone?: string | null;
  readonly item_count: number;
  readonly grand_total_paisa: number;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface DraftDetailRow extends DraftSummaryRow {
  readonly payload_json: string;
}

interface DraftReturningRow {
  readonly draft_id: string;
  readonly draft_no: string;
  readonly version: number;
}

interface V1SaleReceiptRow {
  readonly sequence: number;
  readonly product_name?: string | null;
  readonly quantity_micro?: number | null;
  readonly subtotal_paisa: number;
  readonly customer_name?: string | null;
  readonly customer_phone?: string | null;
  readonly created_at_ms: number;
}

interface V2SaleRow {
  readonly sequence: number;
  readonly invoice_id: string;
  readonly sale_date?: string | null;
  readonly customer_id?: string | null;
  readonly customer_name?: string | null;
  readonly customer_phone?: string | null;
  readonly total_paisa?: number | null;
  readonly paid_paisa?: number | null;
  readonly due_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly created_at_ms?: number | null;
}

interface StockLotRow {
  readonly sequence: number;
  readonly product_id: string;
  readonly qty_micro?: number | null;
  readonly unit_cost_paisa?: number | null;
  readonly purchased_on?: string | null;
}

interface ProductFallbackCostRow {
  readonly product_id: string;
  readonly purchase_price_text?: string | number | null;
}

const DRAFT_ID = /^DRF-[0-9]{6,}$/;
const CUSTOMER_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const MICRO = 1_000_000;

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

function summarizeDraftPayload(payload: unknown): SummarizedDraftPayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  const items = Array.isArray(rec.items) ? rec.items : [];
  if (items.length === 0 || items.length > 200) return null;
  let subtotal = 0;
  for (const it of items) {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return null;
    const itemRec = it as Record<string, unknown>;
    const qty = Number(itemRec.quantity ?? itemRec.qty);
    const price = Number(itemRec.unitPrice ?? itemRec.rate ?? itemRec.price ?? 0);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) {
      return null;
    }
    subtotal += qty * price;
  }
  const rawDiscount =
    rec.discount === undefined || rec.discount === null || rec.discount === ''
      ? 0
      : Number(rec.discount);
  if (!Number.isFinite(rawDiscount) || rawDiscount < 0 || rawDiscount > subtotal + 0.0001) {
    return null;
  }
  const discount = Math.min(subtotal, Math.max(0, rawDiscount));
  const grandTotal = Math.max(0, subtotal - discount);
  const grandTotalPaisa = Math.round(grandTotal * 100);
  if (!Number.isSafeInteger(grandTotalPaisa) || grandTotalPaisa < 0) return null;
  const customerObj =
    rec.customer && typeof rec.customer === 'object' && !Array.isArray(rec.customer)
      ? (rec.customer as Record<string, unknown>)
      : null;
  const customerName = String(rec.customerName ?? customerObj?.name ?? '').trim().slice(0, 120);
  const customerPhone = String(rec.customerPhone ?? customerObj?.phone ?? '').trim().slice(0, 40);
  return {
    items,
    itemCount: items.length,
    subtotal: Math.round(subtotal * 100) / 100,
    discount: Math.round(discount * 100) / 100,
    grandTotal: grandTotalPaisa / 100,
    grandTotalPaisa,
    customerName,
    customerPhone,
    payloadJson: JSON.stringify(payload),
  };
}

function resolveDraftActorId(subject: unknown): string {
  const s = String(subject || 'owner').trim();
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return 'google:' + s;
}

function formatDraftCreatorLabel(actorId: string, staffNameById: Map<string, string>): string {
  if (!actorId || actorId.startsWith('google:')) return 'Owner';
  if (actorId.startsWith('staff:')) {
    const uid = actorId.slice(6);
    return staffNameById.get(uid) || uid || 'Staff';
  }
  return actorId;
}

async function readStaffNameMap(db: D1DatabaseLike): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!(await hasTable(db, 'owner_staff_users'))) return map;
  const res = await db
    .prepare('SELECT user_id, full_name FROM owner_staff_users LIMIT 500')
    .all<{ readonly user_id?: string; readonly full_name?: string }>()
    .catch(() => null);
  for (const r of res?.results || []) {
    if (r.user_id && r.full_name) map.set(r.user_id, r.full_name);
  }
  return map;
}

export async function listOwnerSalesDrafts(
  db: D1DatabaseLike,
): Promise<OwnerSalesDraftSummaryItem[]> {
  if (!(await hasTable(db, 'owner_sales_drafts'))) return [];
  const [res, staffMap] = await Promise.all([
    db
      .prepare(`
      SELECT draft_id, draft_no, version, actor_id, customer_name, customer_phone,
             item_count, grand_total_paisa, created_at_ms, updated_at_ms
      FROM owner_sales_drafts
      WHERE status = 'Active'
      ORDER BY updated_at_ms DESC, sequence DESC
      LIMIT 200
    `)
      .all<DraftSummaryRow>(),
    readStaffNameMap(db),
  ]);
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Draft list unavailable');
  }
  return res.results.map((r) => {
    const actorId = String(r.actor_id || '');
    return {
      draftId: r.draft_id,
      draftNo: r.draft_no,
      version: r.version,
      actorId,
      createdBy: formatDraftCreatorLabel(actorId, staffMap),
      customerName: r.customer_name || 'Walk-in',
      customerPhone: r.customer_phone || '',
      itemCount: r.item_count,
      grandTotal: r.grand_total_paisa / 100,
      createdAt: new Date(r.created_at_ms).toISOString(),
      updatedAt: new Date(r.updated_at_ms).toISOString(),
    };
  });
}

export async function readOwnerSalesDraft(
  db: D1DatabaseLike | null | undefined,
  draftId: unknown,
): Promise<OwnerSalesDraftDetail | null> {
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) {
    throw new TypeError('Invalid draft ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_sales_drafts'))) return null;
  const [row, staffMap] = await Promise.all([
    db
      .prepare(`
      SELECT draft_id, draft_no, version, actor_id, customer_name, customer_phone,
             item_count, grand_total_paisa, payload_json, created_at_ms, updated_at_ms
      FROM owner_sales_drafts
      WHERE draft_id = ? AND status = 'Active'
      LIMIT 1
    `)
      .bind(draftId)
      .first<DraftDetailRow>(),
    readStaffNameMap(db),
  ]);
  if (!row) return null;
  const payload: unknown = JSON.parse(row.payload_json);
  const actorId = String(row.actor_id || '');
  return {
    draftId: row.draft_id,
    draftNo: row.draft_no,
    version: row.version,
    actorId,
    createdBy: formatDraftCreatorLabel(actorId, staffMap),
    customerName: row.customer_name || 'Walk-in',
    customerPhone: row.customer_phone || '',
    itemCount: row.item_count,
    grandTotal: row.grand_total_paisa / 100,
    payload,
    createdAt: new Date(row.created_at_ms).toISOString(),
    updatedAt: new Date(row.updated_at_ms).toISOString(),
  };
}

export async function readOwnerSalesDraftPreview(
  db: D1DatabaseLike | null | undefined,
  draftId: unknown,
): Promise<OwnerSalesDraftPreview | null> {
  const draft = await readOwnerSalesDraft(db, draftId);
  if (!draft) return null;
  const summary = summarizeDraftPayload(draft.payload);
  return {
    draftId: draft.draftId,
    draftNo: draft.draftNo,
    version: draft.version,
    actorId: draft.actorId,
    createdBy: draft.createdBy,
    customerName: draft.customerName,
    customerPhone: draft.customerPhone,
    items: summary?.items || [],
    subtotal: summary?.subtotal ?? draft.grandTotal,
    discount: summary?.discount ?? 0,
    grandTotal: draft.grandTotal,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
  };
}

export async function saveOwnerSalesDraft(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload }: SaveOwnerSalesDraftOptions = {},
): Promise<OwnerSalesDraftWriteResult> {
  const summary = summarizeDraftPayload(payload);
  if (!summary) return { status: 'invalid', message: 'Draft requires at least one valid item.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const seqHint = nextOwnerRecordSuffix(now);
  const draftId = 'DRF-' + seqHint;
  const draftNo = 'DRAFT-' + seqHint;
  const actorId = resolveDraftActorId(ownerSubject);

  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_sales_drafts(
        draft_id, draft_no, version, actor_id, customer_name, customer_phone,
        item_count, grand_total_paisa, payload_json, status, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, 1, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${auth.sql}
      RETURNING draft_id, draft_no, version
    `)
      .bind(
        draftId,
        draftNo,
        actorId,
        summary.customerName,
        summary.customerPhone,
        summary.itemCount,
        summary.grandTotalPaisa,
        summary.payloadJson,
        now,
        now,
        ...auth.bindings,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Draft save unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  const created = ins.results?.[0] as DraftReturningRow | undefined;
  if (!created) throw new Error('Draft save not confirmed');
  return {
    status: 'created',
    draftId: created.draft_id,
    draftNo: created.draft_no,
    version: created.version,
  };
}

export async function updateOwnerSalesDraft(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, draftId, expectedVersion, payload }: UpdateOwnerSalesDraftOptions = {},
): Promise<OwnerSalesDraftWriteResult> {
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) {
    return { status: 'invalid', message: 'Invalid draft ID.' };
  }
  const ver = Number(expectedVersion);
  if (!Number.isSafeInteger(ver) || ver < 1) {
    return { status: 'invalid', message: 'Valid draft version is required.' };
  }
  const summary = summarizeDraftPayload(payload);
  if (!summary) return { status: 'invalid', message: 'Draft requires at least one valid item.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();

  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_sales_drafts
      SET version = version + 1, customer_name = ?, customer_phone = ?,
          item_count = ?, grand_total_paisa = ?, payload_json = ?, updated_at_ms = ?
      WHERE draft_id = ? AND version = ? AND status = 'Active' AND ${auth.sql}
      RETURNING draft_id, draft_no, version
    `)
      .bind(
        summary.customerName,
        summary.customerPhone,
        summary.itemCount,
        summary.grandTotalPaisa,
        summary.payloadJson,
        now,
        draftId,
        ver,
        ...auth.bindings,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Draft update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  const updated = upd.results?.[0] as DraftReturningRow | undefined;
  if (!updated) {
    return {
      status: 'conflict',
      message: 'Draft was modified or deleted elsewhere. Reload and try again.',
    };
  }
  return {
    status: 'updated',
    draftId: updated.draft_id,
    draftNo: updated.draft_no,
    version: updated.version,
  };
}

export async function deleteOwnerSalesDraft(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    draftId,
    expectedVersion,
    reason = '',
    isStaff = false,
    actorSubject = '',
    staffRoleName = '',
  }: DeleteOwnerSalesDraftOptions = {},
): Promise<OwnerSalesDraftWriteResult> {
  if (typeof draftId !== 'string' || !DRAFT_ID.test(draftId)) {
    return { status: 'invalid', message: 'Invalid draft ID.' };
  }
  const ver = Number(expectedVersion);
  if (!Number.isSafeInteger(ver) || ver < 1) {
    return { status: 'invalid', message: 'Valid draft version is required.' };
  }
  const cleanReason = String(reason ?? '').trim().slice(0, 250);
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();

  // S18: Only Creator, Manager, or Owner can delete someone else's held draft
  if (isStaff) {
    const normRole = String(staffRoleName ?? '').trim().toLowerCase();
    const isManagerOrAdmin = ['administrator', 'admin', 'manager', 'owner'].includes(normRole);
    if (!isManagerOrAdmin) {
      const existing = await auth.db
        .prepare("SELECT actor_id FROM owner_sales_drafts WHERE draft_id = ? AND status = 'Active' LIMIT 1")
        .bind(draftId)
        .first<{ readonly actor_id?: string | null }>();
      const callerActorId = resolveDraftActorId(actorSubject);
      if (existing && String(existing.actor_id || '') !== callerActorId) {
        return {
          status: 'denied',
          message: 'Only the draft creator, Manager, or Owner can delete this draft.',
        };
      }
    }
  }

  const [del, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_sales_drafts
      SET status = 'Deleted', deleted_reason = ?, updated_at_ms = ?
      WHERE draft_id = ? AND version = ? AND status = 'Active' AND ${auth.sql}
      RETURNING draft_id
    `)
      .bind(cleanReason, now, draftId, ver, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('Draft delete unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) {
    return { status: 'conflict', message: 'Draft version changed or already removed.' };
  }
  return { status: 'deleted', draftId };
}

export async function findOwnerSalesByPhone(
  db: D1DatabaseLike,
  { phone = '', customerId = '' }: { readonly phone?: unknown; readonly customerId?: unknown } = {},
): Promise<OwnerPhoneSaleRecord[]> {
  const digits = String(phone ?? '').replace(/\D/g, '');
  const hasPhone = digits.length >= 4 && digits.length <= 20;
  const cleanCusId =
    typeof customerId === 'string' && CUSTOMER_ID_RE.test(customerId.trim())
      ? customerId.trim()
      : '';
  if (!hasPhone && !cleanCusId) return [];

  const [hasV1, hasV2] = await Promise.all([
    hasTable(db, 'owner_mvp_sale_receipts'),
    hasTable(db, 'owner_v2_sales'),
  ]);
  if (!hasV1 && !hasV2) return [];

  const combined: (OwnerPhoneSaleRecord & { readonly _sortMs: number })[] = [];
  if (hasV1 && hasPhone) {
    const res = await db
      .prepare(`
      SELECT sequence, product_name, quantity_micro, subtotal_paisa,
             customer_name, customer_phone, created_at_ms
      FROM owner_mvp_sale_receipts
      ORDER BY sequence DESC
      LIMIT 500
    `)
      .all<V1SaleReceiptRow>();
    if (res?.success !== true || !Array.isArray(res.results)) {
      throw new Error('Phone sales history unavailable');
    }
    for (const r of res.results) {
      if (!String(r.customer_phone || '').replace(/\D/g, '').includes(digits)) continue;
      combined.push({
        invoiceId: 'INV-' + String(r.sequence).padStart(6, '0'),
        date: dhakaTodayIso(r.created_at_ms),
        customerName: r.customer_name || 'Walk-in',
        customerPhone: r.customer_phone || '',
        grandTotal: r.subtotal_paisa / 100,
        paidAmount: r.subtotal_paisa / 100,
        dueAmount: 0,
        paymentType: 'Cash',
        _sortMs: Number(r.created_at_ms || 0),
      });
    }
  }

  if (hasV2) {
    const v2Res = await db
      .prepare(`
      SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
             total_paisa, paid_paisa, due_paisa, payment_method, created_at_ms
      FROM owner_v2_sales
      WHERE status = 'Posted'
      ORDER BY sale_date DESC, sequence DESC
      LIMIT 500
    `)
      .all<V2SaleRow>();
    if (v2Res?.success === true && Array.isArray(v2Res.results)) {
      for (const r of v2Res.results) {
        const phoneMatch =
          hasPhone && String(r.customer_phone || '').replace(/\D/g, '').includes(digits);
        const cusMatch = Boolean(cleanCusId && r.customer_id === cleanCusId);
        if (!phoneMatch && !cusMatch) continue;
        const duePaisa = Number(r.due_paisa || 0);
        combined.push({
          invoiceId: r.invoice_id,
          date: r.sale_date || dhakaTodayIso(Number(r.created_at_ms || 0)),
          customerName: r.customer_name || 'Walk-in',
          customerPhone: r.customer_phone || '',
          grandTotal: Number(r.total_paisa || 0) / 100,
          paidAmount: Number(r.paid_paisa || 0) / 100,
          dueAmount: duePaisa / 100,
          paymentType: r.payment_method || (duePaisa > 0 ? 'Credit' : 'Cash'),
          _sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
  }

  combined.sort((a, b) =>
    b.date === a.date
      ? b._sortMs - a._sortMs
      : String(b.date || '').localeCompare(String(a.date || '')),
  );
  return combined.slice(0, 50).map(({ _sortMs: _ignored, ...rest }) => rest);
}

export async function previewOwnerPosProfit(
  db: D1DatabaseLike | null | undefined,
  payload: unknown,
): Promise<OwnerPosProfitPreview> {
  const payloadRec =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : null;
  const items = Array.isArray(payloadRec?.items) ? payloadRec.items : [];
  if (items.length === 0 || !db || typeof db.prepare !== 'function') {
    return { totalRevenue: 0, totalCost: 0, grossProfit: 0, marginPercent: 0, lines: [] };
  }
  const [hasLots, hasV2Lots, hasProducts] = await Promise.all([
    hasTable(db, 'owner_mvp_stock_lots'),
    hasTable(db, 'owner_v2_stock_lots'),
    hasTable(db, 'products'),
  ]);
  const [v1LotRes, v2LotRes, prodRes] = await Promise.all([
    hasLots
      ? db
          .prepare(`
          SELECT sequence, product_id, qty_micro, unit_cost_paisa, purchased_on
          FROM owner_mvp_stock_lots
          WHERE qty_micro > 0
          ORDER BY purchased_on ASC, sequence ASC LIMIT 5000
        `)
          .all<StockLotRow>()
      : { results: [] as StockLotRow[] },
    hasV2Lots
      ? db
          .prepare(`
          SELECT sequence, product_id, qty_micro, unit_cost_paisa, purchased_on
          FROM owner_v2_stock_lots
          WHERE status = 'Active' AND qty_micro > 0
          ORDER BY purchased_on ASC, sequence ASC LIMIT 5000
        `)
          .all<StockLotRow>()
      : { results: [] as StockLotRow[] },
    hasProducts
      ? db
          .prepare(`
          SELECT product_id, purchase_price_text
          FROM products
          WHERE is_deleted = 0 LIMIT 5000
        `)
          .all<ProductFallbackCostRow>()
      : { results: [] as ProductFallbackCostRow[] },
  ]);

  const combinedLots = [
    ...(v1LotRes?.results || []).map((r) => ({ ...r, origin: 'v1' as const })),
    ...(v2LotRes?.results || []).map((r) => ({ ...r, origin: 'v2' as const })),
  ];
  combinedLots.sort((a, b) => {
    const d = String(a.purchased_on || '').localeCompare(String(b.purchased_on || ''));
    if (d !== 0) return d;
    if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
    return Number(a.sequence || 0) - Number(b.sequence || 0);
  });

  const lotsByProduct = new Map<string, { remaining: number; unitCost: number }[]>();
  for (const r of combinedLots) {
    let bucket = lotsByProduct.get(r.product_id);
    if (!bucket) {
      bucket = [];
      lotsByProduct.set(r.product_id, bucket);
    }
    bucket.push({
      remaining: Number(r.qty_micro || 0) / MICRO,
      unitCost: Number(r.unit_cost_paisa || 0) / 100,
    });
  }

  const fallbackCostByProduct = new Map<string, number>();
  for (const p of prodRes?.results || []) {
    const cost = Number(p.purchase_price_text ?? 0);
    if (Number.isFinite(cost) && cost > 0) {
      fallbackCostByProduct.set(p.product_id, cost);
    }
  }

  let totalRevenue = 0;
  let totalCost = 0;
  const lines: OwnerPosProfitPreviewLine[] = [];
  for (const rawIt of items) {
    const it =
      rawIt && typeof rawIt === 'object' && !Array.isArray(rawIt)
        ? (rawIt as Record<string, unknown>)
        : {};
    const productId = String(it.productId || '');
    const qty = Math.max(0, Number(it.quantity ?? it.qty ?? 0) || 0);
    const unitPrice = Math.max(0, Number(it.unitPrice ?? it.rate ?? it.price ?? 0) || 0);
    const lineRevenue = Math.round(qty * unitPrice * 100) / 100;
    let remainingToDraw = qty;
    let lineCost = 0;
    const pool = lotsByProduct.get(productId) || [];
    for (const lot of pool) {
      if (remainingToDraw <= 0) break;
      const take = Math.min(lot.remaining, remainingToDraw);
      lineCost += take * lot.unitCost;
      lot.remaining -= take;
      remainingToDraw -= take;
    }
    if (remainingToDraw > 0) {
      const fallbackCost = fallbackCostByProduct.get(productId) || 0;
      if (fallbackCost > 0) {
        lineCost += remainingToDraw * fallbackCost;
      }
    }
    lineCost = Math.round(lineCost * 100) / 100;
    totalRevenue += lineRevenue;
    totalCost += lineCost;
    lines.push({
      productId,
      quantity: qty,
      revenue: lineRevenue,
      estimatedCost: lineCost,
      profit: Math.round((lineRevenue - lineCost) * 100) / 100,
    });
  }
  const discount = Math.max(0, Number(payloadRec?.discount ?? 0) || 0);
  totalRevenue = Math.max(0, Math.round((totalRevenue - discount) * 100) / 100);
  totalCost = Math.round(totalCost * 100) / 100;
  const grossProfit = Math.round((totalRevenue - totalCost) * 100) / 100;
  const marginPercent =
    totalRevenue > 0 ? Math.round((grossProfit / totalRevenue) * 10000) / 100 : 0;
  return { totalRevenue, totalCost, grossProfit, marginPercent, lines };
}
