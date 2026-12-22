/**
 * One real clean-Shop Cash Sales Return of the immutable 0007 Cash Sale.
 * Reuse original M07 Cash refund semantics and the same original FIFO draw;
 * never reinterpret historical Sale lots or fabricate Party/Bank movements.
 * Pilot: one Standard SKU, whole units, exact original price, same-day cash.
 * SQL-time current Owner/Shop/write grant, Cash Session, original sale quantity,
 * lot restore and money conservation are REQUIRED for every mutation.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import type {
  BatchCapableShopD1Database,
  OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { pilotShopIdentityMatches } from '../auth/platform-shop-binding.ts';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { hashCanonicalOperationIntent } from './operation-intent-fingerprint.js';

type ValidatedCashReturn =
  | { readonly status: 'invalid' | 'unsupported' }
  | {
      readonly status: 'ok';
      readonly invoiceId: string;
      readonly productId: string;
      readonly qtyMicro: number;
      readonly price: number;
      readonly total: number;
      readonly reason: string;
      readonly notes: string;
      readonly date: string;
    };

type CashReturnAuthorityTuple = readonly [
  string | null | undefined,
  string | null | undefined,
  string | null | undefined,
  string,
];

interface PostedReturnRow {
  readonly sequence: number;
  readonly actor_id?: string | null;
  readonly intent_hash?: string | null;
  readonly total_paisa: number;
}

interface InvoiceForReturnRow {
  readonly sequence: number;
  readonly product_id: string;
  readonly product_name: string;
  readonly quantity_micro: number;
  readonly unit_price_paisa: number;
  readonly subtotal_paisa: number;
  readonly customer_name: string;
  readonly customer_phone: string;
  readonly customer_address: string;
  readonly created_at_ms: number;
  readonly received_paisa: number;
  readonly returned_micro: number;
  readonly returned_paisa: number;
}

interface InvoiceSearchRow {
  readonly sequence: number;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly total: number;
  readonly createdAtMs: number;
}

interface ReturnBatchStateRow {
  readonly allowed?: number;
  readonly openSequence?: number | null;
  readonly sequence?: number | null;
  readonly actor_id?: string | null;
  readonly intent_hash?: string | null;
}

const OP = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INV = /^INV-[0-9]{6,}$/;
const SKU = /^PRD-[0-9]{6,}$/;
const MONEY = /^\d+(?:\.\d{1,2})?$/;
const NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
  AND g.enabled=1 AND g.token_hash=? AND g.expires_at_ms>${NOW})`;
const CLEAN = `NOT EXISTS(SELECT 1 FROM legacy_product_snapshots)
  AND NOT EXISTS(SELECT 1 FROM products WHERE source_profile='canonical')
  AND NOT EXISTS(SELECT 1 FROM party_legacy_links)`;
const day = (): string => new Date(Date.now() + 21600000).toISOString().slice(0, 10);
const saleSeq = (id: string): number => Number(id.slice(4));
const returnId = (seq: number): string => 'SRT-' + String(seq).padStart(6, '0');
const money = (n: number): number => n / 100;
const BATCH_QTY_MICRO_SQL = `CAST(ROUND(CAST(COALESCE(json_extract(j.value,'$.quantity'),json_extract(j.value,'$.returnQty'),json_extract(j.value,'$.qty'),0) AS REAL)*1000000) AS INTEGER)`;
const BATCH_PAISA_SQL = `CAST(ROUND(CAST(COALESCE(json_extract(j.value,'$.lineTotal'),CAST(COALESCE(json_extract(j.value,'$.quantity'),json_extract(j.value,'$.returnQty'),json_extract(j.value,'$.qty'),0) AS REAL)*CAST(COALESCE(json_extract(j.value,'$.unitRefund'),json_extract(j.value,'$.unitPrice'),json_extract(j.value,'$.price'),0) AS REAL),0) AS REAL)*100) AS INTEGER)`;

async function hasActiveBatchReturns(
  DB: D1DatabaseLike | null | undefined,
  invoiceId: string,
): Promise<boolean> {
  if (typeof DB?.prepare !== 'function') return false;
  const tbl = await DB.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='owner_return_batches' LIMIT 1`,
  ).first<{ readonly ok?: number }>();
  if (tbl?.ok !== 1) return false;
  const col = await DB.prepare(
    `SELECT 1 AS ok FROM pragma_table_info('owner_return_batches') WHERE name='items_json' LIMIT 1`,
  ).first<{ readonly ok?: number }>();
  if (col?.ok !== 1) return false;
  const hit = await DB.prepare(
    `SELECT 1 AS ok FROM owner_return_batches WHERE invoice_id=? AND status='Active' LIMIT 1`,
  )
    .bind(invoiceId)
    .first<{ readonly ok?: number }>();
  return hit?.ok === 1;
}

function parsePaisa(value: unknown): number | null {
  const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  if (typeof text !== 'string' || !MONEY.test(text) || text.length > 14) return null;
  const [whole, dec = ''] = text.split('.');
  const paisa = Number(whole) * 100 + Number(dec.padEnd(2, '0') || '0');
  return Number.isSafeInteger(paisa) && paisa >= 0 && paisa <= 1_000_000_000_000 ? paisa : null;
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  return value.trim();
}

function plain(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

function validate(raw: unknown): ValidatedCashReturn {
  if (!plain(raw)) return { status: 'invalid' };
  const keys = [
    'invoiceId',
    'items',
    'refundMethod',
    'reason',
    'notes',
    'date',
    'backdatedReason',
    'operationId',
  ];
  if (Object.keys(raw).some((k) => !keys.includes(k))) return { status: 'unsupported' };
  if (typeof raw.invoiceId !== 'string' || !INV.test(raw.invoiceId)) return { status: 'invalid' };
  if (raw.refundMethod !== 'Cash' || !Array.isArray(raw.items) || raw.items.length !== 1) {
    return { status: 'unsupported' };
  }
  const item = raw.items[0];
  if (
    !plain(item) ||
    Object.keys(item).some((k) => !['productId', 'name', 'qty', 'price'].includes(k))
  ) {
    return { status: 'unsupported' };
  }
  if (
    typeof item.productId !== 'string' ||
    !SKU.test(item.productId) ||
    typeof item.qty !== 'number' ||
    !Number.isSafeInteger(item.qty) ||
    item.qty < 1 ||
    item.qty > 1000
  ) {
    return { status: 'invalid' };
  }
  const price = parsePaisa(item.price);
  if (price === null || price < 1) return { status: 'invalid' };
  const reason = clean(raw.reason, 250);
  const notes = clean(raw.notes, 250);
  if (reason === null || notes === null || clean(raw.backdatedReason || '', 250) === null) {
    return { status: 'invalid' };
  }
  if (raw.date !== day() || (raw.backdatedReason || '') !== '') return { status: 'unsupported' };
  return {
    status: 'ok',
    invoiceId: raw.invoiceId,
    productId: item.productId,
    qtyMicro: item.qty * 1_000_000,
    price,
    total: item.qty * price,
    reason,
    notes,
    date: raw.date,
  };
}

async function actorAuthority(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<CashReturnAuthorityTuple | null> {
  if (
    !scope ||
    typeof scope.shopDb?.prepare !== 'function' ||
    !(await pilotShopIdentityMatches(scope))
  ) {
    return null;
  }
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  const parameters: CashReturnAuthorityTuple = [
    scope.shopId,
    scope.databaseId,
    scope.databaseMarker,
    digest,
  ];
  const DB = scope.shopDb;
  const row = await DB.prepare(`SELECT ${AUTH} AS allowed`)
    .bind(...parameters)
    .first<{ readonly allowed?: number }>();
  return row?.allowed === 1 ? parameters : null;
}

function postedReturn(row: PostedReturnRow) {
  return {
    returnId: returnId(row.sequence),
    totalReturnAmount: money(row.total_paisa),
    customerId: '',
    newDue: null,
  };
}

async function readPostedReturn(
  DB: D1DatabaseLike,
  operationId: string,
): Promise<PostedReturnRow | null> {
  const row = await DB.prepare(`SELECT r.sequence,r.actor_id,r.intent_hash,r.total_paisa
    FROM owner_mvp_sale_return_receipts r
    JOIN owner_mvp_return_stock_movements movement ON movement.return_sequence=r.sequence
      AND movement.quantity_micro=r.quantity_micro AND movement.lot_sequence=r.lot_sequence
    JOIN owner_mvp_return_cash_book cash ON cash.return_sequence=r.sequence
      AND cash.debit_paisa=r.total_paisa AND cash.cash_sequence=r.cash_sequence
    WHERE r.operation_id=?`)
    .bind(operationId)
    .first<PostedReturnRow>();
  return row;
}

/** Source-shaped original Return screen read from one immutable settled Cash Sale. */
export async function readOwnerInvoiceForReturn(
  DB: D1DatabaseLike | null | undefined,
  invoiceId: unknown,
) {
  if (typeof invoiceId !== 'string' || !INV.test(invoiceId)) return null;
  const n = saleSeq(invoiceId);
  if (!Number.isSafeInteger(n) || n < 1 || !DB) return null;
  const activeBatches = await hasActiveBatchReturns(DB, invoiceId);
  const batchQtySql = activeBatches
    ? `COALESCE((SELECT SUM(${BATCH_QTY_MICRO_SQL}) FROM owner_return_batches rb, json_each(rb.items_json) j WHERE rb.invoice_id=? AND rb.status='Active' AND json_type(rb.items_json)='array' AND json_type(j.value)='object' AND json_extract(j.value,'$.productId')=sale.product_id),0)`
    : `0`;
  const batchPaisaSql = activeBatches
    ? `COALESCE((SELECT SUM(${BATCH_PAISA_SQL}) FROM owner_return_batches rb, json_each(rb.items_json) j WHERE rb.invoice_id=? AND rb.status='Active' AND json_type(rb.items_json)='array' AND json_type(j.value)='object' AND json_extract(j.value,'$.productId')=sale.product_id),0)`
    : `0`;
  const batchBinds = activeBatches ? [invoiceId, invoiceId] : [];
  const row = await DB.prepare(`SELECT sale.sequence,sale.product_id,sale.product_name,
    sale.quantity_micro,sale.unit_price_paisa,sale.subtotal_paisa,
    sale.customer_name,sale.customer_phone,sale.customer_address,sale.created_at_ms,
    paid.received_paisa,
    (COALESCE((SELECT SUM(ret.quantity_micro) FROM owner_mvp_sale_return_receipts ret WHERE ret.sale_sequence=sale.sequence),0)+${batchQtySql}) AS returned_micro,
    (COALESCE((SELECT SUM(ret.total_paisa) FROM owner_mvp_sale_return_receipts ret WHERE ret.sale_sequence=sale.sequence),0)+${batchPaisaSql}) AS returned_paisa
    FROM owner_mvp_sale_receipts sale
    JOIN owner_mvp_sale_fifo_draws draw ON draw.sale_sequence=sale.sequence
      AND draw.lot_sequence=sale.lot_sequence AND draw.quantity_micro=sale.quantity_micro
    JOIN owner_mvp_sale_cash_book paid ON paid.sale_sequence=sale.sequence
      AND paid.received_paisa=sale.subtotal_paisa
    WHERE sale.sequence=?`)
    .bind(...batchBinds, n)
    .first<InvoiceForReturnRow>();
  if (!row || row.returned_micro > row.quantity_micro || row.returned_paisa > row.received_paisa) {
    return null;
  }
  const amount = money(row.subtotal_paisa);
  const refunded = money(row.returned_paisa);
  const originalDay = new Date(row.created_at_ms + 21600000).toISOString().slice(0, 10);
  return {
    invoiceId,
    date: originalDay,
    customerId: '',
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    customerAddress: row.customer_address,
    grandTotal: amount,
    paidAmount: amount,
    dueAmount: 0,
    paymentDetailVersion: '',
    previouslyReturnedAmount: refunded,
    netSale: amount - refunded,
    cashRefundAvailable: money(row.received_paisa - row.returned_paisa),
    items: [
      {
        productId: row.product_id,
        name: row.product_name,
        unitPrice: money(row.unit_price_paisa),
        soldQty: row.quantity_micro / 1_000_000,
        previouslyReturnedQty: row.returned_micro / 1_000_000,
        availableQty: (row.quantity_micro - row.returned_micro) / 1_000_000,
        vendorSourcedQty: 0,
      },
    ],
  };
}

