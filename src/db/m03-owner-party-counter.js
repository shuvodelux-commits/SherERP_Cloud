/**
 * M03/M08 Owner Customers, Suppliers, Counter & Party Ledgers D1 adapter.
 * Preserves strictly gross non-netting Customer and Supplier balances, exact
 * integer paisa arithmetic, and SQL-time shop_identity + shop_owner_write_grant checks.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';
import { dhakaTodayIso } from './m03-owner-dhaka-date.js';

const CUS_ID = /^CUS-[0-9]{6,}$/;
const SUP_ID = /^SUP-[0-9]{6,}$/;
const INV_ID = /^INV-[0-9]{6,}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

function normalizePaymentMethod(raw) {
  return raw === 'Bank' || raw === 'Mobile Banking' ? 'Bank' : 'Cash';
}

function customerOpeningSql(hasOpenings, alias = 'c') {
  return hasOpenings
    ? `COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=${alias}.customer_id), ${alias}.opening_paisa)`
    : `${alias}.opening_paisa`;
}

function derivedCustomerDueSql({ hasLedger, hasOpenings, alias = 'c' }) {
  if (!hasLedger) {
    return hasOpenings
      ? `COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=${alias}.customer_id), ${alias}.current_due_paisa)`
      : `${alias}.current_due_paisa`;
  }
  return `${customerOpeningSql(hasOpenings, alias)} + COALESCE((
  SELECT SUM(l.debit_paisa - l.credit_paisa)
  FROM owner_customer_ledger l
  WHERE l.customer_id=${alias}.customer_id AND l.status='Active'
), 0)`;
}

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

/**
 * Honors explicit `Require Cash Session = false` in Shop `settings` while
 * preserving strict default-ON behavior when the setting has not been configured.
 */
async function isCashSessionRequired(db) {
  try {
    const row = await db.prepare(
      'SELECT value FROM settings WHERE key = ? LIMIT 1',
    ).bind('Require Cash Session').first();
    if (!row) return true;
    const raw = String(row.value ?? '').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'no') return false;
    return true;
  } catch {
    return true;
  }
}

