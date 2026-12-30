/**
 * M06 Owner Quotations & Estimates D1 Adapter (with 1-click Convert to V2 Sale)
 * (M13-DB2 TypeScript).
 *
 * Enforces SQL-time `shop_identity` + (`shop_owner_write_grant` or active Staff
 * session) authority, exact integer paisa / micro-unit arithmetic, and immutable
 * audit logging. Quotations never reserve stock or post ledger entries until
 * explicitly converted into a V2 Sale via `convertOwnerQuotationToSaleV2`.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import { postOwnerFullSaleV2 } from './m03-owner-full-transactions-v2.ts';
import {
  formatTileSpecRow,
  computeOwnerTileLine,
  type OwnerTileLineSnapshot,
} from '../modules/m05-owner-tile-calculator.ts';
import type {
  BatchCapableShopD1Database,
  OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';

export interface OwnerQuotationLineRecord {
  readonly id: string;
  readonly lineNumber: number;
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly price: number;
  readonly lineTotal: number;
  readonly tileSnapshot?: unknown;
}

export interface OwnerQuotationRecord {
  readonly id: string;
  readonly quoteId: string;
  readonly number: string;
  readonly date: string;
  readonly validUntil: string;
  readonly partyId?: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly subtotal: number;
  readonly discount: number;
  readonly total: number;
  readonly note: string;
  readonly status: string;
  readonly convertedInvoiceId?: string;
  readonly actorId: string;
  readonly updatedAt: string;
  readonly lines: OwnerQuotationLineRecord[];
}

export interface SaveOwnerQuotationOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface TransitionOwnerQuotationOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly quoteId?: unknown;
  readonly status?: unknown;
  readonly nowMs?: number;
}

export interface ConvertOwnerQuotationOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly quoteId?: unknown;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface OwnerQuotationWriteOutcome {
  readonly status: string;
  readonly message?: string;
  readonly quoteId?: string;
  readonly quoteNumber?: string;
  readonly number?: string;
  readonly quoteStatus?: string;
  readonly subtotal?: number;
  readonly discount?: number;
  readonly total?: number;
  readonly lineCount?: number;
  readonly invoiceId?: string;
  readonly paid?: number;
  readonly due?: number;
}

interface QuotationAuthContext {
  readonly db: BatchCapableShopD1Database;
  readonly sql: string;
  readonly bindings: readonly [
    string | null | undefined,
    string | null | undefined,
    string | null | undefined,
    string,
  ];
}

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

interface QuotationListDbRow {
  readonly sequence: number;
  readonly quote_id: string;
  readonly quote_number: string;
  readonly quote_date: string;
  readonly valid_until: string;
  readonly party_id?: string | null;
  readonly customer_name: string;
  readonly customer_phone?: string | null;
  readonly subtotal_paisa: number;
  readonly discount_paisa: number;
  readonly total_paisa: number;
  readonly notes_text: string;
  readonly status: string;
  readonly converted_invoice_id?: string | null;
  readonly actor_id: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface QuotationLineDbRow {
  readonly quote_sequence?: number;
  readonly line_number?: number;
  readonly product_id: string;
  readonly product_name: string;
  readonly unit_name: string;
  readonly quantity_micro: number;
  readonly unit_price_paisa: number;
  readonly line_total_paisa: number;
  readonly tile_snapshot_json?: string | null;
}

interface ParsedQuotationLine {
  readonly lineNumber: number;
  readonly productId: string;
  readonly productName: string;
  unitName: string;
  qtyMicro: number;
  pricePaisa: number;
  lineTotalPaisa: number;
  readonly tileRequest: Record<string, unknown> | null;
  readonly fallbackRate: number | null;
  tileSnapshot: OwnerTileLineSnapshot | null;
}

interface ExistingQuotationEditRow {
  readonly sequence: number;
  readonly quote_id: string;
  readonly quote_number: string;
  readonly status: string;
  readonly updated_at_ms?: number | null;
}

interface ExistingQuotationTransitionRow extends ExistingQuotationEditRow {
  readonly valid_until: string;
}

interface ExistingQuotationConvertRow {
  readonly sequence: number;
  readonly quote_id: string;
  readonly quote_number: string;
  readonly valid_until?: string | null;
  readonly party_id?: string | null;
  readonly customer_name: string;
  readonly customer_phone?: string | null;
  readonly discount_paisa: number;
  readonly total_paisa: number;
  readonly notes_text?: string | null;
  readonly status: string;
  readonly converted_invoice_id?: string | null;
}

interface SaleV2OutcomeLike {
  readonly status: string;
  readonly message?: string;
  readonly invoiceId?: string;
  readonly total?: number;
  readonly paid?: number;
  readonly due?: number;
}

const NOW_SQL = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const OWNER_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms > ${NOW_SQL})`;
const STAFF_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN owner_staff_sessions s ON s.shop_id=i.shop_id
  JOIN owner_staff_users u ON u.user_id=s.user_id
  LEFT JOIN owner_staff_roles r ON r.role_name=u.role_name
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND s.token_hash=? AND s.revoked_at_ms IS NULL
    AND s.expires_at_ms > ${NOW_SQL}
    AND u.status='Active' AND u.auth_version=s.user_auth_version
    AND u.role_name=s.role_name
    AND (u.role_name='Administrator' OR r.status='Active'))`;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_PAISA = 1_000_000_000_000;
const MAX_MICRO = 1_000_000_000_000;

const ALLOWED_TRANSITIONS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  Draft: new Set(['Sent', 'Declined', 'Deleted']),
  Sent: new Set(['Accepted', 'Declined', 'Draft']),
  Accepted: new Set(['Draft', 'Converted']),
  Declined: new Set(['Draft']),
  Converted: new Set([]),
  Deleted: new Set([]),
});

function clean(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const t = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t.length <= maxLen ? t : t.slice(0, maxLen);
}

function toPaisa(
  value: unknown,
  { allowZero = false }: { readonly allowZero?: boolean } = {},
): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number(value);
  if (!Number.isFinite(n)) return null;
  const p = Math.round(n * 100);
  if (!Number.isSafeInteger(p) || p > MAX_PAISA) return null;
  if (allowZero ? p < 0 : p <= 0) return null;
  return p;
}

function toMicro(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const m = Math.round(n * 1_000_000);
  if (!Number.isSafeInteger(m) || m <= 0 || m > MAX_MICRO) return null;
  return m;
}

const paisaToTk = (p: unknown): number => Math.round(Number(p || 0)) / 100;
const microToQty = (m: unknown): number => Math.round(Number(m || 0)) / 1_000_000;

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .bind(name)
    .first<TableExistsRow>()
    .catch(() => null);
  return row?.ok === 1;
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
  isStaff = false,
): Promise<QuotationAuthContext | null> {
  if (!scope?.shopDb || typeof scope.shopDb.batch !== 'function') return null;
  const tokenHash = await hashOpaqueSessionToken(token);
  if (!tokenHash) return null;
  return {
    db: scope.shopDb as BatchCapableShopD1Database,
    sql: isStaff ? STAFF_AUTH : OWNER_AUTH,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, tokenHash],
  };
}

export async function readOwnerQuotations(
  db: D1DatabaseLike | null | undefined,
  { limit = 200 }: { readonly limit?: number } = {},
): Promise<OwnerQuotationRecord[]> {
  if (!db || typeof db.prepare !== 'function') return [];
  if (!(await hasTable(db, 'owner_quotations'))) return [];
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const quotesRes = await db
    .prepare(`
    SELECT sequence, quote_id, quote_number, quote_date, valid_until, party_id,
           customer_name, customer_phone, subtotal_paisa, discount_paisa, total_paisa,
           notes_text, status, converted_invoice_id, actor_id, created_at_ms, updated_at_ms
    FROM owner_quotations
    WHERE status <> 'Deleted'
    ORDER BY quote_date DESC, sequence DESC
    LIMIT ?
  `)
    .bind(cap)
    .all<QuotationListDbRow>();
  const rows = quotesRes?.results || [];
  if (rows.length === 0) return [];

  const hasQuoteLineTiles = await hasTable(db, 'owner_quotation_line_tiles');
  const linesRes = hasQuoteLineTiles
    ? await db
        .prepare(`
        SELECT l.quote_sequence, l.line_number, l.product_id, l.product_name, l.unit_name,
               l.quantity_micro, l.unit_price_paisa, l.line_total_paisa, t.tile_snapshot_json
        FROM owner_quotation_lines l
        LEFT JOIN owner_quotation_line_tiles t
          ON t.quote_sequence = l.quote_sequence AND t.line_number = l.line_number
        ORDER BY l.quote_sequence ASC, l.line_number ASC
      `)
        .all<QuotationLineDbRow>()
    : await db
        .prepare(`
        SELECT quote_sequence, line_number, product_id, product_name, unit_name,
               quantity_micro, unit_price_paisa, line_total_paisa
        FROM owner_quotation_lines
        ORDER BY quote_sequence ASC, line_number ASC
      `)
        .all<QuotationLineDbRow>();
  const linesBySeq = new Map<number, OwnerQuotationLineRecord[]>();
  for (const l of linesRes?.results || []) {
    let tileSnapshot: unknown = null;
    if (typeof l.tile_snapshot_json === 'string' && l.tile_snapshot_json) {
      try {
        tileSnapshot = JSON.parse(l.tile_snapshot_json);
      } catch {
        tileSnapshot = null;
      }
    }
    const seq = Number(l.quote_sequence ?? 0);
    const lineNum = Number(l.line_number ?? 0);
    const arr = linesBySeq.get(seq) || [];
    arr.push({
      id: `ql-${seq}-${lineNum}`,
      lineNumber: lineNum,
      productId: l.product_id,
      name: l.product_name,
      unit: l.unit_name,
      quantity: microToQty(l.quantity_micro),
      price: paisaToTk(l.unit_price_paisa),
      lineTotal: paisaToTk(l.line_total_paisa),
      ...(tileSnapshot ? { tileSnapshot } : {}),
    });
    linesBySeq.set(seq, arr);
  }

  return rows.map((r) => ({
    id: r.quote_id,
    quoteId: r.quote_id,
    number: r.quote_number,
    date: r.quote_date,
    validUntil: r.valid_until,
    partyId: r.party_id || undefined,
    customerName: r.customer_name,
    customerPhone: r.customer_phone || '',
    subtotal: paisaToTk(r.subtotal_paisa),
    discount: paisaToTk(r.discount_paisa),
    total: paisaToTk(r.total_paisa),
    note: r.notes_text,
    status: r.status,
    convertedInvoiceId: r.converted_invoice_id || undefined,
    actorId: r.actor_id,
    updatedAt: new Date(r.updated_at_ms).toISOString().slice(0, 10),
    lines: linesBySeq.get(r.sequence) || [],
  }));
}

export async function saveOwnerQuotation(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload, nowMs = Date.now() }: SaveOwnerQuotationOptions = {},
): Promise<OwnerQuotationWriteOutcome> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid quotation JSON payload is required.' };
  }
  const rec = payload as Record<string, unknown>;
  const rawLines = Array.isArray(rec.lines)
    ? rec.lines
    : Array.isArray(rec.items)
      ? rec.items
      : [];
  if (rawLines.length < 1 || rawLines.length > 100) {
    return { status: 'invalid', message: 'Quotation must include 1–100 line items.' };
  }

  const today = dhakaTodayIso(nowMs);
  const quoteDate = typeof rec.date === 'string' && DATE_RE.test(rec.date) ? rec.date : today;
  const validUntil =
    typeof rec.validUntil === 'string' && DATE_RE.test(rec.validUntil)
      ? rec.validUntil
      : quoteDate;
  if (validUntil < quoteDate) {
    return { status: 'invalid', message: 'Valid-until date must be on or after the issue date.' };
  }

  const customerName = clean(rec.customerName ?? '', 180);
  const customerPhone = clean(rec.customerPhone ?? '', 32);
  const partyId = clean(rec.partyId ?? '', 64);
  const notes = clean(rec.note ?? rec.notes ?? '', 600);
  if (!customerName || customerPhone === null || partyId === null || notes === null) {
    return { status: 'invalid', message: 'Customer name and valid text fields are required.' };
  }

  const parsedLines: ParsedQuotationLine[] = [];
  let hasAnyTileRequest = false;
  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i];
    if (!rawLine || typeof rawLine !== 'object') {
      return { status: 'invalid', message: 'Invalid quotation line.' };
    }
    const line = rawLine as Record<string, unknown>;
    const productId = clean(line.productId ?? '', 64);
    const productName = clean(line.name ?? line.productName ?? '', 180);
    const unitName = clean(line.unit ?? 'pcs', 40) || 'pcs';
    const tileRequest =
      line.tileRequest && typeof line.tileRequest === 'object' && !Array.isArray(line.tileRequest)
        ? (line.tileRequest as Record<string, unknown>)
        : null;
    if (!productName || productId === null) {
      return { status: 'invalid', message: `Invalid line item #${i + 1}.` };
    }
    if (tileRequest) {
      if (!productId) {
        return { status: 'invalid', message: `Tile quotation line #${i + 1} requires productId.` };
      }
      hasAnyTileRequest = true;
      const fallbackRate =
        line.price !== undefined || line.rate !== undefined
          ? toPaisa(line.price ?? line.rate, { allowZero: true })
          : null;
      if (fallbackRate === null && (line.price !== undefined || line.rate !== undefined)) {
        return { status: 'invalid', message: `Invalid rate on tile line #${i + 1}.` };
      }
      parsedLines.push({
        lineNumber: i + 1,
        productId,
        productName,
        unitName: 'Pcs',
        qtyMicro: 0,
        pricePaisa: 0,
        lineTotalPaisa: 0,
        tileRequest,
        fallbackRate,
        tileSnapshot: null,
      });
    } else {
      const qtyMicro = toMicro(line.quantity ?? line.qty);
      const pricePaisa = toPaisa(line.price ?? line.rate ?? 0, { allowZero: true });
      if (qtyMicro === null || pricePaisa === null) {
        return { status: 'invalid', message: `Invalid line item #${i + 1}.` };
      }
      const lineTotalPaisa = Math.round((qtyMicro / 1_000_000) * pricePaisa);
      if (!Number.isSafeInteger(lineTotalPaisa) || lineTotalPaisa < 0 || lineTotalPaisa > MAX_PAISA) {
        return { status: 'invalid', message: `Line total out of range on item #${i + 1}.` };
      }
      parsedLines.push({
        lineNumber: i + 1,
        productId,
        productName,
        unitName,
        qtyMicro,
        pricePaisa,
        lineTotalPaisa,
        tileRequest: null,
        fallbackRate: null,
        tileSnapshot: null,
      });
    }
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  if (hasAnyTileRequest) {
    const hasTileSpecs = await hasTable(auth.db, 'owner_product_tile_specs');
    if (!hasTileSpecs) {
      return {
        status: 'invalid',
        message: 'Tile measurement specs table is not enabled on this shop.',
      };
    }
    for (const l of parsedLines) {
      if (!l.tileRequest) continue;
      const specRow = await auth.db
        .prepare(
          `SELECT product_id, enabled, length_text, width_text, dimension_unit,
                pieces_per_box, box_unit_name, coverage_policy, manufacturer_sqft_per_box_text,
                default_fulfillment, selling_pricing_unit, purchase_pricing_unit,
                selling_sqft_price_paisa, purchase_sqft_price_paisa
         FROM owner_product_tile_specs WHERE product_id = ? AND enabled = 1 LIMIT 1`,
        )
        .bind(l.productId)
        .first<Record<string, unknown>>();
      const spec = formatTileSpecRow(specRow);
      if (!spec) {
        return { status: 'invalid', message: `Tile specification not found for ${l.productName}.` };
      }
      try {
        const calc = computeOwnerTileLine(l.productId, spec, l.tileRequest, l.fallbackRate);
        l.qtyMicro = calc.qtyMicro;
        l.unitName = 'Pcs';
        l.pricePaisa = calc.effectiveUnitPricePerPiecePaisa;
        l.lineTotalPaisa = calc.lineTotalPaisa;
        l.tileSnapshot = calc.snapshot;
      } catch (err: unknown) {
        return {
          status: 'invalid',
          message:
            err instanceof Error
              ? err.message
              : `Invalid tile calculation on line #${l.lineNumber}.`,
        };
      }
    }
  }

  const subtotalPaisa = parsedLines.reduce((sum, l) => sum + l.lineTotalPaisa, 0);
  const discountPaisa = toPaisa(rec.discount ?? 0, { allowZero: true });
  if (discountPaisa === null || discountPaisa > subtotalPaisa) {
    return { status: 'invalid', message: 'Discount must be between 0 and subtotal.' };
  }
  const totalPaisa = subtotalPaisa - discountPaisa;

  const actorId = formatActorId(ownerSubject, isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const hasQuoteLineTiles = await hasTable(auth.db, 'owner_quotation_line_tiles');

  const requestedId = clean(rec.quoteId ?? rec.id ?? '', 64);
  if (requestedId && ID_RE.test(requestedId)) {
    const existing = await auth.db
      .prepare(
        'SELECT sequence, quote_id, quote_number, status, updated_at_ms FROM owner_quotations WHERE quote_id = ? LIMIT 1',
      )
      .bind(requestedId)
      .first<ExistingQuotationEditRow>();
    if (existing) {
      if (
        existing.status === 'Declined' ||
        existing.status === 'Converted' ||
        existing.status === 'Deleted'
      ) {
        return {
          status: 'conflict',
          message: `Cannot edit a ${existing.status.toLowerCase()} quotation.`,
        };
      }
      const prevUpdatedAtMs = Number(existing.updated_at_ms || 0);
      const effectiveNowMs = Math.max(nowMs, prevUpdatedAtMs + 1);
      const casToken =
        Math.max(4_000_000_000_000_000, effectiveNowMs + 1_000_000_000) +
        (crypto.getRandomValues(new Uint32Array(1))[0] || 1);
      const updGuard =
        "EXISTS(SELECT 1 FROM owner_quotations WHERE sequence = ? AND status = 'Draft' AND updated_at_ms = ?)";
      const updGuardBinds = [existing.sequence, casToken];
      const stmts: D1PreparedStatementLike[] = [
        auth.db
          .prepare(`
          UPDATE owner_quotations
          SET quote_date=?, valid_until=?, party_id=?, customer_name=?, customer_phone=?,
              subtotal_paisa=?, discount_paisa=?, total_paisa=?, notes_text=?,
              status='Draft', updated_at_ms=?
          WHERE sequence=? AND updated_at_ms=? AND status NOT IN ('Declined', 'Converted', 'Deleted') AND ${auth.sql}
          RETURNING quote_id
        `)
          .bind(
            quoteDate,
            validUntil,
            partyId,
            customerName,
            customerPhone,
            subtotalPaisa,
            discountPaisa,
            totalPaisa,
            notes,
            casToken,
            existing.sequence,
            prevUpdatedAtMs,
            ...auth.bindings,
          ),
        auth.db
          .prepare(`
          DELETE FROM owner_quotation_lines
          WHERE quote_sequence=? AND ${auth.sql} AND ${updGuard}
        `)
          .bind(existing.sequence, ...auth.bindings, ...updGuardBinds),
      ];
      if (hasQuoteLineTiles) {
        stmts.push(
          auth.db
            .prepare(`
            DELETE FROM owner_quotation_line_tiles
            WHERE quote_sequence=? AND ${auth.sql} AND ${updGuard}
          `)
            .bind(existing.sequence, ...auth.bindings, ...updGuardBinds),
        );
      }
      for (const l of parsedLines) {
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_quotation_lines(
              quote_sequence, line_number, product_id, product_name, unit_name,
              quantity_micro, unit_price_paisa, line_total_paisa
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${auth.sql} AND ${updGuard}
          `)
            .bind(
              existing.sequence,
              l.lineNumber,
              l.productId,
              l.productName,
              l.unitName,
              l.qtyMicro,
              l.pricePaisa,
              l.lineTotalPaisa,
              ...auth.bindings,
              ...updGuardBinds,
            ),
        );
        if (l.tileSnapshot && hasQuoteLineTiles) {
          stmts.push(
            auth.db
              .prepare(`
              INSERT INTO owner_quotation_line_tiles(quote_sequence, line_number, tile_snapshot_json)
              SELECT ?, ?, ? WHERE ${auth.sql} AND ${updGuard}
            `)
              .bind(
                existing.sequence,
                l.lineNumber,
                JSON.stringify(l.tileSnapshot),
                ...auth.bindings,
                ...updGuardBinds,
              ),
          );
        }
      }
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_quotations
          SET updated_at_ms = ?
          WHERE sequence = ? AND status = 'Draft' AND updated_at_ms = ? AND ${auth.sql}
        `)
          .bind(effectiveNowMs, existing.sequence, casToken, ...auth.bindings),
      );
      stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
      const res = await auth.db.batch<D1QueryResultLike>(stmts);
      if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
        return { status: 'denied' };
      }
      if (res[0]?.results?.length !== 1) {
        return {
          status: 'conflict',
          message: 'Quotation status changed concurrently; cannot edit.',
        };
      }
      return {
        status: 'updated',
        quoteId: existing.quote_id,
        number: existing.quote_number,
        total: paisaToTk(totalPaisa),
      };
    }
  }

  const quoteId = requestedId && ID_RE.test(requestedId) ? requestedId : nextOwnerRecordId('QT-', nowMs);
  const requestedNum = clean(rec.number ?? '', 48);
  const quoteNumber = requestedNum && ID_RE.test(requestedNum) ? requestedNum : quoteId;

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_quotations(
        quote_id, quote_number, quote_date, valid_until, party_id, customer_name,
        customer_phone, subtotal_paisa, discount_paisa, total_paisa, notes_text,
        status, converted_invoice_id, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', '', ?, ?, ?
      WHERE ${auth.sql}
      RETURNING sequence, quote_id
    `)
      .bind(
        quoteId,
        quoteNumber,
        quoteDate,
        validUntil,
        partyId,
        customerName,
        customerPhone,
        subtotalPaisa,
        discountPaisa,
        totalPaisa,
        notes,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
      ),
  ];

  for (const l of parsedLines) {
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_quotation_lines(
          quote_sequence, line_number, product_id, product_name, unit_name,
          quantity_micro, unit_price_paisa, line_total_paisa
        )
        SELECT q.sequence, ?, ?, ?, ?, ?, ?, ?
        FROM owner_quotations q
        WHERE q.quote_id = ? AND ${auth.sql}
      `)
        .bind(
          l.lineNumber,
          l.productId,
          l.productName,
          l.unitName,
          l.qtyMicro,
          l.pricePaisa,
          l.lineTotalPaisa,
          quoteId,
          ...auth.bindings,
        ),
    );
    if (l.tileSnapshot && hasQuoteLineTiles) {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_quotation_line_tiles(quote_sequence, line_number, tile_snapshot_json)
          SELECT q.sequence, ?, ?
          FROM owner_quotations q
          WHERE q.quote_id = ? AND ${auth.sql}
        `)
          .bind(l.lineNumber, JSON.stringify(l.tileSnapshot), quoteId, ...auth.bindings),
      );
    }
  }

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-QT-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'quotations', 'CREATE_QUOTATION', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_quotations WHERE quote_id = ?)
      `)
        .bind(
          audId,
          quoteNumber,
          actorId,
          `Quotation ${quoteNumber} for ${customerName} (${paisaToTk(totalPaisa)} Tk)`,
          JSON.stringify({ quoteId, total: paisaToTk(totalPaisa), lineCount: parsedLines.length }),
          nowMs,
          ...auth.bindings,
          quoteId,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const res = await auth.db.batch<D1QueryResultLike>(stmts);
  if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  return {
    status: 'created',
    quoteId,
    number: quoteNumber,
    subtotal: paisaToTk(subtotalPaisa),
    discount: paisaToTk(discountPaisa),
    total: paisaToTk(totalPaisa),
    lineCount: parsedLines.length,
  };
}

export async function transitionOwnerQuotationStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    quoteId,
    status,
    nowMs = Date.now(),
  }: TransitionOwnerQuotationOptions = {},
): Promise<OwnerQuotationWriteOutcome> {
  const cleanId = clean(quoteId ?? '', 64);
  const nextStatus = clean(status ?? '', 32);
  if (!cleanId || !ID_RE.test(cleanId) || !nextStatus) {
    return { status: 'invalid', message: 'Valid quoteId and target status are required.' };
  }
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db
    .prepare(
      'SELECT sequence, quote_id, quote_number, valid_until, status, updated_at_ms FROM owner_quotations WHERE quote_id = ? LIMIT 1',
    )
    .bind(cleanId)
    .first<ExistingQuotationTransitionRow>();
  if (!existing) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    return gate?.allowed === 1
      ? { status: 'not-found', message: 'Quotation not found.' }
      : { status: 'denied' };
  }

  const allowed = ALLOWED_TRANSITIONS[existing.status];
  if (!allowed || !allowed.has(nextStatus)) {
    return {
      status: 'conflict',
      message: `Cannot transition quotation from ${existing.status} to ${nextStatus}.`,
    };
  }
  if (nextStatus === 'Accepted' && existing.valid_until < dhakaTodayIso(nowMs)) {
    return {
      status: 'conflict',
      message: 'Expired quotation cannot be accepted; revise expiry date first.',
    };
  }

  const actorId = formatActorId(ownerSubject, isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const prevUpdatedAtMs = Number(existing.updated_at_ms || 0);
  const effectiveNowMs = Math.max(nowMs, prevUpdatedAtMs + 1);
  const casToken =
    Math.max(4_000_000_000_000_000, effectiveNowMs + 1_000_000_000) +
    (crypto.getRandomValues(new Uint32Array(1))[0] || 1);
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      UPDATE owner_quotations SET status = ?, updated_at_ms = ?
      WHERE sequence = ? AND status = ? AND updated_at_ms = ? AND ${auth.sql}
      RETURNING quote_id
    `)
      .bind(nextStatus, casToken, existing.sequence, existing.status, prevUpdatedAtMs, ...auth.bindings),
  ];
  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-QS-', effectiveNowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'quotations', 'UPDATE_STATUS', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_quotations WHERE sequence = ? AND status = ? AND updated_at_ms = ?)
      `)
        .bind(
          audId,
          existing.quote_number,
          actorId,
          `Quotation ${existing.quote_number} marked ${nextStatus}`,
          JSON.stringify({ quoteId: existing.quote_id, from: existing.status, to: nextStatus }),
          effectiveNowMs,
          ...auth.bindings,
          existing.sequence,
          nextStatus,
          casToken,
        ),
    );
  }
  stmts.push(
    auth.db
      .prepare(`
      UPDATE owner_quotations SET updated_at_ms = ?
      WHERE sequence = ? AND status = ? AND updated_at_ms = ? AND ${auth.sql}
    `)
      .bind(effectiveNowMs, existing.sequence, nextStatus, casToken, ...auth.bindings),
  );
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const res = await auth.db.batch<D1QueryResultLike>(stmts);
  if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (res[0]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Quotation status changed concurrently.' };
  }
  return { status: 'updated', quoteId: existing.quote_id, quoteStatus: nextStatus };
}

/**
 * 1-click Convert Quotation -> POS V2 Sale.
 * Posts the V2 Sale (FIFO COGS, stock deduction, payment/due) and atomically
 * marks the quotation `Converted` with `converted_invoice_id`.
 */