/** One bounded query for invoice ID or source walk-in phone. No Party merge. */
export async function searchOwnerInvoicesForReturn(
  DB: D1DatabaseLike | null | undefined,
  query: unknown,
) {
  if (typeof query !== 'string' || !query.trim() || query.length > 80) return [];
  if (!DB) return [];
  const q = query.trim().toLowerCase();
  const result = await DB.prepare(`SELECT sequence,customer_name AS customerName,
    customer_phone AS customerPhone,subtotal_paisa AS total,created_at_ms AS createdAtMs
    FROM owner_mvp_sale_receipts
    WHERE lower('INV-'||printf('%06d',sequence)) LIKE ? OR lower(customer_phone) LIKE ?
    ORDER BY sequence DESC LIMIT 21`)
    .bind('%' + q + '%', '%' + q + '%')
    .all<InvoiceSearchRow>();
  if (result?.success !== true || !Array.isArray(result.results) || result.results.length > 20) {
    throw new Error('Incomplete invoice search');
  }
  return result.results.map((row) => ({
    invoiceId: 'INV-' + String(row.sequence).padStart(6, '0'),
    date: new Date(row.createdAtMs + 21600000).toISOString().slice(0, 10),
    customerName: row.customerName,
    customerPhone: row.customerPhone,
    grandTotal: money(row.total),
    paymentStatus: 'Paid',
  }));
}

