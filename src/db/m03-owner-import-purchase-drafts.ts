/**
 * M03/M05: Bulk Excel/CSV Import (Products & Parties) + Persistent Purchase Drafts D1 Adapter
 * (M13-DB2 TypeScript).
 * Reuses `createOwnerProduct`, `createOwnerCustomer`, and `createOwnerSupplier` so
 * all bulk imports obey every canonical ID, SQL trigger, and `shop_owner_write_grant` guard.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { createOwnerProduct } from './m03-owner-product-create.ts';
import { createOwnerCustomer } from './m03-owner-customer.ts';
import { createOwnerSupplier } from './m03-owner-supplier-create.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';

export type BulkImportKind = 'products' | 'parties';

export interface PreviewBulkImportOptions {
  readonly importKind?: unknown;
  readonly rows?: unknown;
}

export interface BulkImportPreviewRow {
  readonly rowNumber: number;
  readonly status: 'ready' | 'duplicate' | 'error';
  readonly error?: string;
  readonly name?: string;
  readonly data?: NormalizedProductImportRow | NormalizedPartyImportRow;
}

export type PreviewBulkImportResult =
  | { readonly status: 'invalid'; readonly message: string }
  | {
      readonly status: 'ok';
      readonly importKind: BulkImportKind;
      readonly totalRows: number;
      readonly validCount: number;
      readonly duplicateCount: number;
      readonly errorCount: number;
      readonly rows: BulkImportPreviewRow[];
    };

export interface OwnerImportBatchRecord {
  readonly batchId: string;
  readonly operationId: string;
  readonly importKind: string;
  readonly fileName: string;
  readonly totalRows: number;
  readonly importedRows: number;
  readonly skippedRows: number;
  readonly errorRows: number;
  readonly summary: unknown;
  readonly actorId: string;
  readonly createdAtMs: number;
}

export interface CommitBulkImportOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface CommitBulkImportResult {
  readonly status: 'created' | 'replayed' | 'invalid' | 'denied';
  readonly message?: string;
  readonly batchId?: string;
  readonly importKind?: string;
  readonly totalRows?: number;
  readonly importedRows?: number;
  readonly skippedRows?: number;
  readonly errorRows?: number;
  readonly summary?: unknown;
}

export interface OwnerPurchaseDraftRecord {
  readonly draftId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly purchaseDate: string;
  readonly items: unknown;
  readonly discount: number;
  readonly paidAmount: number;
  readonly paymentMethod: string;
  readonly bankAccountId: string;
  readonly notes: string;
  readonly status: string;
  readonly convertedPurchaseRef: string;
  readonly actorId: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SavePurchaseDraftOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface SetPurchaseDraftStatusOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly draftId?: unknown;
  readonly nextStatus?: unknown;
  readonly convertedPurchaseRef?: unknown;
  readonly nowMs?: number;
}

export interface PurchaseDraftWriteResult {
  readonly status: 'saved' | 'updated' | 'invalid' | 'denied' | 'conflict' | 'not-found';
  readonly message?: string;
  readonly draftId?: string;
  readonly draftStatus?: string;
}

interface NormalizedProductImportRow {
  readonly name: string;
  readonly unit: string;
  readonly category: string;
  readonly brand: string;
  readonly barcode: string;
  readonly purchasePrice: string;
  readonly sellingPrice: string;
  readonly stock: '0';
  readonly minStock: string;
  readonly productType: 'Standard';
  readonly components: readonly never[];
}

interface NormalizedPartyImportRow {
  readonly role: 'Customer' | 'Supplier';
  readonly name: string;
  readonly phone: string;
  readonly address: string;
  readonly notes: string;
  readonly openingBalance: '0';
}

type CheckedRow<T> =
  | { readonly valid: false; readonly rowNumber: number; readonly error: string }
  | { readonly valid: true; readonly rowNumber: number; readonly normalized: T };

interface NameKeyRow {
  readonly k: string;
}

interface AllowedGateRow {
  readonly allowed?: number;
  readonly draft_exists?: number;
}

interface ImportBatchDbRow {
  readonly batch_id: string;
  readonly operation_id?: string;
  readonly import_kind: string;
  readonly file_name?: string;
  readonly total_rows: number;
  readonly imported_rows: number;
  readonly skipped_rows: number;
  readonly error_rows: number;
  readonly summary_json?: string | null;
  readonly actor_id?: string;
  readonly created_at_ms?: number;
}

interface PurchaseDraftDbRow {
  readonly draft_id: string;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly purchase_date: string;
  readonly items_json?: string | null;
  readonly discount_paisa: number;
  readonly paid_paisa: number;
  readonly payment_method: string;
  readonly bank_account_id: string;
  readonly notes_text: string;
  readonly status: string;
  readonly converted_purchase_ref: string;
  readonly actor_id: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface EntityCreateOutcomeLike {
  readonly status?: string;
  readonly id?: string;
  readonly supplierId?: string;
  readonly customerId?: string;
  readonly message?: string;
}

const OP_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PRICE_RE = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
const QTY_RE = /^(?:0|[1-9]\d{0,9})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DRAFT_PAYMENT_METHODS = new Set(['Credit', 'Cash', 'Bank', 'MFS', 'Partial']);

function clean(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeProductRow(raw: unknown, idx: number): CheckedRow<NormalizedProductImportRow> {
  const rec = asRecord(raw);
  const name = clean(rec.name ?? rec.productName ?? rec['Product Name'], 120);
  const unit = clean(rec.unit ?? rec.baseUnit ?? rec.Unit ?? 'pcs', 80) || 'pcs';
  const category = clean(rec.category ?? rec.Category ?? 'General', 120) || 'General';
  const brand = clean(rec.brand ?? rec.Brand ?? '', 120);
  const barcode = clean(rec.barcode ?? rec.Barcode ?? '', 120);
  const purchasePrice = String(rec.purchasePrice ?? rec['Purchase Price'] ?? '0').trim();
  const sellingPrice = String(rec.sellingPrice ?? rec['Selling Price'] ?? '0').trim();
  const minStock = String(rec.minStock ?? rec['Minimum Stock'] ?? '0').trim();
  if (
    !name ||
    brand === null ||
    barcode === null ||
    !PRICE_RE.test(purchasePrice) ||
    !PRICE_RE.test(sellingPrice) ||
    !QTY_RE.test(minStock)
  ) {
    return {
      valid: false,
      rowNumber: idx + 1,
      error: 'Invalid product name, price, or minimum stock.',
    };
  }
  return {
    valid: true,
    rowNumber: idx + 1,
    normalized: {
      name,
      unit,
      category,
      brand,
      barcode,
      purchasePrice,
      sellingPrice,
      stock: '0',
      minStock,
      productType: 'Standard',
      components: [],
    },
  };
}

function normalizePartyRow(raw: unknown, idx: number): CheckedRow<NormalizedPartyImportRow> {
  const rec = asRecord(raw);
  const roleRaw = String(rec.role ?? rec.type ?? 'Customer').trim().toLowerCase();
  const role: 'Customer' | 'Supplier' | null =
    roleRaw === 'supplier' ? 'Supplier' : roleRaw === 'customer' ? 'Customer' : null;
  const name = clean(rec.name ?? rec.displayName ?? rec.Name, 120);
  const phone = clean(rec.phone ?? rec.mobile ?? rec.Phone ?? '', 40);
  const address = clean(rec.address ?? rec.Address ?? '', 250);
  const notes = clean(rec.notes ?? rec.Notes ?? '', 250);
  if (!role || !name || phone === null || address === null || notes === null) {
    return {
      valid: false,
      rowNumber: idx + 1,
      error: 'Invalid party name, role (Customer/Supplier), or fields.',
    };
  }
  return {
    valid: true,
    rowNumber: idx + 1,
    normalized: { role, name, phone, address, notes, openingBalance: '0' },
  };
}

/** Pure dry-run validation & duplicate detection for CSV/Excel import rows. */
export async function previewOwnerBulkImport(
  db: D1DatabaseLike | null | undefined,
  { importKind, rows }: PreviewBulkImportOptions = {},
): Promise<PreviewBulkImportResult> {
  if (
    (importKind !== 'products' && importKind !== 'parties') ||
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.length > 200 ||
    !db ||
    typeof db.prepare !== 'function'
  ) {
    return { status: 'invalid', message: 'Provide importKind (products or parties) and 1–200 rows.' };
  }

  const existingNames = new Set<string>();
  if (importKind === 'products') {
    const res = await db
      .prepare('SELECT lower(trim(product_name)) AS k FROM products WHERE is_deleted = 0')
      .all<NameKeyRow>();
    for (const r of res?.results || []) existingNames.add(r.k);
  } else {
    const res = await db
      .prepare("SELECT lower(trim(display_name)) AS k FROM parties WHERE status = 'ACTIVE'")
      .all<NameKeyRow>();
    for (const r of res?.results || []) existingNames.add(r.k);
  }

  const seenInBatch = new Set<string>();
  const preview: BulkImportPreviewRow[] = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  rows.forEach((raw, idx) => {
    const checked =
      importKind === 'products' ? normalizeProductRow(raw, idx) : normalizePartyRow(raw, idx);
    if (!checked.valid) {
      errorCount += 1;
      preview.push({ rowNumber: checked.rowNumber, status: 'error', error: checked.error });
      return;
    }
    const key = checked.normalized.name.toLowerCase();
    if (existingNames.has(key) || seenInBatch.has(key)) {
      duplicateCount += 1;
      preview.push({
        rowNumber: checked.rowNumber,
        status: 'duplicate',
        name: checked.normalized.name,
      });
      return;
    }
    seenInBatch.add(key);
    validCount += 1;
    preview.push({ rowNumber: checked.rowNumber, status: 'ready', data: checked.normalized });
  });

  return {
    status: 'ok',
    importKind,
    totalRows: rows.length,
    validCount,
    duplicateCount,
    errorCount,
    rows: preview,
  };
}