async function authContext(scope, token) {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

// --- Customers ---

export async function readOwnerCustomerDetail(db, customerId) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) throw new TypeError('Invalid Customer ID');
  if (!await hasTable(db, 'owner_customer_master')) return null;
  const [hasLedger, hasOpenings] = await Promise.all([
    hasTable(db, 'owner_customer_ledger'),
    hasTable(db, 'owner_customer_openings'),
  ]);
  const openExpr = customerOpeningSql(hasOpenings, 'c');
  const dueExpr = derivedCustomerDueSql({ hasLedger, hasOpenings, alias: 'c' });
  const row = await db.prepare(`
    SELECT c.customer_id, p.display_name, p.phone, p.address, c.father_name,
           c.relation_type, c.notes, c.status, c.opening_paisa,
           (${openExpr}) AS effective_opening_paisa,
           (${dueExpr}) AS derived_due_paisa, c.current_due_paisa
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.customer_id=? LIMIT 1
  `).bind(customerId).first();
  if (!row) return null;

  const ledger = hasLedger
    ? ((await db.prepare(`
        SELECT entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
               discount_paisa, payment_method, invoice_id, notes_text
        FROM owner_customer_ledger
        WHERE customer_id=? AND status='Active'
        ORDER BY sequence DESC LIMIT 100
      `).bind(customerId).all())?.results || [])
    : [];

  const effectiveOpeningPaisa = Number.isSafeInteger(row.effective_opening_paisa)
    ? row.effective_opening_paisa
    : (Number.isSafeInteger(row.opening_paisa) ? row.opening_paisa : 0);
  const netDuePaisa = Number.isSafeInteger(row.derived_due_paisa)
    ? row.derived_due_paisa
    : (Number.isSafeInteger(row.current_due_paisa) ? row.current_due_paisa : 0);
  const dueReceivablePaisa = netDuePaisa > 0 ? netDuePaisa : 0;
  const customerCreditPaisa = netDuePaisa < 0 ? -netDuePaisa : 0;

  return {
    customer: {
      'Customer ID': row.customer_id,
      'Customer Name': row.display_name,
      Phone: row.phone || '',
      Address: row.address || '',
      'Father Name': row.father_name || '',
      'Relation Type': row.relation_type || 'Father',
      Notes: row.notes || '',
      'Opening Balance': effectiveOpeningPaisa / 100,
      'Current Due': netDuePaisa / 100,
      'Due Receivable': dueReceivablePaisa / 100,
      'Customer Credit': customerCreditPaisa / 100,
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
      WHERE party_id=(SELECT party_id FROM owner_customer_master WHERE customer_id=?) AND ${auth.sql}
      RETURNING party_id
    `).bind(name, phone, address, customerId, ...auth.bindings),
    auth.db.prepare(`
      UPDATE owner_customer_master SET father_name=?, relation_type=?, notes=?
      WHERE customer_id=? AND ${auth.sql}
      RETURNING customer_id
    `).bind(fatherName, relationType, notes, customerId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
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
  const [hasLedger, hasOpenings] = await Promise.all([
    hasTable(auth.db, 'owner_customer_ledger'),
    hasTable(auth.db, 'owner_customer_openings'),
  ]);
  const zeroBalanceClause = `(${derivedCustomerDueSql({ hasLedger, hasOpenings, alias: 'owner_customer_master' })}) = 0`;

  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_customer_master SET status='Inactive'
      WHERE customer_id=? AND status='Active' AND ${zeroBalanceClause} AND ${auth.sql}
      RETURNING customer_id
    `).bind(customerId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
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
  const normalizedMethod = normalizePaymentMethod(method);
  const cleanBank = normalizedMethod === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
  const cleanInv = cleanText(allocatedInvoiceId ?? '', 40);
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : dhakaTodayIso();
  if (amountPaisa === null || discountPaisa === null || cleanNote === null || cleanBank === null || cleanInv === null) {
    return { status: 'invalid', message: 'Valid positive payment amount is required.' };
  }
  if (normalizedMethod === 'Bank' && !BANK_ID.test(cleanBank)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank customer payment.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const entryId = nextOwnerRecordId('CPY-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const totalCreditPaisa = amountPaisa + discountPaisa;

  const hasOpenings = await hasTable(auth.db, 'owner_customer_openings');
  const requireCashSession = normalizedMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const dueSql = derivedCustomerDueSql({ hasLedger: true, hasOpenings, alias: 'c' });
  const discountGuard = `(? = 0 OR (${dueSql}) >= ?)`;
  const stmts = [];
  if (normalizedMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, c.customer_id, ?, 'Payment', 0, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?
        FROM owner_customer_master c
        WHERE c.customer_id=? AND c.status='Active'
          AND ${discountGuard}
          ${sessionCond}
          AND ${auth.sql}
        RETURNING entry_id
      `).bind(
        entryId, date, totalCreditPaisa, discountPaisa, cleanInv, cleanNote, actorId, now,
        customerId, discountPaisa, totalCreditPaisa, ...auth.bindings
      )
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Customer Payment', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `).bind(
          cashEntryId, date, entryId, amountPaisa,
          'Customer payment ' + customerId, cleanNote, actorId, now,
          ...auth.bindings, entryId
        )
      );
    }
  } else {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, c.customer_id, ?, 'Payment', 0, ?, ?, 'Bank', ?, ?, ?, 'Active', ?, ?
        FROM owner_customer_master c
        WHERE c.customer_id=? AND c.status='Active'
          AND ${discountGuard}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
          AND ${auth.sql}
        RETURNING entry_id
      `).bind(
        entryId, date, totalCreditPaisa, discountPaisa, cleanBank, cleanInv, cleanNote, actorId, now,
        customerId, discountPaisa, totalCreditPaisa, cleanBank, ...auth.bindings
      ),
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Customer Payment', 0, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
      `).bind(
        bankEntryId, cleanBank, date, amountPaisa, entryId,
        'Customer payment ' + customerId, cleanNote, actorId, now,
        ...auth.bindings, entryId
      ),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa + ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(amountPaisa, cleanBank, ...auth.bindings, bankEntryId)
    );
  }
  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active') AS customer_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, customerId, cleanBank)
  );

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before receiving a Cash customer payment.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Customer payment unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.customer_ok === 0) return { status: 'not-found' };
    if (normalizedMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before receiving a Cash customer payment.' };
    }
    if (normalizedMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Discount cannot exceed remaining customer due.' };
  }
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}

