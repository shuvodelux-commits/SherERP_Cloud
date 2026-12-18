/**
 * M03/M05/M07: Owner Warranty Cases & Serial/IMEI Unit Tracking D1 Adapter.
 * All mutations enforce SQL-time `shop_identity` + `shop_owner_write_grant` authority.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

const SERIAL_STATUSES = new Set(['In Stock', 'Sold', 'Under Warranty', 'Replaced', 'Returned', 'Defective']);
const WARRANTY_STATUSES = new Set(['Received', 'Diagnosing', 'Sent to Supplier', 'Ready for Pickup', 'Delivered', 'Rejected']);
const WARRANTY_ROUTES = new Set(['In-House Repair', 'Supplier Warranty', 'Direct Replacement']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

function addMonthsToDate(isoDate, months) {
  if (!DATE_RE.test(isoDate) || !Number.isSafeInteger(months) || months <= 0) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
}

export async function readOwnerWarrantyBootstrap(db, { statusFilter = 'ALL', limit = 200 } = {}) {
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 ? limit : 200;
  const filterStatus = WARRANTY_STATUSES.has(statusFilter) ? statusFilter : null;

  const casesRes = filterStatus
    ? await db.prepare(`
        SELECT case_id, received_at_ms, customer_name, customer_phone, invoice_id,
               product_id, product_name, serial_number, issue_text, status, route,
               supplier_name, supplier_ref, expected_date, resolution_notes, actor_id, updated_at_ms
        FROM owner_warranty_cases
        WHERE status = ?
        ORDER BY received_at_ms DESC LIMIT ?
      `).bind(filterStatus, safeLimit).all()
    : await db.prepare(`
        SELECT case_id, received_at_ms, customer_name, customer_phone, invoice_id,
               product_id, product_name, serial_number, issue_text, status, route,
               supplier_name, supplier_ref, expected_date, resolution_notes, actor_id, updated_at_ms
        FROM owner_warranty_cases
        ORDER BY received_at_ms DESC LIMIT ?
      `).bind(safeLimit).all();

  const serialsRes = await db.prepare(`
    SELECT s.serial_id, s.product_id, p.product_name, s.serial_number, s.imei_number,
           s.status, s.purchase_ref, s.sale_invoice_id, s.customer_name, s.customer_phone,
           s.warranty_months, s.warranty_expires_on, s.notes_text, s.created_at_ms, s.updated_at_ms
    FROM owner_product_serials s
    LEFT JOIN products p ON p.product_id = s.product_id
    ORDER BY s.updated_at_ms DESC LIMIT ?
  `).bind(safeLimit).all();

  const cases = (casesRes?.results || []).map(r => ({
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

  const serials = (serialsRes?.results || []).map(r => ({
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
      openCases: cases.filter(c => c.status !== 'Delivered' && c.status !== 'Rejected').length,
      totalSerials: serials.length,
      inStockSerials: serials.filter(s => s.status === 'In Stock').length,
      underWarrantySerials: serials.filter(s => s.status === 'Under Warranty').length,
    },
  };
}

export async function registerOwnerProductSerials(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const productId = clean(payload?.productId, 36);
  const purchaseRef = clean(payload?.purchaseRef ?? '', 64);
  const notes = clean(payload?.notes ?? '', 500);
  const warrantyMonths = Number.isSafeInteger(Number(payload?.warrantyMonths ?? 0))
    ? Number(payload?.warrantyMonths ?? 0)
    : -1;
  const rawItems = Array.isArray(payload?.entries)
    ? payload.entries
    : (payload?.serialNumber ? [{ serialNumber: payload.serialNumber, imeiNumber: payload.imeiNumber }] : []);

  if (!productId || purchaseRef === null || notes === null ||
      warrantyMonths < 0 || warrantyMonths > 120 ||
      rawItems.length === 0 || rawItems.length > 50) {
    return { status: 'invalid', message: 'Provide productId and 1–50 valid serial/IMEI entries.' };
  }

  const parsed = [];
  const seenSerials = new Set();
  for (const item of rawItems) {
    const serialNumber = clean(item?.serialNumber, 120);
    const imeiNumber = clean(item?.imeiNumber ?? '', 64);
    if (!serialNumber || serialNumber.length < 2 || imeiNumber === null) {
      return { status: 'invalid', message: 'Each entry requires a valid serialNumber (2–120 chars).' };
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
  const stmts = parsed.map((entry, idx) => {
    const serialId = nextOwnerRecordId('SRL-', nowMs + idx);
    return auth.db.prepare(`
      INSERT INTO owner_product_serials(
        serial_id, product_id, serial_number, imei_number, status,
        purchase_ref, warranty_months, notes_text, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, p.product_id, ?, ?, 'In Stock', ?, ?, ?, ?, ?, ?
      FROM products p
      WHERE p.product_id = ? AND p.is_deleted = 0 AND ${auth.sql}
      RETURNING serial_id, serial_number
    `).bind(
      serialId, entry.serialNumber, entry.imeiNumber, purchaseRef,
      warrantyMonths, notes, actorId, nowMs, nowMs, productId, ...auth.bindings,
    );
  });
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch(stmts);
    const gate = results.at(-1);
    if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    const created = results.slice(0, -1).flatMap(r => r?.results || []);
    if (created.length === 0) {
      return { status: 'not-found', message: 'Product not found.' };
    }
    return { status: 'created', count: created.length, serials: created };
  } catch (err) {
    if (/UNIQUE constraint failed/i.test(String(err?.message || ''))) {
      return { status: 'conflict', message: 'One or more serial numbers are already registered.' };
    }
    throw err;
  }
}

export async function updateOwnerSerialStatus(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const serialNumber = clean(payload?.serialNumber, 120);
  const status = clean(payload?.status, 40);
  const saleInvoiceId = clean(payload?.saleInvoiceId ?? '', 64);
  const customerName = clean(payload?.customerName ?? '', 120);
  const customerPhone = clean(payload?.customerPhone ?? '', 40);
  const saleDate = clean(payload?.saleDate ?? '', 10);
  const notes = clean(payload?.notes ?? '', 500);
  const warrantyMonths = payload?.warrantyMonths !== undefined ? Number(payload.warrantyMonths) : null;

  if (!serialNumber || !SERIAL_STATUSES.has(status) ||
      saleInvoiceId === null || customerName === null || customerPhone === null ||
      notes === null || (saleDate && !DATE_RE.test(saleDate)) ||
      (warrantyMonths !== null && (!Number.isSafeInteger(warrantyMonths) || warrantyMonths < 0 || warrantyMonths > 120))) {
    return { status: 'invalid', message: 'Valid serialNumber and status are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db.prepare(
    'SELECT serial_id, warranty_months, warranty_expires_on FROM owner_product_serials WHERE serial_number = ? LIMIT 1',
  ).bind(serialNumber).first();

  const effectiveMonths = warrantyMonths !== null ? warrantyMonths : (existing?.warranty_months ?? 0);
  const effectiveExpires = (status === 'Sold' && saleDate && effectiveMonths > 0)
    ? addMonthsToDate(saleDate, effectiveMonths)
    : (existing?.warranty_expires_on || '');

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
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
    `).bind(
      status,
      saleInvoiceId, saleInvoiceId,
      customerName, customerName,
      customerPhone, customerPhone,
      effectiveMonths, effectiveExpires,
      notes, notes,
      actorId, nowMs,
      serialNumber, ...auth.bindings,
    ),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);

  if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd?.results?.length) return { status: 'not-found', message: 'Serial/IMEI record not found.' };
  return { status: 'updated', data: upd.results[0] };
}

export async function createOwnerWarrantyCase(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const customerName = clean(payload?.customer ?? payload?.customerName, 120);
  const customerPhone = clean(payload?.phone ?? payload?.customerPhone ?? '', 40);
  const invoiceId = clean(payload?.invoice ?? payload?.invoiceId ?? '', 64);
  const productId = clean(payload?.productId ?? '', 36);
  const productName = clean(payload?.product ?? payload?.productName, 160);
  const serialNumber = clean(payload?.serial ?? payload?.serialNumber ?? '', 120);
  const issue = clean(payload?.issue ?? payload?.issueText, 500);
  const route = clean(payload?.route ?? 'In-House Repair', 40);
  const supplierName = clean(payload?.supplier ?? payload?.supplierName ?? '', 120);
  const supplierRef = clean(payload?.supplierRef ?? '', 80);
  const expectedDate = clean(payload?.expectedDate ?? '', 10);

  if (!customerName || !productName || !issue ||
      customerPhone === null || invoiceId === null || productId === null ||
      serialNumber === null || supplierName === null || supplierRef === null ||
      !WARRANTY_ROUTES.has(route) || (expectedDate && !DATE_RE.test(expectedDate))) {
    return { status: 'invalid', message: 'Customer, product, issue, and valid warranty route are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const caseId = nextOwnerRecordId('WRN-', nowMs);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_warranty_cases(
        case_id, received_at_ms, customer_name, customer_phone, invoice_id,
        product_id, product_name, serial_number, issue_text, status, route,
        supplier_name, supplier_ref, expected_date, resolution_notes, actor_id, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', ?, ?, ?, ?, '', ?, ?
      WHERE ${auth.sql}
      RETURNING case_id
    `).bind(
      caseId, nowMs, customerName, customerPhone, invoiceId,
      productId, productName, serialNumber, issue, route,
      supplierName, supplierRef, expectedDate, actorId, nowMs,
      ...auth.bindings,
    ),
    auth.db.prepare(`
      INSERT INTO owner_warranty_events(case_id, action, from_status, to_status, notes_text, actor_id, created_at_ms)
      SELECT ?, 'CREATE_CASE', '', 'Received', ?, ?, ?
      WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_warranty_cases WHERE case_id = ?)
    `).bind(caseId, issue, actorId, nowMs, ...auth.bindings, caseId),
  ];

  if (serialNumber) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_product_serials
        SET status = 'Under Warranty', actor_id = ?, updated_at_ms = ?
        WHERE serial_number = ? AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_warranty_cases WHERE case_id = ?)
      `).bind(actorId, nowMs, serialNumber, ...auth.bindings, caseId),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'unavailable' };
  return { status: 'created', caseId };
}

export async function updateOwnerWarrantyCaseStatus(scope, { token, ownerSubject, payload, nowMs = Date.now() } = {}) {
  const caseId = clean(payload?.caseId ?? payload?.id, 36);
  const nextStatus = clean(payload?.status, 40);
  const route = payload?.route !== undefined ? clean(payload.route, 40) : null;
  const supplierName = payload?.supplier !== undefined ? clean(payload.supplier, 120) : null;
  const supplierRef = payload?.supplierRef !== undefined ? clean(payload.supplierRef, 80) : null;
  const expectedDate = payload?.expectedDate !== undefined ? clean(payload.expectedDate, 10) : null;
  const resolutionNotes = clean(payload?.resolutionNotes ?? payload?.notes ?? '', 500);

  if (!caseId || !WARRANTY_STATUSES.has(nextStatus) ||
      (route !== null && !WARRANTY_ROUTES.has(route)) ||
      (expectedDate !== null && expectedDate !== '' && !DATE_RE.test(expectedDate)) ||
      resolutionNotes === null) {
    return { status: 'invalid', message: 'Valid caseId and warranty status are required.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db.prepare(
    'SELECT case_id, status, route, serial_number, updated_at_ms FROM owner_warranty_cases WHERE case_id = ? LIMIT 1',
  ).bind(caseId).first();
  if (!existing) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found', message: 'Warranty case not found.' } : { status: 'denied' };
  }

  const actorId = 'google:' + String(ownerSubject || 'owner');
  const effectiveNowMs = Math.max(nowMs, Number(existing.updated_at_ms || 0) + 1);
  const updGuard = 'EXISTS(SELECT 1 FROM owner_warranty_cases WHERE case_id = ? AND status = ? AND updated_at_ms = ?)';
  const updGuardBinds = [caseId, nextStatus, effectiveNowMs];

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_warranty_cases
      SET status = ?,
          route = COALESCE(?, route),
          supplier_name = COALESCE(?, supplier_name),
          supplier_ref = COALESCE(?, supplier_ref),
          expected_date = COALESCE(?, expected_date),
          resolution_notes = CASE WHEN ? <> '' THEN ? ELSE resolution_notes END,
          actor_id = ?,
          updated_at_ms = ?
      WHERE case_id = ? AND ${auth.sql}
      RETURNING case_id, status
    `).bind(
      nextStatus, route, supplierName, supplierRef, expectedDate,
      resolutionNotes, resolutionNotes, actorId, effectiveNowMs, caseId, ...auth.bindings,
    ),
    auth.db.prepare(`
      INSERT INTO owner_warranty_events(case_id, action, from_status, to_status, notes_text, actor_id, created_at_ms)
      SELECT ?, 'STATUS_CHANGE', ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND ${updGuard}
    `).bind(caseId, existing.status, nextStatus, resolutionNotes, actorId, effectiveNowMs, ...auth.bindings, ...updGuardBinds),
  ];

  if (existing.serial_number && (nextStatus === 'Delivered' || nextStatus === 'Rejected')) {
    const effectiveRoute = route ?? existing.route;
    const serialNext = (nextStatus === 'Delivered' && effectiveRoute === 'Direct Replacement')
      ? 'Replaced'
      : 'Sold';
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_product_serials
        SET status = ?, actor_id = ?, updated_at_ms = ?
        WHERE serial_number = ? AND ${auth.sql} AND ${updGuard}
      `).bind(serialNext, actorId, effectiveNowMs, existing.serial_number, ...auth.bindings, ...updGuardBinds),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'not-found' };
  return { status: 'updated', caseId, caseStatus: nextStatus };
}
