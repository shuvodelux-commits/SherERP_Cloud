/**
 * M03/M05: Bulk Excel/CSV Import (Products & Parties) + Persistent Purchase Drafts D1 Adapter.
 * Reuses `createOwnerProduct`, `createOwnerCustomer`, and `createOwnerSupplier` so
 * all bulk imports obey every canonical ID, SQL trigger, and `shop_owner_write_grant` guard.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
import { createOwnerProduct } from './m03-owner-product-create.js';
import { createOwnerCustomer } from './m03-owner-customer.js';
import { createOwnerSupplier } from './m03-owner-supplier-create.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

const OP_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PRICE_RE = /^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/;
const QTY_RE = /^(?:0|[1-9]\d{0,9})$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DRAFT_PAYMENT_METHODS = new Set(['Credit', 'Cash', 'Bank', 'MFS', 'Partial']);

function clean(value, maxLen) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

async function authContext(scope, token) {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

function normalizeProductRow(raw, idx) {
  const name = clean(raw?.name ?? raw?.productName ?? raw?.['Product Name'], 120);
  const unit = clean(raw?.unit ?? raw?.baseUnit ?? raw?.Unit ?? 'pcs', 80) || 'pcs';
  const category = clean(raw?.category ?? raw?.Category ?? 'General', 120) || 'General';
  const brand = clean(raw?.brand ?? raw?.Brand ?? '', 120);
  const barcode = clean(raw?.barcode ?? raw?.Barcode ?? '', 120);
  const purchasePrice = String(raw?.purchasePrice ?? raw?.['Purchase Price'] ?? '0').trim();
  const sellingPrice = String(raw?.sellingPrice ?? raw?.['Selling Price'] ?? '0').trim();
  const minStock = String(raw?.minStock ?? raw?.['Minimum Stock'] ?? '0').trim();
  if (!name || brand === null || barcode === null ||
      !PRICE_RE.test(purchasePrice) || !PRICE_RE.test(sellingPrice) || !QTY_RE.test(minStock)) {
    return { valid: false, rowNumber: idx + 1, error: 'Invalid product name, price, or minimum stock.' };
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

function normalizePartyRow(raw, idx) {
  const roleRaw = String(raw?.role ?? raw?.type ?? 'Customer').trim().toLowerCase();
  const role = roleRaw === 'supplier' ? 'Supplier' : (roleRaw === 'customer' ? 'Customer' : null);
  const name = clean(raw?.name ?? raw?.displayName ?? raw?.Name, 120);
  const phone = clean(raw?.phone ?? raw?.mobile ?? raw?.Phone ?? '', 40);
  const address = clean(raw?.address ?? raw?.Address ?? '', 250);
  const notes = clean(raw?.notes ?? raw?.Notes ?? '', 250);
  if (!role || !name || phone === null || address === null || notes === null) {
    return { valid: false, rowNumber: idx + 1, error: 'Invalid party name, role (Customer/Supplier), or fields.' };
  }
  return {
    valid: true,
    rowNumber: idx + 1,
    normalized: { role, name, phone, address, notes, openingBalance: '0' },
  };
}

/** Pure dry-run validation & duplicate detection for CSV/Excel import rows. */
export async function previewOwnerBulkImport(db, { importKind, rows } = {}) {
  if (!['products', 'parties'].includes(importKind) || !Array.isArray(rows) || rows.length === 0 || rows.length > 200) {
    return { status: 'invalid', message: 'Provide importKind (products or parties) and 1–200 rows.' };
  }

  const existingNames = new Set();
  if (importKind === 'products') {
    const res = await db.prepare('SELECT lower(trim(product_name)) AS k FROM products WHERE is_deleted = 0').all();
    for (const r of res?.results || []) existingNames.add(r.k);
  } else {
    const res = await db.prepare("SELECT lower(trim(display_name)) AS k FROM parties WHERE status = 'ACTIVE'").all();
    for (const r of res?.results || []) existingNames.add(r.k);
  }

  const seenInBatch = new Set();
  const preview = [];
  let validCount = 0;
  let duplicateCount = 0;
  let errorCount = 0;

  rows.forEach((raw, idx) => {
    const checked = importKind === 'products' ? normalizeProductRow(raw, idx) : normalizePartyRow(raw, idx);
    if (!checked.valid) {
      errorCount += 1;
      preview.push({ rowNumber: checked.rowNumber, status: 'error', error: checked.error });
      return;
    }
    const key = checked.normalized.name.toLowerCase();
    if (existingNames.has(key) || seenInBatch.has(key)) {
      duplicateCount += 1;
      preview.push({ rowNumber: checked.rowNumber, status: 'duplicate', name: checked.normalized.name });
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

export async function readOwnerImportBatches(db, { limit = 50 } = {}) {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const res = await db.prepare(`
    SELECT batch_id, operation_id, import_kind, file_name, total_rows,
           imported_rows, skipped_rows, error_rows, summary_json, actor_id, created_at_ms
    FROM owner_import_batches
    ORDER BY created_at_ms DESC LIMIT ?
  `).bind(safeLimit).all();
  return (res?.results || []).map(r => ({
    batchId: r.batch_id,
    operationId: r.operation_id,
    importKind: r.import_kind,
    fileName: r.file_name,
    totalRows: r.total_rows,
    importedRows: r.imported_rows,
    skippedRows: r.skipped_rows,
    errorRows: r.error_rows,
    summary: JSON.parse(r.summary_json || '{}'),
    actorId: r.actor_id,
    createdAtMs: r.created_at_ms,
  }));
}

/** Idempotent bulk CSV/Excel commit into canonical Products or Customer/Supplier tables. */
export async function commitOwnerBulkImport(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const importKind = payload?.importKind;
  const operationId = clean(payload?.operationId, 64);
  const fileName = clean(payload?.fileName ?? 'import.csv', 160);
  const rows = payload?.rows;

  if (!['products', 'parties'].includes(importKind) || !OP_RE.test(operationId || '') ||
      fileName === null || !Array.isArray(rows) || rows.length === 0 || rows.length > 200) {
    return { status: 'invalid', message: 'Valid importKind, operationId (UUIDv4), and 1–200 rows are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const gateCheck = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
  if (gateCheck?.allowed !== 1) return { status: 'denied' };

  const existingBatch = await auth.db.prepare(
    'SELECT batch_id, import_kind, total_rows, imported_rows, skipped_rows, error_rows, summary_json FROM owner_import_batches WHERE operation_id = ? LIMIT 1',
  ).bind(operationId).first();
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
  const createdIds = [];
  const errors = [];

  for (let i = 0; i < rows.length; i += 1) {
    const checked = importKind === 'products'
      ? normalizeProductRow(rows[i], i)
      : normalizePartyRow(rows[i], i);
    if (!checked.valid) {
      errorRows += 1;
      errors.push({ rowNumber: checked.rowNumber, error: checked.error });
      continue;
    }

    let res;
    if (importKind === 'products') {
      res = await createOwnerProduct(scope, {
        token,
        ownerSubject,
        input: { ...checked.normalized, operationId: crypto.randomUUID() },
      });
    } else if (checked.normalized.role === 'Supplier') {
      res = await createOwnerSupplier(scope, {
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
      });
    } else {
      res = await createOwnerCustomer(scope, {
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
      });
    }

    if (res?.status === 'denied') return { status: 'denied' };
    if (res?.status === 'created' || res?.status === 'replayed') {
      importedRows += 1;
      createdIds.push(res.id || res.supplierId || res.customerId || '');
    } else if (res?.status === 'conflict') {
      skippedRows += 1;
    } else {
      errorRows += 1;
      errors.push({ rowNumber: checked.rowNumber, error: res?.message || res?.status || 'import_failed' });
    }
  }

  const batchId = nextOwnerRecordId('IMP-', nowMs);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const summary = { createdIds: createdIds.filter(Boolean), errors: errors.slice(0, 50) };

  try {
    await auth.db.prepare(`
      INSERT INTO owner_import_batches(
        batch_id, operation_id, import_kind, file_name, total_rows,
        imported_rows, skipped_rows, error_rows, summary_json, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}
    `).bind(
      batchId, operationId, importKind, fileName, rows.length,
      importedRows, skippedRows, errorRows, JSON.stringify(summary), actorId, nowMs,
      ...auth.bindings,
    ).run();
  } catch (err) {
    if (/UNIQUE constraint failed.*operation_id/i.test(String(err?.message || ''))) {
      const winner = await auth.db.prepare(
        'SELECT batch_id, import_kind, total_rows, imported_rows, skipped_rows, error_rows, summary_json FROM owner_import_batches WHERE operation_id = ? LIMIT 1',
      ).bind(operationId).first();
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

export async function readOwnerPurchaseDrafts(db, { includeDeleted = false, limit = 100 } = {}) {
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

  const res = await db.prepare(sql).bind(safeLimit).all();
  return (res?.results || []).map(r => ({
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

export async function saveOwnerPurchaseDraft(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const draftId = clean(payload?.draftId ?? '', 36) || nextOwnerRecordId('PDR-', nowMs);
  const supplierId = clean(payload?.supplierId ?? '', 36);
  const supplierName = clean(payload?.supplierName ?? '', 120);
  const purchaseDate = clean(payload?.purchaseDate ?? '', 10);
  const paymentMethod = clean(payload?.paymentMethod ?? 'Credit', 20);
  const bankAccountId = clean(payload?.bankAccountId ?? '', 36);
  const notes = clean(payload?.notes ?? '', 500);
  const items = Array.isArray(payload?.items) ? payload.items : null;
  const discountPaisa = Math.round(Number(payload?.discount ?? 0) * 100);
  const paidPaisa = Math.round(Number(payload?.paidAmount ?? 0) * 100);

  if (!items || items.length > 100 || supplierId === null || supplierName === null ||
      (purchaseDate && !DATE_RE.test(purchaseDate)) || !DRAFT_PAYMENT_METHODS.has(paymentMethod) ||
      bankAccountId === null || notes === null ||
      !Number.isSafeInteger(discountPaisa) || discountPaisa < 0 ||
      !Number.isSafeInteger(paidPaisa) || paidPaisa < 0) {
    return { status: 'invalid', message: 'Invalid purchase draft payload.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const itemsJson = JSON.stringify(items);

  const [saved, gate] = await auth.db.batch([
    auth.db.prepare(`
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
    `).bind(
      draftId, supplierId, supplierName, purchaseDate, itemsJson,
      discountPaisa, paidPaisa, paymentMethod, bankAccountId,
      notes, actorId, nowMs, nowMs, ...auth.bindings,
    ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (saved?.results?.length !== 1) return { status: 'conflict', message: 'Draft cannot be modified.' };
  return { status: 'saved', draftId };
}

export async function setOwnerPurchaseDraftStatus(
  scope,
  { token, ownerSubject, draftId, nextStatus, convertedPurchaseRef = '', nowMs = Date.now() } = {},
) {
  const cleanId = clean(draftId, 36);
  const cleanRef = clean(convertedPurchaseRef, 64);
  if (!cleanId || !['Converted', 'Deleted', 'Draft'].includes(nextStatus) || cleanRef === null) {
    return { status: 'invalid', message: 'Valid draftId and status are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_purchase_drafts
      SET status = ?,
          converted_purchase_ref = CASE WHEN ? <> '' THEN ? ELSE converted_purchase_ref END,
          actor_id = ?,
          updated_at_ms = ?
      WHERE draft_id = ? AND status <> 'Converted' AND ${auth.sql}
      RETURNING draft_id, status
    `).bind(nextStatus, cleanRef, cleanRef, actorId, nowMs, cleanId, ...auth.bindings),
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_purchase_drafts WHERE draft_id = ?) AS draft_exists
    `).bind(...auth.bindings, cleanId),
  ]);

  const gateRow = gate?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (upd?.results?.length !== 1) {
    if (gateRow?.draft_exists === 1) {
      return { status: 'conflict', message: 'Converted purchase drafts cannot be modified.' };
    }
    return { status: 'not-found', message: 'Purchase draft not found.' };
  }
  return { status: 'updated', draftId: cleanId, draftStatus: nextStatus };
}