export async function refundOwnerCustomerAdvance(scope, {
  token, ownerSubject, customerId, amount, method = 'Cash', bankAccountId = '', note = '', payDate = '',
} = {}) {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) return { status: 'invalid', message: 'Invalid Customer ID.' };
  const amountPaisa = parsePaisa(amount, { allowZero: false });
  const cleanNote = cleanText(note ?? '', 250);
  const normalizedMethod = normalizePaymentMethod(method);
  const cleanBank = normalizedMethod === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : dhakaTodayIso();
  if (amountPaisa === null || cleanNote === null || cleanBank === null) {
    return { status: 'invalid', message: 'Valid positive refund amount is required.' };
  }
  if (normalizedMethod === 'Bank' && !BANK_ID.test(cleanBank)) {
    return { status: 'invalid', message: 'Valid active bank account is required for Bank customer refund.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const entryId = nextOwnerRecordId('CRF-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const hasOpenings = await hasTable(auth.db, 'owner_customer_openings');
  const requireCashSession = normalizedMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const dueSql = derivedCustomerDueSql({ hasLedger: true, hasOpenings, alias: 'c' });
  const creditGuard = `-(${dueSql}) >= ?`;
  const stmts = [];
  if (normalizedMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, c.customer_id, ?, 'Advance Refund', ?, 0, 0, 'Cash', '', '', ?, 'Active', ?, ?
        FROM owner_customer_master c
        WHERE c.customer_id=? AND c.status='Active'
          AND ${creditGuard}
          ${sessionCond}
          AND ${auth.sql}
        RETURNING entry_id
      `).bind(entryId, date, amountPaisa, cleanNote, actorId, now, customerId, amountPaisa, ...auth.bindings)
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Customer Advance Refund', ?, ?, 0, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `).bind(
          cashEntryId, date, entryId, amountPaisa,
          'Customer advance refund ' + customerId, cleanNote, actorId, now,
          ...auth.bindings, entryId
        )
      );
    }
  } else {
    const bankEntryId = nextOwnerRecordId('BKE-', now);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, c.customer_id, ?, 'Advance Refund', ?, 0, 0, 'Bank', ?, '', ?, 'Active', ?, ?
        FROM owner_customer_master c
        WHERE c.customer_id=? AND c.status='Active'
          AND ${creditGuard}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
          AND ${auth.sql}
        RETURNING entry_id
      `).bind(entryId, date, amountPaisa, cleanBank, cleanNote, actorId, now, customerId, amountPaisa, cleanBank, ...auth.bindings),
      auth.db.prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Customer Advance Refund', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
      `).bind(
        bankEntryId, cleanBank, date, amountPaisa, entryId,
        'Customer advance refund ' + customerId, cleanNote, actorId, now,
        ...auth.bindings, entryId
      ),
      auth.db.prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `).bind(amountPaisa, cleanBank, ...auth.bindings, bankEntryId)
    );
  }
  stmts.push(
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active') AS customer_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `).bind(...auth.bindings, customerId, cleanBank)
  );

  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer for advance refund.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before refunding a Cash customer advance.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Customer advance refund unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.customer_ok === 0) return { status: 'not-found' };
    if (normalizedMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before refunding a Cash customer advance.' };
    }
    if (normalizedMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Refund exceeds available Customer Credit.' };
  }
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}