export async function readOwnerImportBatches(
  db: D1DatabaseLike,
  { limit = 50 }: { readonly limit?: number } = {},
): Promise<OwnerImportBatchRecord[]> {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const res = await db
    .prepare(`
    SELECT batch_id, operation_id, import_kind, file_name, total_rows,
           imported_rows, skipped_rows, error_rows, summary_json, actor_id, created_at_ms
    FROM owner_import_batches
    ORDER BY created_at_ms DESC LIMIT ?
  `)
    .bind(safeLimit)
    .all<ImportBatchDbRow>();
  return (res?.results || []).map((r) => ({
    batchId: r.batch_id,
    operationId: r.operation_id || '',
    importKind: r.import_kind,
    fileName: r.file_name || '',
    totalRows: r.total_rows,
    importedRows: r.imported_rows,
    skippedRows: r.skipped_rows,
    errorRows: r.error_rows,
    summary: JSON.parse(r.summary_json || '{}'),
    actorId: r.actor_id || '',
    createdAtMs: Number(r.created_at_ms || 0),
  }));
}

/** Idempotent bulk CSV/Excel commit into canonical Products or Customer/Supplier tables. */
export async function commitOwnerBulkImport(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload, nowMs = Date.now() }: CommitBulkImportOptions = {},
): Promise<CommitBulkImportResult> {
  const payloadRec = asRecord(payload);
  const importKind = payloadRec.importKind;
  const operationId = clean(payloadRec.operationId, 64);
  const fileName = clean(payloadRec.fileName ?? 'import.csv', 160);
  const rows = payloadRec.rows;

  if (
    (importKind !== 'products' && importKind !== 'parties') ||
    !operationId ||
    !OP_RE.test(operationId) ||
    fileName === null ||
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.length > 200
  ) {
    return {
      status: 'invalid',
      message: 'Valid importKind, operationId (UUIDv4), and 1–200 rows are required.',
    };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const gateCheck = await auth.db
    .prepare(`SELECT ${auth.sql} AS allowed`)
    .bind(...auth.bindings)
    .first<AllowedGateRow>();
  if (gateCheck?.allowed !== 1) return { status: 'denied' };

  const existingBatch = await auth.db
    .prepare(
      'SELECT batch_id, import_kind, total_rows, imported_rows, skipped_rows, error_rows, summary_json FROM owner_import_batches WHERE operation_id = ? LIMIT 1',
    )
    .bind(operationId)
    .first<ImportBatchDbRow>();
  if (existingBatch) {
    return {
      status: 'replayed',
      batchId: existingBatch.batch_id,
      importKind: existingBatch.import_kind,
      totalRows: existingBatch.total_rows,
      importedRows: existingBatch.imported_rows,
      skippedRows: existingBatch.skipped_rows,
      errorRows: existingBatch.error_rows,
      summary: JSON.parse(existingBatch.summary_json || '{}'),
    };
  }

  let importedRows = 0;
  let skippedRows = 0;
  let errorRows = 0;
  const createdIds: string[] = [];
  const errors: { readonly rowNumber: number; readonly error: string }[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    let res: EntityCreateOutcomeLike | null | undefined;
    let rowNumber = i + 1;
    if (importKind === 'products') {
      const checked = normalizeProductRow(rows[i], i);
      rowNumber = checked.rowNumber;
      if (!checked.valid) {
        errorRows += 1;
        errors.push({ rowNumber: checked.rowNumber, error: checked.error });
        continue;
      }
      res = (await createOwnerProduct(scope, {
        token,
        ownerSubject,
        input: { ...checked.normalized, operationId: crypto.randomUUID() },
      })) as EntityCreateOutcomeLike;
    } else {
      const checked = normalizePartyRow(rows[i], i);
      rowNumber = checked.rowNumber;
      if (!checked.valid) {
        errorRows += 1;
        errors.push({ rowNumber: checked.rowNumber, error: checked.error });
        continue;
      }
      if (checked.normalized.role === 'Supplier') {
        res = (await createOwnerSupplier(scope, {
          token,
          ownerSubject,
          input: {
            operationId: crypto.randomUUID(),
            name: checked.normalized.name,
            phone: checked.normalized.phone,
            address: checked.normalized.address,
            notes: checked.normalized.notes,
            openingBalance: '0',
          },
        })) as EntityCreateOutcomeLike;
      } else {
        res = (await createOwnerCustomer(scope, {
          token,
          ownerSubject,
          input: {
            operationId: crypto.randomUUID(),
            name: checked.normalized.name,
            phone: checked.normalized.phone,
            fatherName: '',
            relationType: 'Father',
            address: checked.normalized.address,
            notes: checked.normalized.notes,
            openingBalance: '0',
          },
        })) as EntityCreateOutcomeLike;
      }
    }

    if (res?.status === 'denied') return { status: 'denied' };
    if (res?.status === 'created' || res?.status === 'replayed') {
      importedRows += 1;
      createdIds.push(res.id || res.supplierId || res.customerId || '');
    } else if (res?.status === 'conflict') {
      skippedRows += 1;
    } else {
      errorRows += 1;
      errors.push({
        rowNumber,
        error: res?.message || res?.status || 'import_failed',
      });
    }
  }

  const batchId = nextOwnerRecordId('IMP-', nowMs);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const summary = { createdIds: createdIds.filter(Boolean), errors: errors.slice(0, 50) };

  try {
    await auth.db
      .prepare(`
      INSERT INTO owner_import_batches(
        batch_id, operation_id, import_kind, file_name, total_rows,
        imported_rows, skipped_rows, error_rows, summary_json, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}
    `)
      .bind(
        batchId,
        operationId,
        importKind,
        fileName,
        rows.length,
        importedRows,
        skippedRows,
        errorRows,
        JSON.stringify(summary),
        actorId,
        nowMs,
        ...auth.bindings,
      )
      .run();
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (/UNIQUE constraint failed.*operation_id/i.test(errMsg)) {
      const winner = await auth.db
        .prepare(
          'SELECT batch_id, import_kind, total_rows, imported_rows, skipped_rows, error_rows, summary_json FROM owner_import_batches WHERE operation_id = ? LIMIT 1',
        )
        .bind(operationId)
        .first<ImportBatchDbRow>();
      if (winner) {
        return {
          status: 'replayed',
          batchId: winner.batch_id,
          importKind: winner.import_kind,
          totalRows: winner.total_rows,
          importedRows: winner.imported_rows,
          skippedRows: winner.skipped_rows,
          errorRows: winner.error_rows,
          summary: JSON.parse(winner.summary_json || '{}'),
        };
      }
    }
    throw err;
  }

  return {
    status: 'created',
    batchId,
    importKind,
    totalRows: rows.length,
    importedRows,
    skippedRows,
    errorRows,
    summary,
  };
}

// --- Persistent Purchase Drafts ---

export async function readOwnerPurchaseDrafts(
  db: D1DatabaseLike,
  { includeDeleted = false, limit = 100 }: { readonly includeDeleted?: boolean; readonly limit?: number } = {},
): Promise<OwnerPurchaseDraftRecord[]> {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 100;
  const sql = includeDeleted
    ? `SELECT draft_id, supplier_id, supplier_name, purchase_date, items_json, discount_paisa,
              paid_paisa, payment_method, bank_account_id, notes_text, status,
              converted_purchase_ref, actor_id, created_at_ms, updated_at_ms
       FROM owner_purchase_drafts ORDER BY updated_at_ms DESC LIMIT ?`
    : `SELECT draft_id, supplier_id, supplier_name, purchase_date, items_json, discount_paisa,
              paid_paisa, payment_method, bank_account_id, notes_text, status,
              converted_purchase_ref, actor_id, created_at_ms, updated_at_ms
       FROM owner_purchase_drafts WHERE status = 'Draft' ORDER BY updated_at_ms DESC LIMIT ?`;

  const res = await db.prepare(sql).bind(safeLimit).all<PurchaseDraftDbRow>();
  return (res?.results || []).map((r) => ({
    draftId: r.draft_id,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    purchaseDate: r.purchase_date,
    items: JSON.parse(r.items_json || '[]'),
    discount: r.discount_paisa / 100,
    paidAmount: r.paid_paisa / 100,
    paymentMethod: r.payment_method,
    bankAccountId: r.bank_account_id,
    notes: r.notes_text,
    status: r.status,
    convertedPurchaseRef: r.converted_purchase_ref,
    actorId: r.actor_id,
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  }));
}

export async function saveOwnerPurchaseDraft(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, payload, nowMs = Date.now() }: SavePurchaseDraftOptions = {},
): Promise<PurchaseDraftWriteResult> {
  const rec = asRecord(payload);
  const draftId = clean(rec.draftId ?? '', 36) || nextOwnerRecordId('PDR-', nowMs);
  const supplierId = clean(rec.supplierId ?? '', 36);
  const supplierName = clean(rec.supplierName ?? '', 120);
  const purchaseDate = clean(rec.purchaseDate ?? '', 10);
  const paymentMethod = clean(rec.paymentMethod ?? 'Credit', 20);
  const bankAccountId = clean(rec.bankAccountId ?? '', 36);
  const notes = clean(rec.notes ?? '', 500);
  const items = Array.isArray(rec.items) ? rec.items : null;
  const discountPaisa = Math.round(Number(rec.discount ?? 0) * 100);
  const paidPaisa = Math.round(Number(rec.paidAmount ?? 0) * 100);

  if (
    !items ||
    items.length > 100 ||
    supplierId === null ||
    supplierName === null ||
    purchaseDate === null ||
    (purchaseDate && !DATE_RE.test(purchaseDate)) ||
    !paymentMethod ||
    !DRAFT_PAYMENT_METHODS.has(paymentMethod) ||
    bankAccountId === null ||
    notes === null ||
    !Number.isSafeInteger(discountPaisa) ||
    discountPaisa < 0 ||
    !Number.isSafeInteger(paidPaisa) ||
    paidPaisa < 0
  ) {
    return { status: 'invalid', message: 'Invalid purchase draft payload.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const itemsJson = JSON.stringify(items);

  const [saved, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_purchase_drafts(
        draft_id, supplier_id, supplier_name, purchase_date, items_json,
        discount_paisa, paid_paisa, payment_method, bank_account_id,
        notes_text, status, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?
      WHERE ${auth.sql}
      ON CONFLICT(draft_id) DO UPDATE SET
        supplier_id = excluded.supplier_id,
        supplier_name = excluded.supplier_name,
        purchase_date = excluded.purchase_date,
        items_json = excluded.items_json,
        discount_paisa = excluded.discount_paisa,
        paid_paisa = excluded.paid_paisa,
        payment_method = excluded.payment_method,
        bank_account_id = excluded.bank_account_id,
        notes_text = excluded.notes_text,
        actor_id = excluded.actor_id,
        updated_at_ms = excluded.updated_at_ms
      WHERE owner_purchase_drafts.status = 'Draft'
      RETURNING draft_id
    `)
      .bind(
        draftId,
        supplierId,
        supplierName,
        purchaseDate,
        itemsJson,
        discountPaisa,
        paidPaisa,
        paymentMethod,
        bankAccountId,
        notes,
        actorId,
        nowMs,
        nowMs,
        ...auth.bindings,
      ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if ((gate?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (saved?.results?.length !== 1) {
    return { status: 'conflict', message: 'Draft cannot be modified.' };
  }
  return { status: 'saved', draftId };
}

export async function setOwnerPurchaseDraftStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    draftId,
    nextStatus,
    convertedPurchaseRef = '',
    nowMs = Date.now(),
  }: SetPurchaseDraftStatusOptions = {},
): Promise<PurchaseDraftWriteResult> {
  const cleanId = clean(draftId, 36);
  const cleanRef = clean(convertedPurchaseRef, 64);
  if (
    !cleanId ||
    (nextStatus !== 'Converted' && nextStatus !== 'Deleted' && nextStatus !== 'Draft') ||
    cleanRef === null
  ) {
    return { status: 'invalid', message: 'Valid draftId and status are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_purchase_drafts
      SET status = ?,
          converted_purchase_ref = CASE WHEN ? <> '' THEN ? ELSE converted_purchase_ref END,
          actor_id = ?,
          updated_at_ms = ?
      WHERE draft_id = ? AND status <> 'Converted' AND ${auth.sql}
      RETURNING draft_id, status
    `)
      .bind(nextStatus, cleanRef, cleanRef, actorId, nowMs, cleanId, ...auth.bindings),
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_purchase_drafts WHERE draft_id = ?) AS draft_exists
    `)
      .bind(...auth.bindings, cleanId),
  ]);

  const gateRow = gate?.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (upd?.results?.length !== 1) {
    if (gateRow?.draft_exists === 1) {
      return { status: 'conflict', message: 'Converted purchase drafts cannot be modified.' };
    }
    return { status: 'not-found', message: 'Purchase draft not found.' };
  }
  return { status: 'updated', draftId: cleanId, draftStatus: nextStatus };
}