export async function convertOwnerQuotationToSaleV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    quoteId,
    payload = {},
    nowMs = Date.now(),
  }: ConvertOwnerQuotationOptions = {},
): Promise<OwnerQuotationWriteOutcome> {
  const cleanId = clean(quoteId ?? '', 64);
  if (!cleanId || !ID_RE.test(cleanId)) {
    return { status: 'invalid', message: 'Valid quoteId is required.' };
  }
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const [preAuthConv] = await auth.db.batch<D1QueryResultLike>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if ((preAuthConv?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }

  const quote = await auth.db
    .prepare(`
    SELECT sequence, quote_id, quote_number, valid_until, party_id, customer_name, customer_phone,
           discount_paisa, total_paisa, notes_text, status, converted_invoice_id
    FROM owner_quotations
    WHERE quote_id = ? LIMIT 1
  `)
    .bind(cleanId)
    .first<ExistingQuotationConvertRow>();
  if (!quote) return { status: 'not-found', message: 'Quotation not found.' };
  if (quote.status === 'Converted') {
    return {
      status: 'replayed',
      quoteId: quote.quote_id,
      invoiceId: quote.converted_invoice_id || undefined,
      total: paisaToTk(quote.total_paisa),
    };
  }
  if (quote.status === 'Declined' || quote.status === 'Deleted') {
    return {
      status: 'conflict',
      message: `Cannot convert a ${quote.status.toLowerCase()} quotation.`,
    };
  }

  const payloadRec =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const convertDate =
    typeof payloadRec.date === 'string' && DATE_RE.test(payloadRec.date)
      ? payloadRec.date
      : dhakaTodayIso(nowMs);

  // Rule S19: Block converting an Expired quotation unless re-opened with a new valid_until date
  if (quote.valid_until && DATE_RE.test(quote.valid_until) && quote.valid_until < convertDate) {
    return {
      status: 'conflict',
      message: `Quotation ${quote.quote_number} expired on ${quote.valid_until}. Re-open and extend validUntil before converting.`,
    };
  }

  const hasQuoteLineTiles = await hasTable(auth.db, 'owner_quotation_line_tiles');
  const linesRes = hasQuoteLineTiles
    ? await auth.db
        .prepare(`
        SELECT l.product_id, l.product_name, l.unit_name, l.quantity_micro, l.unit_price_paisa, l.line_total_paisa, t.tile_snapshot_json
        FROM owner_quotation_lines l
        LEFT JOIN owner_quotation_line_tiles t
          ON t.quote_sequence = l.quote_sequence AND t.line_number = l.line_number
        WHERE l.quote_sequence = ?
        ORDER BY l.line_number ASC
      `)
        .bind(quote.sequence)
        .all<QuotationLineDbRow>()
    : await auth.db
        .prepare(`
        SELECT product_id, product_name, unit_name, quantity_micro, unit_price_paisa, line_total_paisa
        FROM owner_quotation_lines
        WHERE quote_sequence = ?
        ORDER BY line_number ASC
      `)
        .bind(quote.sequence)
        .all<QuotationLineDbRow>();
  const lines = linesRes?.results || [];
  if (lines.length === 0) {
    return { status: 'invalid', message: 'Quotation has no line items to convert.' };
  }

  // Rule S19: Default to quoted prices; optionally refresh to current catalog selling prices
  const refreshCurrentPrices = payloadRec.refreshCurrentPrices === true;
  const refreshedItems: Record<string, unknown>[] = [];
  let effectiveSubtotalPaisa = 0;
  const hasProducts = refreshCurrentPrices && (await hasTable(auth.db, 'products'));

  for (const l of lines) {
    let tileSnapshot: unknown = null;
    if (typeof l.tile_snapshot_json === 'string' && l.tile_snapshot_json) {
      try {
        tileSnapshot = JSON.parse(l.tile_snapshot_json);
      } catch {
        tileSnapshot = null;
      }
    }
    let unitPricePaisa = Number(l.unit_price_paisa || 0);
    let lineTotalPaisa = Number(l.line_total_paisa || 0);
    if (refreshCurrentPrices && hasProducts && l.product_id) {
      const pRow = await auth.db
        .prepare('SELECT selling_price_text FROM products WHERE product_id = ? AND is_deleted = 0 LIMIT 1')
        .bind(l.product_id)
        .first<{ readonly selling_price_text?: string }>();
      const catalogPaisa =
        pRow?.selling_price_text !== undefined ? toPaisa(pRow.selling_price_text, { allowZero: true }) : null;
      if (catalogPaisa !== null) {
        unitPricePaisa = catalogPaisa;
        lineTotalPaisa = Math.round((Number(l.quantity_micro || 0) / 1_000_000) * catalogPaisa);
      }
    }
    effectiveSubtotalPaisa += lineTotalPaisa;
    refreshedItems.push({
      productId: l.product_id,
      name: l.product_name,
      qty: microToQty(l.quantity_micro),
      unit: l.unit_name,
      rate: paisaToTk(unitPricePaisa),
      lineTotal: paisaToTk(lineTotalPaisa),
      ...(tileSnapshot ? { tileSnapshot } : {}),
    });
  }
  const effectiveDiscountPaisa = Math.min(Number(quote.discount_paisa || 0), effectiveSubtotalPaisa);
  const effectiveTotalPaisa = Math.max(0, effectiveSubtotalPaisa - effectiveDiscountPaisa);

  // Always derive a deterministic canonical operationId per quotation so concurrent
  // conversion requests with distinct caller UUIDs coalesce onto the single V2 sale.
  const canonicalOpId = `qt-conv-${quote.quote_id}`.slice(0, 64);
  const saleRes = (await postOwnerFullSaleV2(scope, {
    token,
    ownerSubject,
    isStaff,
    nowMs,
    payload: {
      operationId: canonicalOpId,
      date: convertDate,
      customerId: quote.party_id || '',
      customerName: quote.customer_name,
      customerPhone: quote.customer_phone || '',
      discount: paisaToTk(effectiveDiscountPaisa),
      paid: payloadRec.paid !== undefined ? payloadRec.paid : paisaToTk(effectiveTotalPaisa),
      paymentMethod: payloadRec.paymentMethod || 'Cash',
      payments: Array.isArray(payloadRec.payments) ? payloadRec.payments : [],
      notes: clean(payloadRec.notes ?? '', 300) || `Converted from ${quote.quote_number}`,
      items: refreshedItems,
    },
  })) as SaleV2OutcomeLike;

  if (saleRes.status !== 'created' && saleRes.status !== 'replayed') {
    return saleRes;
  }

  const actorId = formatActorId(ownerSubject, isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      UPDATE owner_quotations
      SET status = 'Converted', converted_invoice_id = ?, updated_at_ms = ?
      WHERE sequence = ? AND status NOT IN ('Converted', 'Declined', 'Deleted') AND ${auth.sql}
      RETURNING quote_id
    `)
      .bind(saleRes.invoiceId, nowMs, quote.sequence, ...auth.bindings),
  ];
  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-QC-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'quotations', 'CONVERT_TO_SALE', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_quotations WHERE sequence = ? AND status = 'Converted' AND converted_invoice_id = ?)
          AND NOT EXISTS(SELECT 1 FROM owner_audit_events WHERE source_module = 'quotations' AND action = 'CONVERT_TO_SALE' AND reference_id = ?)
      `)
        .bind(
          audId,
          quote.quote_number,
          actorId,
          `Converted ${quote.quote_number} -> Sale ${saleRes.invoiceId}`,
          JSON.stringify({
            quoteId: quote.quote_id,
            invoiceId: saleRes.invoiceId,
            total: saleRes.total,
          }),
          nowMs,
          ...auth.bindings,
          quote.sequence,
          saleRes.invoiceId,
          quote.quote_number,
        ),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const res = await auth.db.batch<D1QueryResultLike>(stmts);
  if ((res[res.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }

  const wasConvertedNow = res[0]?.results?.length === 1 && saleRes.status === 'created';
  return {
    status: wasConvertedNow ? 'converted' : 'replayed',
    quoteId: quote.quote_id,
    quoteNumber: quote.quote_number,
    invoiceId: saleRes.invoiceId,
    total: saleRes.total,
    paid: saleRes.paid,
    due: saleRes.due,
  };
}
