/**
 * M03/M05/M07: Owner Warranty Cases & Serial/IMEI Unit Tracking D1 Adapter
 * (M13-DB2 TypeScript).
 * All mutations enforce SQL-time `shop_identity` + `shop_owner_write_grant` authority.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';

export interface OwnerWarrantyCaseRecord {
  readonly id: string;
  readonly receivedAtMs: number;
  readonly customer: string;
  readonly phone: string;
  readonly invoice: string;
  readonly productId: string;
  readonly product: string;
  readonly serial: string;
  readonly issue: string;
  readonly status: string;
  readonly route: string;
  readonly supplier: string;
  readonly supplierRef: string;
  readonly expectedDate: string;
  readonly resolutionNotes: string;
  readonly updatedAtMs: number;
}

export interface OwnerProductSerialRecord {
  readonly id: string;
  readonly productId: string;
  readonly productName: string;
  readonly serialNumber: string;
  readonly imeiNumber: string;
  readonly status: string;
  readonly purchaseRef: string;
  readonly saleInvoiceId: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly warrantyMonths: number;
  readonly warrantyExpiresOn: string;
  readonly notes: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OwnerWarrantyBootstrap {
  readonly cases: OwnerWarrantyCaseRecord[];
  readonly serials: OwnerProductSerialRecord[];
  readonly summary: {
    readonly totalCases: number;
    readonly openCases: number;
    readonly totalSerials: number;
    readonly inStockSerials: number;
    readonly underWarrantySerials: number;
  };
}

export interface WarrantyWriteOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface WarrantyWriteOutcome {
  readonly status: 'created' | 'updated' | 'replayed' | 'invalid' | 'customer-required' | 'denied' | 'not-found' | 'conflict' | 'unavailable';
  readonly message?: string;
  readonly caseId?: string;
  readonly caseStatus?: string;
  readonly count?: number;
  readonly serials?: unknown[];
  readonly data?: unknown;
  readonly replacementCogsPaisa?: number;
  readonly cogsPaisa?: number;
}

interface WarrantyCaseDbRow {
  readonly case_id: string;
  readonly received_at_ms: number;
  readonly customer_name: string;
  readonly customer_phone: string;
  readonly invoice_id: string;
  readonly product_id: string;
  readonly product_name: string;
  readonly serial_number: string;
  readonly issue_text: string;
  readonly status: string;
  readonly route: string;
  readonly supplier_name: string;
  readonly supplier_ref: string;
  readonly expected_date: string;
  readonly resolution_notes: string;
  readonly actor_id?: string;
  readonly updated_at_ms: number;
}

interface ProductSerialDbRow {
  readonly serial_id: string;
  readonly product_id: string;
  readonly product_name?: string | null;
  readonly serial_number: string;
  readonly imei_number: string;
  readonly status: string;
  readonly purchase_ref: string;
  readonly sale_invoice_id: string;
  readonly customer_name: string;
  readonly customer_phone: string;
  readonly warranty_months: number;
  readonly warranty_expires_on: string;
  readonly notes_text: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface ExistingSerialRow {
  readonly serial_id: string;
  readonly warranty_months?: number | null;
  readonly warranty_expires_on?: string | null;
}

interface ExistingWarrantyCaseRow {
  readonly case_id: string;
  readonly status: string;
  readonly route: string;
  readonly product_id?: string | null;
  readonly serial_number?: string | null;
  readonly updated_at_ms?: number | null;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

const SERIAL_STATUSES = new Set([
  'In Stock',
  'Sold',
  'Under Warranty',
  'Replaced',
  'Returned',
  'Defective',
]);
const WARRANTY_STATUSES = new Set([
  'Received',
  'Diagnosing',
  'Sent to Supplier',
  'Ready for Pickup',
  'Delivered',
  'Rejected',
]);
const WARRANTY_ROUTES = new Set(['In-House Repair', 'Supplier Warranty', 'Direct Replacement']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clean(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

function addMonthsToDate(isoDate: string, months: number): string {
  if (!DATE_RE.test(isoDate) || !Number.isSafeInteger(months) || months <= 0) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
}

export async function readOwnerWarrantyBootstrap(
  db: D1DatabaseLike,
  { statusFilter = 'ALL', limit = 200 }: { readonly statusFilter?: string; readonly limit?: number } = {},
): Promise<OwnerWarrantyBootstrap> {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 ? limit : 200;
  const filterStatus = WARRANTY_STATUSES.has(statusFilter) ? statusFilter : null;

  const casesRes = filterStatus
    ? await db
        .prepare(`
        SELECT case_id, received_at_ms, customer_name, customer_phone, invoice_id,
               product_id, product_name, serial_number, issue_text, status, route,
               supplier_name, supplier_ref, expected_date, resolution_notes, actor_id, updated_at_ms
        FROM owner_warranty_cases
        WHERE status = ?
        ORDER BY received_at_ms DESC LIMIT ?
      `)
        .bind(filterStatus, safeLimit)
        .all<WarrantyCaseDbRow>()
    : await db
        .prepare(`
        SELECT case_id, received_at_ms, customer_name, customer_phone, invoice_id,
               product_id, product_name, serial_number, issue_text, status, route,
               supplier_name, supplier_ref, expected_date, resolution_notes, actor_id, updated_at_ms
        FROM owner_warranty_cases
        ORDER BY received_at_ms DESC LIMIT ?
      `)
        .bind(safeLimit)
        .all<WarrantyCaseDbRow>();

  const serialsRes = await db
    .prepare(`
    SELECT s.serial_id, s.product_id, p.product_name, s.serial_number, s.imei_number,
           s.status, s.purchase_ref, s.sale_invoice_id, s.customer_name, s.customer_phone,
           s.warranty_months, s.warranty_expires_on, s.notes_text, s.created_at_ms, s.updated_at_ms
    FROM owner_product_serials s
    LEFT JOIN products p ON p.product_id = s.product_id
    ORDER BY s.updated_at_ms DESC LIMIT ?
  `)
    .bind(safeLimit)
    .all<ProductSerialDbRow>();

  const cases: OwnerWarrantyCaseRecord[] = (casesRes?.results || []).map((r) => ({
    id: r.case_id,
    receivedAtMs: r.received_at_ms,
    customer: r.customer_name,
    phone: r.customer_phone,
    invoice: r.invoice_id,
    productId: r.product_id,
    product: r.product_name,
    serial: r.serial_number,
    issue: r.issue_text,
    status: r.status,
    route: r.route,
    supplier: r.supplier_name,
    supplierRef: r.supplier_ref,
    expectedDate: r.expected_date,
    resolutionNotes: r.resolution_notes,
    updatedAtMs: r.updated_at_ms,
  }));

  const serials: OwnerProductSerialRecord[] = (serialsRes?.results || []).map((r) => ({
    id: r.serial_id,
    productId: r.product_id,
    productName: r.product_name || r.product_id,
    serialNumber: r.serial_number,
    imeiNumber: r.imei_number,
    status: r.status,
    purchaseRef: r.purchase_ref,
    saleInvoiceId: r.sale_invoice_id,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    warrantyMonths: r.warranty_months,
    warrantyExpiresOn: r.warranty_expires_on,
    notes: r.notes_text,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  }));

  return {
    cases,
    serials,
    summary: {
      totalCases: cases.length,
      openCases: cases.filter((c) => c.status !== 'Delivered' && c.status !== 'Rejected').length,
      totalSerials: serials.length,
      inStockSerials: serials.filter((s) => s.status === 'In Stock').length,
      underWarrantySerials: serials.filter((s) => s.status === 'Under Warranty').length,
    },
  };
}

export async function registerOwnerProductSerials(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload, nowMs = Date.now() }: WarrantyWriteOptions = {},
): Promise<WarrantyWriteOutcome> {
  const rec = asRecord(payload);
  const productId = clean(rec.productId, 36);
  const purchaseRef = clean(rec.purchaseRef ?? '', 64);
  const notes = clean(rec.notes ?? '', 500);
  const warrantyMonths = Number.isSafeInteger(Number(rec.warrantyMonths ?? 0))
    ? Number(rec.warrantyMonths ?? 0)
    : -1;
  const rawItems: unknown[] = Array.isArray(rec.entries)
    ? rec.entries
    : rec.serialNumber
      ? [{ serialNumber: rec.serialNumber, imeiNumber: rec.imeiNumber }]
      : [];

  if (
    !productId ||
    purchaseRef === null ||
    notes === null ||
    warrantyMonths < 0 ||
    warrantyMonths > 120 ||
    rawItems.length === 0 ||
    rawItems.length > 50
  ) {
    return { status: 'invalid', message: 'Provide productId and 1–50 valid serial/IMEI entries.' };
  }

  const parsed: { readonly serialNumber: string; readonly imeiNumber: string }[] = [];
  const seenSerials = new Set<string>();
  for (const rawItem of rawItems) {
    const item = asRecord(rawItem);
    const serialNumber = clean(item.serialNumber, 120);
    const imeiNumber = clean(item.imeiNumber ?? '', 64);
    if (!serialNumber || serialNumber.length < 2 || imeiNumber === null) {
      return {
        status: 'invalid',
        message: 'Each entry requires a valid serialNumber (2–120 chars).',
      };
    }
    const key = serialNumber.toLowerCase();
    if (seenSerials.has(key)) {
      return { status: 'invalid', message: `Duplicate serial number in batch: ${serialNumber}` };
    }
    seenSerials.add(key);
    parsed.push({ serialNumber, imeiNumber });
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const stmts: D1PreparedStatementLike[] = parsed.map((entry, idx) => {
    const serialId = nextOwnerRecordId('SRL-', nowMs + idx);
    return auth.db
      .prepare(`
      INSERT INTO owner_product_serials(
        serial_id, product_id, serial_number, imei_number, status,
        purchase_ref, warranty_months, notes_text, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, p.product_id, ?, ?, 'In Stock', ?, ?, ?, ?, ?, ?
      FROM products p
      WHERE p.product_id = ? AND p.is_deleted = 0 AND ${auth.sql}
      RETURNING serial_id, serial_number
    `)
      .bind(
        serialId,
        entry.serialNumber,
        entry.imeiNumber,
        purchaseRef,
        warrantyMonths,
        notes,
        actorId,
        nowMs,
        nowMs,
        productId,
        ...auth.bindings,
      );
  });
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch<D1QueryResultLike>(stmts);
    const gate = results[results.length - 1];
    if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
      return { status: 'denied' };
    }
    const created = results.slice(0, -1).flatMap((r) => r?.results || []);
    if (created.length === 0) {
      return { status: 'not-found', message: 'Product not found.' };
    }
    return { status: 'created', count: created.length, serials: created };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed/i.test(errMsg)) {
      return { status: 'conflict', message: 'One or more serial numbers are already registered.' };
    }
    throw err;
  }
}

export async function updateOwnerSerialStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload, nowMs = Date.now() }: WarrantyWriteOptions = {},
): Promise<WarrantyWriteOutcome> {
  const rec = asRecord(payload);
  const serialNumber = clean(rec.serialNumber, 120);
  const status = clean(rec.status, 40);
  const saleInvoiceId = clean(rec.saleInvoiceId ?? '', 64);
  const customerName = clean(rec.customerName ?? '', 120);
  const customerPhone = clean(rec.customerPhone ?? '', 40);
  const saleDate = clean(rec.saleDate ?? '', 10);
  const notes = clean(rec.notes ?? '', 500);
  const warrantyMonths = rec.warrantyMonths !== undefined ? Number(rec.warrantyMonths) : null;

  if (
    !serialNumber ||
    !status ||
    !SERIAL_STATUSES.has(status) ||
    saleInvoiceId === null ||
    customerName === null ||
    customerPhone === null ||
    saleDate === null ||
    notes === null ||
    (saleDate && !DATE_RE.test(saleDate)) ||
    (warrantyMonths !== null &&
      (!Number.isSafeInteger(warrantyMonths) || warrantyMonths < 0 || warrantyMonths > 120))
  ) {
    return { status: 'invalid', message: 'Valid serialNumber and status are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db
    .prepare(
      'SELECT serial_id, warranty_months, warranty_expires_on FROM owner_product_serials WHERE serial_number = ? LIMIT 1',
    )
    .bind(serialNumber)
    .first<ExistingSerialRow>();

  const effectiveMonths =
    warrantyMonths !== null ? warrantyMonths : Number(existing?.warranty_months ?? 0);
  const effectiveExpires =
    status === 'Sold' && saleDate && effectiveMonths > 0
      ? addMonthsToDate(saleDate, effectiveMonths)
      : existing?.warranty_expires_on || '';

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_product_serials
      SET status = ?,
          sale_invoice_id = CASE WHEN ? <> '' THEN ? ELSE sale_invoice_id END,
          customer_name = CASE WHEN ? <> '' THEN ? ELSE customer_name END,
          customer_phone = CASE WHEN ? <> '' THEN ? ELSE customer_phone END,
          warranty_months = ?,
          warranty_expires_on = ?,
          notes_text = CASE WHEN ? <> '' THEN ? ELSE notes_text END,
          actor_id = ?,
          updated_at_ms = ?
      WHERE serial_number = ? AND ${auth.sql}
      RETURNING serial_id, status, warranty_expires_on
    `)
      .bind(
        status,
        saleInvoiceId,
        saleInvoiceId,
        customerName,
        customerName,
        customerPhone,
        customerPhone,
        effectiveMonths,
        effectiveExpires,
        notes,
        notes,
        actorId,
        nowMs,
        serialNumber,
        ...auth.bindings,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd?.results?.length) {
    return { status: 'not-found', message: 'Serial/IMEI record not found.' };
  }
  return { status: 'updated', data: upd.results[0] };
}

export async function createOwnerWarrantyCase(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload, nowMs = Date.now() }: WarrantyWriteOptions = {},
): Promise<WarrantyWriteOutcome> {
  const rec = asRecord(payload);
  const customerId = clean(rec.customerId ?? '', 48);
  const customerName = clean(rec.customer ?? rec.customerName, 120);
  const customerPhone = clean(rec.phone ?? rec.customerPhone ?? '', 40);
  const invoiceId = clean(rec.invoice ?? rec.invoiceId ?? '', 64);
  const productId = clean(rec.productId ?? '', 36);
  const productName = clean(rec.product ?? rec.productName, 160);
  const serialNumber = clean(rec.serial ?? rec.serialNumber ?? '', 120);
  const issue = clean(rec.issue ?? rec.issueText, 500);
  const route = clean(rec.route ?? 'In-House Repair', 40);
  const supplierName = clean(rec.supplier ?? rec.supplierName ?? '', 120);
  const supplierRef = clean(rec.supplierRef ?? '', 80);
  const expectedDate = clean(rec.expectedDate ?? '', 10);

  // Rule S20: Reject Walk-in warranty claims without a linked Customer Party
  if (!customerId && customerName && /^walk[\s-]*in/i.test(customerName)) {
    return {
      status: 'customer-required',
      message: 'Warranty claims require a linked Customer account (Walk-in is not allowed).',
    };
  }

  if (
    !customerName ||
    !productName ||
    !issue ||
    customerId === null ||
    customerPhone === null ||
    invoiceId === null ||
    productId === null ||
    serialNumber === null ||
    supplierName === null ||
    supplierRef === null ||
    expectedDate === null ||
    !route ||
    !WARRANTY_ROUTES.has(route) ||
    (expectedDate && !DATE_RE.test(expectedDate))
  ) {
    return {
      status: 'invalid',
      message: 'Customer, product, issue, and valid warranty route are required.',
    };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const caseId = nextOwnerRecordId('WRN-', nowMs);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_warranty_cases(
        case_id, received_at_ms, customer_name, customer_phone, invoice_id,
        product_id, product_name, serial_number, issue_text, status, route,
        supplier_name, supplier_ref, expected_date, resolution_notes, actor_id, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', ?, ?, ?, ?, '', ?, ?
      WHERE ${auth.sql}
      RETURNING case_id
    `)
      .bind(
        caseId,
        nowMs,
        customerName,
        customerPhone,
        invoiceId,
        productId,
        productName,
        serialNumber,
        issue,
        route,
        supplierName,
        supplierRef,
        expectedDate,
        actorId,
        nowMs,
        ...auth.bindings,
      ),
    auth.db
      .prepare(`
      INSERT INTO owner_warranty_events(case_id, action, from_status, to_status, notes_text, actor_id, created_at_ms)
      SELECT ?, 'CREATE_CASE', '', 'Received', ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_warranty_cases WHERE case_id = ?)
    `)
      .bind(caseId, issue, actorId, nowMs, ...auth.bindings, caseId),
  ];

  if (serialNumber) {
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_product_serials
        SET status = 'Under Warranty', actor_id = ?, updated_at_ms = ?
        WHERE serial_number = ? AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_warranty_cases WHERE case_id = ?)
      `)
        .bind(actorId, nowMs, serialNumber, ...auth.bindings, caseId),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike>(stmts);
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (results[0]?.results?.length !== 1) return { status: 'unavailable' };
  return { status: 'created', caseId };
}

export async function updateOwnerWarrantyCaseStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload, nowMs = Date.now() }: WarrantyWriteOptions = {},
): Promise<WarrantyWriteOutcome> {
  const rec = asRecord(payload);
  const caseId = clean(rec.caseId ?? rec.id, 36);
  const nextStatus = clean(rec.status, 40);
  const route = rec.route !== undefined ? clean(rec.route, 40) : null;
  const supplierName = rec.supplier !== undefined ? clean(rec.supplier, 120) : null;
  const supplierRef = rec.supplierRef !== undefined ? clean(rec.supplierRef, 80) : null;
  const expectedDate = rec.expectedDate !== undefined ? clean(rec.expectedDate, 10) : null;
  const resolutionNotes = clean(rec.resolutionNotes ?? rec.notes ?? '', 500);

  if (
    !caseId ||
    !nextStatus ||
    !WARRANTY_STATUSES.has(nextStatus) ||
    (rec.route !== undefined && (!route || !WARRANTY_ROUTES.has(route))) ||
    (rec.expectedDate !== undefined &&
      (expectedDate === null || (expectedDate !== '' && !DATE_RE.test(expectedDate)))) ||
    resolutionNotes === null
  ) {
    return { status: 'invalid', message: 'Valid caseId and warranty status are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [preGate] = await auth.db.batch<D1QueryResultLike>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if ((preGate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }

  const existing = await auth.db
    .prepare(
      'SELECT case_id, status, route, product_id, serial_number, updated_at_ms FROM owner_warranty_cases WHERE case_id = ? LIMIT 1',
    )
    .bind(caseId)
    .first<ExistingWarrantyCaseRow>();
  if (!existing) {
    return { status: 'not-found', message: 'Warranty case not found.' };
  }

  const operationId = clean(rec.operationId ?? '', 64);
  if (operationId === null) {
    return { status: 'invalid', message: 'Invalid operationId.' };
  }
  const effectiveRoute = route ?? existing.route;

  const hasTableFn = async (tbl: string): Promise<boolean> => {
    const r = await auth.db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(tbl)
      .first<{ readonly ok?: number }>()
      .catch(() => null);
    return r?.ok === 1;
  };
  const hasWarrantyReplTable = await hasTableFn('owner_warranty_replacements');

  // F-01: Idempotent operationId replay for warranty replacement deliveries
  if (operationId && hasWarrantyReplTable) {
    const prevRepl = await auth.db
      .prepare('SELECT case_id, cogs_paisa FROM owner_warranty_replacements WHERE operation_id = ? LIMIT 1')
      .bind(operationId)
      .first<{ readonly case_id?: string; readonly cogs_paisa?: number }>();
    if (prevRepl?.case_id) {
      const cogs = Number(prevRepl.cogs_paisa || 0);
      return {
        status: 'replayed',
        caseId: String(prevRepl.case_id),
        caseStatus: existing.status,
        replacementCogsPaisa: cogs,
        cogsPaisa: cogs,
      };
    }
  }

  const isDirectReplacementDelivery =
    nextStatus === 'Delivered' &&
    effectiveRoute === 'Direct Replacement' &&
    existing.status !== 'Delivered' &&
    Boolean(existing.product_id);

  // Rule S20: Resolve 1 FIFO unit for Direct Replacement at ৳0 revenue + exact FIFO COGS
  let replacementCogsPaisa = 0;
  let chosenLot: { readonly origin: 'v1' | 'v2' | 'fallback'; readonly sequence: number; readonly unitCostPaisa: number } | null = null;
  let hasStockTable = false;

  if (isDirectReplacementDelivery && existing.product_id) {
    hasStockTable = await hasTableFn('owner_mvp_product_stock');
    const hasV1Lots = await hasTableFn('owner_mvp_stock_lots');
    const hasV2Lots = await hasTableFn('owner_v2_stock_lots');

    const lots: { origin: 'v1' | 'v2'; sequence: number; purchasedOn: string; unitCostPaisa: number }[] = [];
    if (hasV1Lots) {
      const v1 = await auth.db
        .prepare('SELECT sequence, purchased_on, unit_cost_paisa FROM owner_mvp_stock_lots WHERE product_id = ? AND qty_micro >= 1000000 ORDER BY purchased_on ASC, sequence ASC LIMIT 5')
        .bind(existing.product_id)
        .all<{ readonly sequence: number; readonly purchased_on?: string; readonly unit_cost_paisa?: number }>();
      for (const r of v1?.results || []) {
        lots.push({ origin: 'v1', sequence: Number(r.sequence), purchasedOn: String(r.purchased_on || ''), unitCostPaisa: Number(r.unit_cost_paisa || 0) });
      }
    }
    if (hasV2Lots) {
      const v2 = await auth.db
        .prepare("SELECT sequence, purchased_on, unit_cost_paisa FROM owner_v2_stock_lots WHERE product_id = ? AND status = 'Active' AND qty_micro >= 1000000 ORDER BY purchased_on ASC, sequence ASC LIMIT 5")
        .bind(existing.product_id)
        .all<{ readonly sequence: number; readonly purchased_on?: string; readonly unit_cost_paisa?: number }>();
      for (const r of v2?.results || []) {
        lots.push({ origin: 'v2', sequence: Number(r.sequence), purchasedOn: String(r.purchased_on || ''), unitCostPaisa: Number(r.unit_cost_paisa || 0) });
      }
    }
    lots.sort((a, b) => {
      const d = a.purchasedOn.localeCompare(b.purchasedOn);
      if (d !== 0) return d;
      if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
      return a.sequence - b.sequence;
    });
    if (lots.length > 0) {
      chosenLot = { origin: lots[0].origin, sequence: lots[0].sequence, unitCostPaisa: lots[0].unitCostPaisa };
      replacementCogsPaisa = lots[0].unitCostPaisa;
    } else {
      const prodRow = await auth.db
        .prepare('SELECT purchase_price_text FROM products WHERE product_id = ? LIMIT 1')
        .bind(existing.product_id)
        .first<{ readonly purchase_price_text?: string }>()
        .catch(() => null);
      const fallbackCost = Math.max(0, Math.round(Number(prodRow?.purchase_price_text || 0) * 100));
      chosenLot = { origin: 'fallback', sequence: 0, unitCostPaisa: fallbackCost };
      replacementCogsPaisa = fallbackCost;
    }
  }

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const prevUpdatedAtMs = Number(existing.updated_at_ms || 0);
  const effectiveNowMs = Math.max(nowMs, prevUpdatedAtMs + 1);
  const casToken =
    Math.max(4_000_000_000_000_000, effectiveNowMs + 1_000_000_000) +
    (crypto.getRandomValues(new Uint32Array(1))[0] || 1);
  const updGuard =
    'EXISTS(SELECT 1 FROM owner_warranty_cases WHERE case_id = ? AND status = ? AND updated_at_ms = ?)';
  const updGuardBinds = [caseId, nextStatus, casToken];

  // F-01: Airtight SQL CAS on Direct Replacement delivery (blocks concurrent double-delivery & lot overdraw)
  const replCasConds: string[] = [];
  const replCasBinds: unknown[] = [];
  if (isDirectReplacementDelivery && chosenLot) {
    replCasConds.push("status <> 'Delivered'");
    if (hasWarrantyReplTable) {
      replCasConds.push('NOT EXISTS(SELECT 1 FROM owner_warranty_replacements WHERE case_id = ?)');
      replCasBinds.push(caseId);
    }
    if (chosenLot.origin === 'v2') {
      replCasConds.push(
        "EXISTS(SELECT 1 FROM owner_v2_stock_lots WHERE sequence = ? AND status = 'Active' AND qty_micro >= 1000000)",
      );
      replCasBinds.push(chosenLot.sequence);
    } else if (chosenLot.origin === 'v1') {
      replCasConds.push(
        'EXISTS(SELECT 1 FROM owner_mvp_stock_lots WHERE sequence = ? AND qty_micro >= 1000000)',
      );
      replCasBinds.push(chosenLot.sequence);
    }
  }
  const replCasWhere = replCasConds.length ? `AND ${replCasConds.join(' AND ')}` : '';

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      UPDATE owner_warranty_cases
      SET status = ?,
          route = COALESCE(?, route),
          supplier_name = COALESCE(?, supplier_name),
          supplier_ref = COALESCE(?, supplier_ref),
          expected_date = COALESCE(?, expected_date),
          resolution_notes = CASE WHEN ? <> '' THEN ? ELSE resolution_notes END,
          actor_id = ?,
          updated_at_ms = ?
      WHERE case_id = ? AND updated_at_ms = ? ${replCasWhere} AND ${auth.sql}
      RETURNING case_id, status
    `)
      .bind(
        nextStatus,
        route,
        supplierName,
        supplierRef,
        expectedDate,
        resolutionNotes,
        resolutionNotes,
        actorId,
        casToken,
        caseId,
        prevUpdatedAtMs,
        ...replCasBinds,
        ...auth.bindings,
      ),
    auth.db
      .prepare(`
      INSERT INTO owner_warranty_events(case_id, action, from_status, to_status, notes_text, actor_id, created_at_ms)
      SELECT ?, 'STATUS_CHANGE', ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND ${updGuard}
    `)
      .bind(
        caseId,
        existing.status,
        nextStatus,
        resolutionNotes,
        actorId,
        effectiveNowMs,
        ...auth.bindings,
        ...updGuardBinds,
      ),
  ];

  // Atomically claim replacement row first (when table exists) then deduct 1 FIFO unit & stock
  if (isDirectReplacementDelivery && existing.product_id && chosenLot) {
    const repId = nextOwnerRecordId('WRP-', effectiveNowMs);
    const dedGuard = hasWarrantyReplTable
      ? 'EXISTS(SELECT 1 FROM owner_warranty_replacements WHERE replacement_id = ?)'
      : updGuard;
    const dedGuardBinds = hasWarrantyReplTable ? [repId] : updGuardBinds;

    if (hasWarrantyReplTable) {
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_warranty_replacements(
              replacement_id, case_id, operation_id, product_id, lot_origin,
              lot_sequence, qty_micro, cogs_paisa, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, 1000000, ?, ?, ?
            WHERE ${auth.sql} AND ${updGuard}
              AND NOT EXISTS(SELECT 1 FROM owner_warranty_replacements WHERE case_id = ?)
          `)
          .bind(
            repId,
            caseId,
            operationId || null,
            existing.product_id,
            chosenLot.origin,
            chosenLot.sequence,
            replacementCogsPaisa,
            actorId,
            effectiveNowMs,
            ...auth.bindings,
            ...updGuardBinds,
            caseId,
          ),
      );
    }
    if (chosenLot.origin === 'v2') {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_v2_stock_lots
            SET qty_micro = MAX(0, qty_micro - 1000000)
            WHERE sequence = ? AND status = 'Active' AND qty_micro >= 1000000 AND ${auth.sql} AND ${dedGuard}
          `)
          .bind(chosenLot.sequence, ...auth.bindings, ...dedGuardBinds),
      );
    } else if (chosenLot.origin === 'v1') {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_mvp_stock_lots
            SET qty_micro = MAX(0, qty_micro - 1000000)
            WHERE sequence = ? AND qty_micro >= 1000000 AND ${auth.sql} AND ${dedGuard}
          `)
          .bind(chosenLot.sequence, ...auth.bindings, ...dedGuardBinds),
      );
    }
    if (hasStockTable) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_mvp_product_stock
            SET quantity_micro = MAX(0, quantity_micro - 1000000)
            WHERE product_id = ? AND ${auth.sql} AND ${dedGuard}
          `)
          .bind(existing.product_id, ...auth.bindings, ...dedGuardBinds),
      );
    }
  }

  if (existing.serial_number && (nextStatus === 'Delivered' || nextStatus === 'Rejected')) {
    const serialNext =
      nextStatus === 'Delivered' && effectiveRoute === 'Direct Replacement' ? 'Replaced' : 'Sold';
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_product_serials
        SET status = ?, actor_id = ?, updated_at_ms = ?
        WHERE serial_number = ? AND ${auth.sql} AND ${updGuard}
      `)
        .bind(
          serialNext,
          actorId,
          effectiveNowMs,
          existing.serial_number,
          ...auth.bindings,
          ...updGuardBinds,
        ),
    );
  }
  stmts.push(
    auth.db
      .prepare(`
      UPDATE owner_warranty_cases
      SET updated_at_ms = ?
      WHERE case_id = ? AND status = ? AND updated_at_ms = ? AND ${auth.sql}
    `)
      .bind(effectiveNowMs, caseId, nextStatus, casToken, ...auth.bindings),
  );
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (operationId && hasWarrantyReplTable && /UNIQUE constraint failed.*operation_id/i.test(errMsg)) {
      const winner = await auth.db
        .prepare('SELECT case_id, cogs_paisa FROM owner_warranty_replacements WHERE operation_id = ? LIMIT 1')
        .bind(operationId)
        .first<{ readonly case_id?: string; readonly cogs_paisa?: number }>();
      if (winner?.case_id) {
        const cogs = Number(winner.cogs_paisa || 0);
        return {
          status: 'replayed',
          caseId: String(winner.case_id),
          caseStatus: 'Delivered',
          replacementCogsPaisa: cogs,
          cogsPaisa: cogs,
        };
      }
    }
    throw err;
  }
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  if (results[0]?.results?.length !== 1) {
    return isDirectReplacementDelivery
      ? { status: 'conflict', message: 'Warranty replacement was already delivered or stock lot depleted concurrently.' }
      : { status: 'not-found' };
  }
  return {
    status: 'updated',
    caseId,
    caseStatus: nextStatus,
    ...(isDirectReplacementDelivery ? { replacementCogsPaisa, cogsPaisa: replacementCogsPaisa } : {}),
  };
}