/** Single atomic INSERT+SQL triggers performs refund, original-lot stock and receipt. */
export async function postOwnerCashReturn(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    operationId,
    payload,
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly operationId?: unknown;
    readonly payload?: unknown;
  } = {},
) {
  if (typeof operationId !== 'string' || !OP.test(operationId)) {
    return { status: 'invalid' as const };
  }
  if (typeof ownerSubject !== 'string' || !ownerSubject.trim()) {
    return { status: 'denied' as const };
  }
  const authorized = await actorAuthority(scope, token);
  if (!authorized || !scope?.shopDb || typeof scope.shopDb.batch !== 'function') {
    return { status: 'denied' as const };
  }
  const quote = validate(payload);
  if (quote.status !== 'ok') return quote;
  const DB = scope.shopDb as BatchCapableShopD1Database;
  const actorId = 'google:' + ownerSubject;
  const intent = await hashCanonicalOperationIntent({
    tenantId: scope.shopId,
    actorId,
    operationType: 'sales.return.cash.v1',
    payload: { returnJson: JSON.stringify(payload) },
  });
  // Replay must precede new quantity/price validation: the first completed
  // refund already restored its lot and reduced remaining returnable units.
  const prior = await DB.prepare(`SELECT sequence,actor_id,intent_hash
    FROM owner_mvp_sale_return_receipts WHERE operation_id=?`)
    .bind(operationId)
    .first<{
      readonly sequence: number;
      readonly actor_id: string;
      readonly intent_hash: string;
    }>();
  if (prior) {
    if (prior.actor_id !== actorId || prior.intent_hash !== intent) {
      return { status: 'conflict' as const };
    }
    const row = await readPostedReturn(DB, operationId);
    return row
      ? { status: 'replayed' as const, ...postedReturn(row) }
      : { status: 'unavailable' as const };
  }
  const n = saleSeq(quote.invoiceId);
  if (!Number.isSafeInteger(n) || n < 1) return { status: 'invalid' as const };
  const activeBatches = await hasActiveBatchReturns(DB, quote.invoiceId);
  const batchQtyExpr = activeBatches
    ? `+COALESCE((SELECT SUM(${BATCH_QTY_MICRO_SQL}) FROM owner_return_batches rb, json_each(rb.items_json) j WHERE rb.invoice_id=? AND rb.status='Active' AND json_type(rb.items_json)='array' AND json_type(j.value)='object' AND json_extract(j.value,'$.productId')=sale.product_id),0)`
    : ``;
  const batchQtyBinds = activeBatches ? [quote.invoiceId] : [];
  const source = await DB.prepare(`SELECT sale.sequence,sale.product_id,sale.lot_sequence,
    sale.quantity_micro,sale.unit_price_paisa,
    (COALESCE((SELECT SUM(r.quantity_micro)
      FROM owner_mvp_sale_return_receipts r
      WHERE r.sale_sequence=sale.sequence),0)${batchQtyExpr}) AS returned_qty
    FROM owner_mvp_sale_receipts sale WHERE sale.sequence=?`)
    .bind(...batchQtyBinds, n)
    .first<{
      readonly sequence: number;
      readonly product_id: string;
      readonly lot_sequence: number;
      readonly quantity_micro: number;
      readonly unit_price_paisa: number;
      readonly returned_qty: number;
    }>();
  if (!source) return { status: 'denied' as const };
  if (source.product_id !== quote.productId) return { status: 'declined' as const };
  if (source.unit_price_paisa !== quote.price) return { status: 'unsupported' as const };
  if (quote.qtyMicro > source.quantity_micro - source.returned_qty) {
    return { status: 'declined' as const };
  }
  const cash = await DB.prepare(`SELECT sequence FROM owner_mvp_cash_sessions
    WHERE status='Open'`).first<{ readonly sequence?: number }>();
  if (!cash) return { status: 'session-required' as const };
  const inserted = DB.prepare(`INSERT INTO owner_mvp_sale_return_receipts
    (operation_id,actor_id,intent_hash,sale_sequence,cash_sequence,lot_sequence,
     product_id,quantity_micro,unit_refund_paisa,total_paisa,return_date,
     reason_text,notes_text,created_at_ms)
    SELECT ?,?,?,sale.sequence,s.sequence,sale.lot_sequence,sale.product_id,
      ?,?,?,?,?,?,${NOW}
    FROM owner_mvp_sale_receipts sale
    JOIN owner_mvp_sale_fifo_draws draw ON draw.sale_sequence=sale.sequence
      AND draw.lot_sequence=sale.lot_sequence
    JOIN owner_mvp_cash_sessions s ON s.status='Open'
    WHERE sale.sequence=? AND sale.product_id=? AND sale.unit_price_paisa=?
      AND ${AUTH} AND (${CLEAN})
      AND NOT EXISTS(SELECT 1 FROM owner_mvp_sale_return_receipts WHERE operation_id=?)
    RETURNING sequence`).bind(
    operationId,
    actorId,
    intent,
    quote.qtyMicro,
    quote.price,
    quote.total,
    quote.date,
    quote.reason,
    quote.notes,
    n,
    quote.productId,
    quote.price,
    ...authorized,
    operationId,
  );
  let batch: readonly D1QueryResultLike<ReturnBatchStateRow>[];
  try {
    batch = await DB.batch<D1QueryResultLike<ReturnBatchStateRow>>([
      inserted,
      DB.prepare(`SELECT ${AUTH} AS allowed,
        (SELECT sequence FROM owner_mvp_cash_sessions WHERE status='Open') AS openSequence,
        r.sequence,r.actor_id,r.intent_hash
        FROM (SELECT 1) x
        LEFT JOIN owner_mvp_sale_return_receipts r ON r.operation_id=?`).bind(
        ...authorized,
        operationId,
      ),
    ]);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error ?? '');
    if (/MVP_RETURN_|FOREIGN KEY|CHECK constraint|UNIQUE constraint/i.test(msg)) {
      return { status: 'declined' as const };
    }
    throw error;
  }
  if (batch.some((x) => x?.success !== true)) {
    throw new Error('Unverified Owner Cash Return transaction');
  }
  const state = batch[1].results?.[0];
  if (state?.allowed !== 1) return { status: 'denied' as const };
  if (
    state.actor_id !== null &&
    state.actor_id !== undefined &&
    (state.actor_id !== actorId || state.intent_hash !== intent)
  ) {
    return { status: 'conflict' as const };
  }
  if (!state.openSequence) return { status: 'session-required' as const };
  if (
    typeof state.sequence !== 'number' ||
    !Number.isSafeInteger(state.sequence) ||
    state.sequence < 1
  ) {
    return { status: 'declined' as const };
  }
  const posted = await readPostedReturn(DB, operationId);
  return posted
    ? {
        status: batch[0].results?.length === 1 ? ('created' as const) : ('replayed' as const),
        ...postedReturn(posted),
      }
    : { status: 'unavailable' as const };
}
