/**
 * M03/M08 Owner Customers, Suppliers, Counter & Party Ledgers D1 adapter.
 * Preserves strictly gross non-netting Customer and Supplier balances, exact
 * integer paisa arithmetic, and SQL-time shop_identity + shop_owner_write_grant checks.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

const CUS_ID = /^CUS-[0-9]{6,}$/;
const SUP_ID = /^SUP-[0-9]{6,}$/;
const INV_ID = /^INV-[0-9]{6,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value, max = 180) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function parsePaisa(value, { allowZero = false } = {}) {
  const s = String(value ?? '0').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  if (!Number.isSafeInteger(p)) return null;
  if (!allowZero && p <= 0) return null;
  return p;
}

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

async function authContext(scope, token) {
  if (typeof scope?.shopDb?.batch !== 'function') return null;
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  return {
    db: scope.shopDb,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, digest],
  };
}

// --- Customers ---

export async function readOwnerCustomerDetail(db, customerId) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) throw new TypeError('Invalid Customer ID');
  if (!await hasTable(db, 'owner_customer_master')) return null;
  const row = await db.prepare(`
    SELECT c.customer_id, p.display_name, p.phone, p.address, c.father_name,
           c.relation_type, c.notes, c.status, c.opening_paisa, c.current_due_paisa
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.customer_id=? LIMIT 1
  `).bind(customerId).first();
  if (!row) return null;

  const ledger = (await hasTable(db, 'owner_customer_ledger'))
    ? ((await db.prepare(`
        SELECT entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
               discount_paisa, payment_method, invoice_id, notes_text
        FROM owner_customer_ledger
        WHERE customer_id=? AND status='Active'
        ORDER BY sequence DESC LIMIT 100
      `).bind(customerId).all())?.results || [])
    : [];

  return {
    customer: {
      'Customer ID': row.customer_id,
      'Customer Name': row.display_name,
      Phone: row.phone || '',
      Address: row.address || '',
      'Father Name': row.father_name || '',
      'Relation Type': row.relation_type || 'Father',
      Notes: row.notes || '',
      'Opening Balance': row.opening_paisa / 100,
      'Current Due': row.current_due_paisa / 100,
      Status: row.status,
    },
    ledger: ledger.map(e => ({
      EntryId: e.entry_id,
      Date: e.entry_date,
      Type: e.entry_type,
      Debit: e.debit_paisa / 100,
      Credit: e.credit_paisa / 100,
      Discount: e.discount_paisa / 100,
      PaymentMethod: e.payment_method,
      Reference: e.invoice_id,
      Notes: e.notes_text,
    })),
  };
}

export async function updateOwnerCustomer(scope, { token, customerId, payload } = {}) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) return { status: 'invalid', message: 'Invalid Customer ID.' };
  const name = cleanText(payload?.name ?? payload?.['Customer Name'], 120);
  const phone = cleanText(payload?.phone ?? payload?.Phone ?? '', 40);
  const address = cleanText(payload?.address ?? payload?.Address ?? '', 250);
  const fatherName = cleanText(payload?.fatherName ?? payload?.['Father Name'] ?? '', 180);
  const relationType = ['Father', 'Husband'].includes(payload?.relationType) ? payload.relationType : 'Father';
  const notes = cleanText(payload?.notes ?? payload?.Notes ?? '', 500);
  if (!name || phone === null || address === null || fatherName === null || notes === null) {
    return { status: 'invalid', message: 'Valid Customer name and fields are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [updP, updC, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE parties SET display_name=?, phone=?, address=?
      WHERE party_id=(SELECT party_id FROM owner_customer_master WHERE customer_id=?) AND ${AUTH}
      RETURNING party_id
    `).bind(name, phone, address, customerId, ...auth.bindings),
    auth.db.prepare(`
      UPDATE owner_customer_master SET father_name=?, relation_type=?, notes=?
      WHERE customer_id=? AND ${AUTH}
      RETURNING customer_id
    `).bind(fatherName, relationType, notes, customerId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!updP?.success || !updC?.success || !gate?.success) throw new Error('Customer update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!updC.results?.length) return { status: 'not-found' };
  return { status: 'updated', customerId };
}

export async function deleteOwnerCustomer(scope, { token, customerId } = {}) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) return { status: 'invalid', message: 'Invalid Customer ID.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_customer_master SET status='Inactive'
      WHERE customer_id=? AND current_due_paisa=0 AND status='Active' AND ${AUTH}
      RETURNING customer_id
    `).bind(customerId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Customer delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'conflict', message: 'Customer not found, already inactive, or has non-zero balance.' };
  return { status: 'deleted', customerId };
}

export async function receiveOwnerCustomerPayment(scope, {
  token, ownerSubject, customerId, amount, method = 'Cash', bankAccountId = '',
  note = '', payDate = '', discountAmount = 0, allocatedInvoiceId = '',
} = {}) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) return { status: 'invalid', message: 'Invalid Customer ID.' };
  const amountPaisa = parsePaisa(amount, { allowZero: false });
  const discountPaisa = parsePaisa(discountAmount ?? 0, { allowZero: true });
  const cleanNote = cleanText(note ?? '', 250);
  const cleanBank = method === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
  const cleanInv = cleanText(allocatedInvoiceId ?? '', 40);
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : new Date().toISOString().slice(0, 10);
  if (amountPaisa === null || discountPaisa === null || cleanNote === null || cleanBank === null || cleanInv === null) {
    return { status: 'invalid', message: 'Valid positive payment amount is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const entryId = nextOwnerRecordId('CPY-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const totalCreditPaisa = amountPaisa + discountPaisa;

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, 'Payment', 0, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active')
      RETURNING entry_id
    `).bind(entryId, customerId, date, totalCreditPaisa, discountPaisa, method === 'Bank' ? 'Bank' : 'Cash', cleanBank, cleanInv, cleanNote, actorId, now, ...auth.bindings, customerId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Customer payment unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}

export async function refundOwnerCustomerAdvance(scope, {
  token, ownerSubject, customerId, amount, method = 'Cash', bankAccountId = '', note = '', payDate = '',
} = {}) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) return { status: 'invalid', message: 'Invalid Customer ID.' };
  const amountPaisa = parsePaisa(amount, { allowZero: false });
  const cleanNote = cleanText(note ?? '', 250);
  const cleanBank = method === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : new Date().toISOString().slice(0, 10);
  if (amountPaisa === null || cleanNote === null || cleanBank === null) {
    return { status: 'invalid', message: 'Valid positive refund amount is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const entryId = nextOwnerRecordId('CRF-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, 'Advance Refund', ?, 0, 0, ?, ?, '', ?, 'Active', ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active')
      RETURNING entry_id
    `).bind(entryId, customerId, date, amountPaisa, method === 'Bank' ? 'Bank' : 'Cash', cleanBank, cleanNote, actorId, now, ...auth.bindings, customerId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Customer advance refund unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}

export async function readOwnerCustomerPaymentContext(db, customerId) {
  const detail = await readOwnerCustomerDetail(db, customerId);
  if (!detail) return null;
  return {
    customerId,
    customerName: detail.customer['Customer Name'],
    currentDue: detail.customer['Current Due'],
    unpaidInvoices: [],
  };
}

export async function readOwnerInvoicePaymentContext(db, invoiceId) {
  if (typeof invoiceId !== 'string' || !INV_ID.test(invoiceId)) throw new TypeError('Invalid Invoice ID');
  const seq = Number(invoiceId.slice(4));
  if (!await hasTable(db, 'owner_mvp_sale_receipts')) return null;
  const row = await db.prepare(`
    SELECT sequence, subtotal_paisa, customer_name, customer_phone
    FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1
  `).bind(seq).first();
  if (!row) return null;
  return {
    invoiceId,
    customerName: row.customer_name || 'Walk-in',
    customerPhone: row.customer_phone || '',
    grandTotal: row.subtotal_paisa / 100,
    paidAmount: row.subtotal_paisa / 100,
    dueAmount: 0,
  };
}

// --- Suppliers (remaining 2 master edits) ---

export async function updateOwnerSupplier(scope, { token, supplierId, payload } = {}) {
  if (typeof supplierId !== 'string' || !SUP_ID.test(supplierId)) return { status: 'invalid', message: 'Invalid Supplier ID.' };
  const name = cleanText(payload?.name ?? payload?.['Supplier Name'], 120);
  const phone = cleanText(payload?.phone ?? payload?.Phone ?? '', 40);
  const address = cleanText(payload?.address ?? payload?.Address ?? '', 250);
  const notes = cleanText(payload?.notes ?? payload?.Notes ?? '', 500);
  if (!name || phone === null || address === null || notes === null) {
    return { status: 'invalid', message: 'Valid Supplier name and fields are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [updP, updS, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE parties SET display_name=?, phone=?, address=?
      WHERE party_id=(SELECT party_id FROM owner_supplier_master WHERE supplier_id=?) AND ${AUTH}
      RETURNING party_id
    `).bind(name, phone, address, supplierId, ...auth.bindings),
    auth.db.prepare(`
      UPDATE owner_supplier_master SET name_key=?, notes=?
      WHERE supplier_id=? AND ${AUTH}
      RETURNING supplier_id
    `).bind(name.toLowerCase(), notes, supplierId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!updP?.success || !updS?.success || !gate?.success) throw new Error('Supplier update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!updS.results?.length) return { status: 'not-found' };
  return { status: 'updated', supplierId };
}

export async function setOwnerSupplierStatus(scope, { token, supplierId, status } = {}) {
  if (typeof supplierId !== 'string' || !SUP_ID.test(supplierId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid Supplier ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_supplier_master SET status=? WHERE supplier_id=? AND ${AUTH} RETURNING supplier_id`)
      .bind(status, supplierId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Supplier status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', supplierId, itemStatus: status };
}

// --- Counter ---

export async function readOwnerCounterBootstrap(db) {
  const bankAccounts = (await hasTable(db, 'owner_bank_accounts'))
    ? ((await db.prepare(`SELECT account_id, account_name FROM owner_bank_accounts WHERE status='Active' ORDER BY sequence ASC LIMIT 200`).all())?.results || [])
        .map(b => ({ id: b.account_id, name: b.account_name }))
    : [];
  const expenseCategories = (await hasTable(db, 'expense_categories'))
    ? ((await db.prepare(`SELECT category_id, category_name FROM expense_categories WHERE status='Active' ORDER BY row_id ASC LIMIT 200`).all())?.results || [])
        .map(c => ({ id: c.category_id, name: c.category_name }))
    : [];
  const expensePayees = (await hasTable(db, 'owner_expense_payees'))
    ? ((await db.prepare(`SELECT payee_id, payee_name FROM owner_expense_payees WHERE status='Active' ORDER BY sequence ASC LIMIT 200`).all())?.results || [])
        .map(p => ({ id: p.payee_id, name: p.payee_name }))
    : [];
  return { currencySymbol: '৳', bankAccounts, expenseCategories, expensePayees };
}

export async function readOwnerCounterCustomers(db) {
  if (!await hasTable(db, 'owner_customer_master')) return [];
  const res = await db.prepare(`
    SELECT c.customer_id, p.display_name, p.phone, c.current_due_paisa
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.status='Active' ORDER BY c.customer_id LIMIT 1000
  `).all();
  return (res?.results || []).map(r => ({
    id: r.customer_id, name: r.display_name, phone: r.phone || '', currentDue: r.current_due_paisa / 100,
  }));
}

export async function readOwnerCounterSuppliers(db) {
  if (!await hasTable(db, 'owner_supplier_master')) return [];
  const res = await db.prepare(`
    SELECT s.supplier_id, p.display_name, p.phone, s.current_due_paisa
    FROM owner_supplier_master s
    JOIN parties p ON p.party_id=s.party_id
    WHERE s.status='Active' ORDER BY s.supplier_id LIMIT 1000
  `).all();
  return (res?.results || []).map(r => ({
    id: r.supplier_id, name: r.display_name, phone: r.phone || '', currentDue: r.current_due_paisa / 100,
  }));
}

// --- Party Ledgers (Customer & Supplier Workspace / Page / Statement) ---

export async function readOwnerCustomerLedgerPage(db, { partyId, pageSize = 50 } = {}) {
  const detail = await readOwnerCustomerDetail(db, partyId);
  if (!detail) return null;
  const limit = Math.min(Math.max(1, Number(pageSize) || 50), 200);
  const rows = detail.ledger.slice(0, limit);
  return { party: detail.customer, rows, nextCursor: null, hasMore: detail.ledger.length > limit };
}

export async function readOwnerCustomerLedgerStatement(db, { partyId, from = null, to = null } = {}) {
  const detail = await readOwnerCustomerDetail(db, partyId);
  if (!detail) return null;
  const rows = detail.ledger.filter(r => (!from || r.Date >= from) && (!to || r.Date <= to));
  return { party: detail.customer, from: from || '', to: to || '', rows, closingBalance: detail.customer['Current Due'] };
}

export async function readOwnerSupplierLedgerPage(db, { partyId, pageSize = 50 } = {}) {
  if (typeof partyId !== 'string' || !SUP_ID.test(partyId)) throw new TypeError('Invalid Supplier ID');
  if (!await hasTable(db, 'owner_supplier_master')) return null;
  const sup = await db.prepare(`
    SELECT s.supplier_id, p.display_name, p.phone, p.address, s.current_due_paisa, s.status
    FROM owner_supplier_master s
    JOIN parties p ON p.party_id=s.party_id
    WHERE s.supplier_id=? LIMIT 1
  `).bind(partyId).first();
  if (!sup) return null;
  const limit = Math.min(Math.max(1, Number(pageSize) || 50), 200);
  const purRows = (await hasTable(db, 'owner_mvp_supplier_ledger'))
    ? ((await db.prepare(`
        SELECT l.purchase_sequence, l.debit_paisa, l.credit_paisa, l.entry_type, r.purchase_date
        FROM owner_mvp_supplier_ledger l
        JOIN owner_mvp_purchase_receipts r ON r.sequence=l.purchase_sequence
        WHERE l.supplier_id=? ORDER BY l.purchase_sequence DESC LIMIT ?
      `).bind(partyId, limit).all())?.results || [])
    : [];
  const rows = purRows.map(r => ({
    Date: r.purchase_date,
    Type: r.entry_type || 'Purchase',
    Reference: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
    Debit: r.debit_paisa / 100,
    Credit: r.credit_paisa / 100,
  }));
  return {
    party: {
      'Supplier ID': sup.supplier_id,
      'Supplier Name': sup.display_name,
      Phone: sup.phone || '',
      Address: sup.address || '',
      'Current Due': sup.current_due_paisa / 100,
      Status: sup.status,
    },
    rows,
    nextCursor: null,
    hasMore: false,
  };
}

export async function readOwnerSupplierLedgerStatement(db, { partyId, from = null, to = null } = {}) {
  const page = await readOwnerSupplierLedgerPage(db, { partyId, pageSize: 200 });
  if (!page) return null;
  const rows = page.rows.filter(r => (!from || r.Date >= from) && (!to || r.Date <= to));
  return { party: page.party, from: from || '', to: to || '', rows, closingBalance: page.party['Current Due'] };
}