export async function readOwnerCustomerPaymentContext(db, customerId) {
  const detail = await readOwnerCustomerDetail(db, customerId);
  if (!detail) return null;
  return {
    customerId,
    customerName: detail.customer['Customer Name'],
    currentDue: detail.customer['Current Due'],
    dueReceivable: detail.customer['Due Receivable'],
    customerCredit: detail.customer['Customer Credit'],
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
      WHERE party_id=(SELECT party_id FROM owner_supplier_master WHERE supplier_id=?) AND ${auth.sql}
      RETURNING party_id
    `).bind(name, phone, address, supplierId, ...auth.bindings),
    auth.db.prepare(`
      UPDATE owner_supplier_master SET name_key=?, notes=?
      WHERE supplier_id=? AND ${auth.sql}
      RETURNING supplier_id
    `).bind(name.toLowerCase(), notes, supplierId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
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
    auth.db.prepare(`UPDATE owner_supplier_master SET status=? WHERE supplier_id=? AND ${auth.sql} RETURNING supplier_id`)
      .bind(status, supplierId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Supplier status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', supplierId, itemStatus: status };
}

// --- Counter ---

const COUNTER_EXPENSE_PAYMENT_METHODS = Object.freeze(['Cash', 'Bank', 'Mobile Banking']);

export async function readOwnerCounterBootstrap(db) {
  const [bankAccounts, expenseCategories, expensePayees, customers, suppliers] = await Promise.all([
    (async () => (await hasTable(db, 'owner_bank_accounts'))
      ? ((await db.prepare(`SELECT account_id, account_name, bank_name, account_type, current_balance_paisa FROM owner_bank_accounts WHERE status='Active' ORDER BY sequence ASC LIMIT 200`).all())?.results || [])
          .map(b => ({
            id: b.account_id,
            name: b.account_name,
            bankName: b.bank_name || '',
            type: b.account_type === 'MFS' ? 'Mobile Banking' : (b.account_type || 'Bank'),
            currentBalance: Number.isSafeInteger(b.current_balance_paisa) ? b.current_balance_paisa / 100 : 0,
          }))
      : [])(),
    (async () => (await hasTable(db, 'expense_categories'))
      ? ((await db.prepare(`SELECT category_id, category_name FROM expense_categories WHERE status='Active' ORDER BY row_id ASC LIMIT 200`).all())?.results || [])
          .map(c => ({ id: c.category_id, name: c.category_name }))
      : [])(),
    (async () => (await hasTable(db, 'owner_expense_payees'))
      ? ((await db.prepare(`SELECT payee_id, payee_name FROM owner_expense_payees WHERE status='Active' ORDER BY sequence ASC LIMIT 200`).all())?.results || [])
          .map(p => ({ id: p.payee_id, name: p.payee_name }))
      : [])(),
    readOwnerCounterCustomers(db),
    readOwnerCounterSuppliers(db),
  ]);
  return {
    capabilities: {
      customerReceive: true,
      customerAdd: true,
      supplierPay: true,
      supplierAdd: true,
      expenseAdd: true,
      bankTransfer: true,
      settlementDiscount: true,
    },
    customers,
    suppliers,
    currencySymbol: '৳',
    businessDate: dhakaTodayIso(),
    bankAccounts,
    paymentAccounts: bankAccounts,
    transferAccounts: bankAccounts,
    expenseCategories,
    expensePayees,
    expensePaymentMethods: [...COUNTER_EXPENSE_PAYMENT_METHODS],
  };
}

export async function readOwnerCounterCustomers(db) {
  if (!await hasTable(db, 'owner_customer_master')) return [];
  const [hasLedger, hasOpenings] = await Promise.all([
    hasTable(db, 'owner_customer_ledger'),
    hasTable(db, 'owner_customer_openings'),
  ]);
  const dueExpr = derivedCustomerDueSql({ hasLedger, hasOpenings, alias: 'c' });
  const res = await db.prepare(`
    SELECT c.customer_id, p.display_name, p.phone,
           (${dueExpr}) AS derived_due_paisa, c.current_due_paisa
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.status='Active' ORDER BY c.customer_id LIMIT 1000
  `).all();
  return (res?.results || []).map(r => {
    const netDuePaisa = Number.isSafeInteger(r.derived_due_paisa)
      ? r.derived_due_paisa
      : (Number.isSafeInteger(r.current_due_paisa) ? r.current_due_paisa : 0);
    return {
      id: r.customer_id,
      name: r.display_name,
      phone: r.phone || '',
      due: netDuePaisa / 100,
      currentDue: netDuePaisa / 100,
      dueReceivable: (netDuePaisa > 0 ? netDuePaisa : 0) / 100,
      customerCredit: (netDuePaisa < 0 ? -netDuePaisa : 0) / 100,
    };
  });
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
    id: r.supplier_id,
    name: r.display_name,
    phone: r.phone || '',
    payable: r.current_due_paisa / 100,
    currentDue: r.current_due_paisa / 100,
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
  const [hasMvpLedger, hasMvpPay, hasPRet, hasV2Pur, hasV2Pay] = await Promise.all([
    hasTable(db, 'owner_mvp_supplier_ledger'),
    hasTable(db, 'owner_mvp_supplier_cash_payment_receipts'),
    hasTable(db, 'owner_purchase_returns'),
    hasTable(db, 'owner_v2_purchases'),
    hasTable(db, 'owner_v2_supplier_payments'),
  ]);
  const [purRows, mvpPayRows, pRetRows, v2PurRows, v2PayRows] = await Promise.all([
    hasMvpLedger
      ? ((await db.prepare(`
          SELECT l.purchase_sequence, l.debit_paisa, l.credit_paisa, l.entry_type, r.purchase_date, r.created_at_ms
          FROM owner_mvp_supplier_ledger l
          JOIN owner_mvp_purchase_receipts r ON r.sequence=l.purchase_sequence
          WHERE l.supplier_id=? ORDER BY l.purchase_sequence DESC LIMIT ?
        `).bind(partyId, limit).all())?.results || [])
      : [],
    hasMvpPay
      ? ((await db.prepare(`
          SELECT sequence, paid_date, paid_paisa, note_text, created_at_ms
          FROM owner_mvp_supplier_cash_payment_receipts
          WHERE supplier_id=? ORDER BY sequence DESC LIMIT ?
        `).bind(partyId, limit).all())?.results || [])
      : [],
    hasPRet
      ? ((await db.prepare(`
          SELECT return_id, return_date, total_paisa, reason_text, created_at_ms
          FROM owner_purchase_returns
          WHERE supplier_id=? AND status='Active' AND refund_method='Supplier Credit'
          ORDER BY sequence DESC LIMIT ?
        `).bind(partyId, limit).all())?.results || [])
      : [],
    hasV2Pur
      ? ((await db.prepare(`
          SELECT purchase_id, purchase_date, total_paisa, paid_paisa, payment_method, notes_text, created_at_ms
          FROM owner_v2_purchases
          WHERE supplier_id=? AND status='Posted'
          ORDER BY sequence DESC LIMIT ?
        `).bind(partyId, limit).all())?.results || [])
      : [],
    hasV2Pay
      ? ((await db.prepare(`
          SELECT payment_id, paid_date, amount_paisa, discount_paisa, payment_method, notes_text, created_at_ms
          FROM owner_v2_supplier_payments
          WHERE supplier_id=? AND status='Posted'
          ORDER BY sequence DESC LIMIT ?
        `).bind(partyId, limit).all())?.results || [])
      : [],
  ]);
  const combined = [
    ...purRows.map(r => ({
      Date: r.purchase_date,
      Type: r.entry_type || 'Purchase',
      Reference: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
      Debit: r.debit_paisa / 100,
      Credit: r.credit_paisa / 100,
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...mvpPayRows.map(r => ({
      Date: r.paid_date,
      Type: 'Supplier Payment',
      Reference: 'SPY-' + String(r.sequence).padStart(6, '0'),
      Debit: 0,
      Credit: Number(r.paid_paisa || 0) / 100,
      Notes: r.note_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...pRetRows.map(r => ({
      Date: r.return_date,
      Type: 'Purchase Return',
      Reference: r.return_id,
      Debit: 0,
      Credit: Number(r.total_paisa || 0) / 100,
      Notes: r.reason_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...v2PurRows.map(r => ({
      Date: r.purchase_date,
      Type: 'Purchase',
      Reference: r.purchase_id,
      Debit: Number(r.total_paisa || 0) / 100,
      Credit: Number(r.paid_paisa || 0) / 100,
      Notes: r.notes_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...v2PayRows.map(r => ({
      Date: r.paid_date,
      Type: 'Supplier Payment',
      Reference: r.payment_id,
      Debit: 0,
      Credit: (Number(r.amount_paisa || 0) + Number(r.discount_paisa || 0)) / 100,
      Notes: r.notes_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
  ];
  combined.sort((a, b) => (b.Date === a.Date ? b._sortMs - a._sortMs : String(b.Date || '').localeCompare(String(a.Date || ''))));
  const hasMore = combined.length > limit;
  const rows = combined.slice(0, limit).map(({ _sortMs, ...rest }) => rest);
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
    hasMore,
  };
}

export async function readOwnerSupplierLedgerStatement(db, { partyId, from = null, to = null } = {}) {
  const page = await readOwnerSupplierLedgerPage(db, { partyId, pageSize: 200 });
  if (!page) return null;
  const rows = page.rows.filter(r => (!from || r.Date >= from) && (!to || r.Date <= to));
  return { party: page.party, from: from || '', to: to || '', rows, closingBalance: page.party['Current Due'] };
}
