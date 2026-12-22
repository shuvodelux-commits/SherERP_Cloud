/**
 * M03/M08 Owner DeleteEngine edit/correction & atomic deletion D1 adapter.
 * Enforces SQL-time shop_identity + Owner/Staff write authority, real Cash/Bank/
 * Stock/Balance reversals, immutable MVP receipt guards, Require Cash Session parity,
 * and append-only audit logs.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { FINANCE_TRANSACTION_SPECS } from './m03-owner-expense-finance.js';
import { reverseOwnerBankEntry } from './m03-owner-bank-cash.js';
import { deleteOwnerPurchaseV2, voidOwnerSaleV2, deleteOwnerSupplierPaymentV2 } from './m03-owner-full-transactions-v2.js';
import { deleteOwnerPurchaseReturn } from './m03-owner-returns-edits.js';

export const EDITABLE_KINDS = Object.freeze(new Set([
  'customer-payment',
  'supplier-payment',
  'finance-transaction',
  'vendor-payment',
  'vendor-receipt',
  'vendor-return',
  'vendor-return-received',
  'vendor-issue',
  'vendor-issue-memo',
  'vendor-sourcing',
]));

export const DELETABLE_MODULES = Object.freeze([
  { key: 'sales', label: 'Sales Invoice' },
  { key: 'purchase', label: 'Purchase' },
  { key: 'expense', label: 'Expense' },
  { key: 'suppliers', label: 'Supplier' },
  { key: 'products', label: 'Product' },
  { key: 'customers', label: 'Customer' },
  { key: 'bank', label: 'Bank Transaction' },
  { key: 'finance', label: 'Finance Transaction' },
  { key: 'vendors', label: 'Vendor Transaction' },
]);

export const DELETE_WINDOW_OPTIONS = Object.freeze([
  { key: 'disabled', label: 'Disabled' },
  { key: 'same', label: 'Same Day' },
  { key: '1', label: '1 Day' },
  { key: '3', label: '3 Days' },
  { key: '7', label: '7 Days' },
  { key: '15', label: '15 Days' },
  { key: '30', label: '30 Days' },
  { key: 'unlimited', label: 'Unlimited' },
]);

export const DELETE_MODULE_KEYS = Object.freeze(new Set([
  'sale', 'sales', 'purchase', 'purchase-return', 'purchasereturn',
  'expense', 'expense-payee', 'expensepayee',
  'supplier', 'suppliers', 'product', 'products', 'vendor', 'vendors',
  'bank', 'bank-transaction', 'customer-payment', 'customerpayment',
  'supplier-payment', 'supplierpayment', 'finance', 'finance-transaction',
  'vendor-payment', 'vendor-receipt', 'vendor-return', 'vendor-return-received',
  'vendor-issue', 'vendor-issue-memo', 'vendor-sourcing',
]));

const RECORD_ID_RE = /^[A-Za-z0-9_-]{3,40}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const PRODUCT_ID = /^PRD-[0-9]{6,}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const QTY_RE = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/;
const MICRO = 1_000_000;

function dhakaTodayIso(ms = Date.now()) {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function cleanText(value, max = 250) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function normalizeMethod(raw) {
  return raw === 'Bank' || raw === 'Mobile Banking' ? 'Bank' : 'Cash';
}

function parsePaisa(value, { allowZero = false } = {}) {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  if (!Number.isSafeInteger(p)) return null;
  if (!allowZero && p <= 0) return null;
  return p;
}

function parseMicroQty(value) {
  const s = String(value ?? '').trim();
  if (!QTY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const micro = Number(w) * MICRO + Number(f.padEnd(6, '0'));
  return Number.isSafeInteger(micro) && micro > 0 ? micro : null;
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

function pushCashBookStmt(stmts, auth, { date, sourceModule, sourceId, debitPaisa, creditPaisa, desc, notes, actorId, now, guardSql, guardBinds }) {
  const cshId = nextOwnerRecordId('CSH-', now);
  stmts.push(
    auth.db.prepare(`
      INSERT INTO owner_cash_book(
        entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
        debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
      )
      SELECT ?, NULL, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
      FROM owner_mvp_cash_sessions s
      WHERE s.status='Open' AND ${auth.sql} AND ${guardSql}
      ORDER BY s.sequence DESC LIMIT 1
    `).bind(cshId, date, sourceModule, sourceId, debitPaisa, creditPaisa, desc, notes, actorId, now, ...auth.bindings, ...guardBinds)
  );
}

function pushBankBookStmts(stmts, auth, { bankId, date, entryType, refId, debitPaisa, creditPaisa, desc, notes, actorId, now, guardSql, guardBinds }) {
  const bkeId = nextOwnerRecordId('BKE-', now);
  const balDelta = creditPaisa - debitPaisa;
  stmts.push(
    auth.db.prepare(`
      INSERT INTO owner_bank_book(
        entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
        reference_text, description_text, notes_text, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND ${guardSql}
    `).bind(bkeId, bankId, date, entryType, debitPaisa, creditPaisa, refId, desc, notes, actorId, now, ...auth.bindings, ...guardBinds),
    auth.db.prepare(`
      UPDATE owner_bank_accounts
      SET current_balance_paisa = current_balance_paisa + ?
      WHERE account_id=? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
    `).bind(balDelta, bankId, ...auth.bindings, bkeId)
  );
}

function pushEditMoneyDiff(stmts, auth, {
  hasCashBook, direction, oldMethod, oldBankId, oldAmount, newMethod, newBankId, newAmount,
  date, cashSourceModule, bankEntryType, refId, descPrefix, notes, actorId, now, guardSql, guardBinds,
}) {
  const sameAccount = oldMethod === newMethod && oldBankId === newBankId;
  const emitCash = (dir, amt) => {
    if (!hasCashBook || amt <= 0) return;
    pushCashBookStmt(stmts, auth, {
      date, sourceModule: cashSourceModule, sourceId: refId,
      debitPaisa: dir === 'out' ? amt : 0,
      creditPaisa: dir === 'in' ? amt : 0,
      desc: descPrefix + ' ' + refId, notes, actorId, now, guardSql, guardBinds,
    });
  };
  const emitBank = (bankId, dir, amt) => {
    if (!bankId || amt <= 0) return;
    pushBankBookStmts(stmts, auth, {
      bankId, date, entryType: bankEntryType, refId,
      debitPaisa: dir === 'out' ? amt : 0,
      creditPaisa: dir === 'in' ? amt : 0,
      desc: descPrefix + ' ' + refId, notes, actorId, now, guardSql, guardBinds,
    });
  };
  const reverseDir = direction === 'in' ? 'out' : 'in';

  if (sameAccount) {
    const delta = newAmount - oldAmount;
    if (delta > 0) {
      if (newMethod === 'Cash') emitCash(direction, delta);
      else emitBank(newBankId, direction, delta);
    } else if (delta < 0) {
      if (newMethod === 'Cash') emitCash(reverseDir, -delta);
      else emitBank(newBankId, reverseDir, -delta);
    }
  } else {
    if (oldMethod === 'Cash') emitCash(reverseDir, oldAmount);
    else emitBank(oldBankId, reverseDir, oldAmount);

    if (newMethod === 'Cash') emitCash(direction, newAmount);
    else emitBank(newBankId, direction, newAmount);
  }
}

export function readOwnerDeletableModules() {
  return {
    modules: DELETABLE_MODULES.map(m => ({ ...m })),
    windows: DELETE_WINDOW_OPTIONS.map(w => ({ ...w })),
  };
}

export async function readOwnerDeletedRecords(db, moduleKey = '') {
  if (!await hasTable(db, 'owner_delete_log')) return [];
  const mod = typeof moduleKey === 'string' ? moduleKey.trim().toLowerCase() : '';
  const res = mod
    ? await db.prepare(`
        SELECT delete_id, module_key, record_id, record_date, amount_paisa,
               display_name, reason_text, actor_id, created_at_ms
        FROM owner_delete_log
        WHERE module_key=?
        ORDER BY created_at_ms DESC, sequence DESC LIMIT 500
      `).bind(mod).all()
    : await db.prepare(`
        SELECT delete_id, module_key, record_id, record_date, amount_paisa,
               display_name, reason_text, actor_id, created_at_ms
        FROM owner_delete_log
        ORDER BY created_at_ms DESC, sequence DESC LIMIT 500
      `).all();
  if (res?.success !== true || !Array.isArray(res.results)) throw new Error('Deleted records unavailable');
  return res.results.map(r => ({
    deleteId: r.delete_id,
    module: r.module_key,
    recordId: r.record_id,
    date: r.record_date || '',
    amount: Number(r.amount_paisa || 0) / 100,
    name: r.display_name || '',
    deletedBy: r.actor_id || '',
    deletedAt: new Date(r.created_at_ms).toISOString(),
    reason: r.reason_text || '',
  }));
}

export async function readOwnerRecordForEdit(db, kind, recordId) {
  if (!EDITABLE_KINDS.has(kind)) throw new TypeError('Unsupported edit kind');
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) throw new TypeError('Invalid record ID');

  if (kind === 'customer-payment') {
    if (!await hasTable(db, 'owner_customer_ledger')) return null;
    const r = await db.prepare(`
      SELECT entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
             discount_paisa, payment_method, bank_account_id, notes_text
      FROM owner_customer_ledger WHERE entry_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    if (!r) return null;
    const cashPaisa = r.entry_type === 'Advance Refund'
      ? Number(r.debit_paisa || 0)
      : Math.max(0, Number(r.credit_paisa || 0) - Number(r.discount_paisa || 0));
    return { recordId: r.entry_id, kind, record: { ...r, amount: cashPaisa / 100, discount: Number(r.discount_paisa || 0) / 100 } };
  }

  if (kind === 'supplier-payment') {
    if (!await hasTable(db, 'owner_mvp_supplier_cash_payment_receipts')) return null;
    const m = recordId.match(/^SPY-([0-9]{6,})$/);
    if (!m) return null;
    const r = await db.prepare(`
      SELECT sequence, supplier_id, paid_paisa, note_text, paid_date
      FROM owner_mvp_supplier_cash_payment_receipts WHERE sequence=? LIMIT 1
    `).bind(Number(m[1])).first();
    return r ? { recordId, kind, record: { supplierId: r.supplier_id, amount: r.paid_paisa / 100, date: r.paid_date, notes: r.note_text || '' } } : null;
  }

  if (kind === 'finance-transaction') {
    if (!await hasTable(db, 'owner_finance_transactions')) return null;
    const r = await db.prepare(`
      SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
             payment_method, bank_account_id, reference_text, notes_text
      FROM owner_finance_transactions WHERE finance_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    return r ? { recordId: r.finance_id, kind, record: { ...r, amount: r.amount_paisa / 100 } } : null;
  }

  if (!await hasTable(db, 'owner_vendor_ledger')) return null;
  const r = await db.prepare(`
    SELECT entry_id, vendor_id, entry_date, entry_type, amount_paisa,
           payment_method, bank_account_id, items_json, notes_text
    FROM owner_vendor_ledger WHERE entry_id=? AND status='Active' LIMIT 1
  `).bind(recordId).first();
  if (!r) return null;
  return {
    recordId: r.entry_id,
    kind,
    record: {
      entryId: r.entry_id,
      vendorId: r.vendor_id,
      date: r.entry_date,
      type: r.entry_type,
      amount: r.amount_paisa / 100,
      paymentMethod: r.payment_method,
      bankAccountId: r.bank_account_id || '',
      items: JSON.parse(r.items_json || '[]'),
      notes: r.notes_text || '',
    },
  };
}

export async function updateOwnerEditableRecord(scope, { token, ownerSubject, kind, recordId, payload } = {}) {
  if (!EDITABLE_KINDS.has(kind)) return { status: 'invalid', message: 'Unsupported edit kind.' };
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return { status: 'invalid', message: 'Invalid record ID.' };
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { status: 'invalid', message: 'Invalid update payload.' };

  const reason = cleanText(payload.reason ?? payload.editReason ?? 'Owner correction', 250);
  if (reason === null) return { status: 'invalid', message: 'Invalid reason.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const auditId = nextOwnerRecordId('DEA-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const today = dhakaTodayIso(now);
  const auditGuard = `EXISTS(SELECT 1 FROM owner_delete_engine_audit WHERE audit_id=?)`;

  if (kind === 'customer-payment' && await hasTable(auth.db, 'owner_customer_ledger')) {
    const orig = await auth.db.prepare(`
      SELECT entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
             discount_paisa, payment_method, bank_account_id, notes_text
      FROM owner_customer_ledger WHERE entry_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    if (!orig) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const isRefund = orig.entry_type === 'Advance Refund';
    const oldDiscount = Number(orig.discount_paisa || 0);
    const oldCash = isRefund ? Number(orig.debit_paisa || 0) : Math.max(0, Number(orig.credit_paisa || 0) - oldDiscount);
    const oldMethod = orig.payment_method === 'Bank' ? 'Bank' : 'Cash';
    const oldBank = oldMethod === 'Bank' ? String(orig.bank_account_id || '') : '';

    const newAmount = payload.amount !== undefined ? parsePaisa(payload.amount, { allowZero: false }) : oldCash;
    const newDiscount = isRefund
      ? 0
      : (payload.discountAmount !== undefined ? parsePaisa(payload.discountAmount, { allowZero: true }) : oldDiscount);
    const newMethod = (payload.method ?? payload.paymentMethod) !== undefined
      ? normalizeMethod(payload.method ?? payload.paymentMethod)
      : oldMethod;
    const rawNewBank = payload.bankAccountId !== undefined ? cleanText(payload.bankAccountId ?? '', 40) : oldBank;
    const newBank = newMethod === 'Bank' ? rawNewBank : '';
    const newNotes = payload.notes !== undefined ? cleanText(payload.notes, 250) : (payload.note !== undefined ? cleanText(payload.note, 250) : String(orig.notes_text || ''));
    if (newAmount === null || newDiscount === null || newBank === null || newNotes === null ||
        (newMethod === 'Bank' && !BANK_ID.test(newBank))) {
      return { status: 'invalid', message: 'Invalid customer payment update fields.' };
    }

    const sameAccount = oldMethod === newMethod && oldBank === newBank;
    const movesCash = (sameAccount && newMethod === 'Cash' && newAmount !== oldCash) ||
      (!sameAccount && (oldMethod === 'Cash' || newMethod === 'Cash'));
    const needsBank = newMethod === 'Bank' && (!sameAccount || newAmount !== oldCash);
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const requireCashSession = movesCash ? await isCashSessionRequired(auth.db) : false;

    const extraConds = [];
    const extraBinds = [];
    if (movesCash && requireCashSession) extraConds.push(`AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
    if (needsBank) {
      extraConds.push(`AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      extraBinds.push(newBank);
    }

    const newDebit = isRefund ? newAmount : 0;
    const newCredit = isRefund ? 0 : (newAmount + newDiscount);
    const stmts = [
      auth.db.prepare(`
        INSERT INTO owner_delete_engine_audit(audit_id, entity_kind, record_id, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(
            SELECT 1 FROM owner_customer_ledger
            WHERE entry_id=? AND status='Active' AND credit_paisa=? AND debit_paisa=? AND discount_paisa=? AND payment_method=? AND bank_account_id=?
          )
          ${extraConds.join(' ')}
        RETURNING audit_id
      `).bind(
        auditId, kind, recordId, reason, JSON.stringify(payload), actorId, now,
        ...auth.bindings,
        recordId, Number(orig.credit_paisa || 0), Number(orig.debit_paisa || 0), oldDiscount, oldMethod, oldBank,
        ...extraBinds
      ),
      auth.db.prepare(`
        UPDATE owner_customer_ledger
        SET debit_paisa=?, credit_paisa=?, discount_paisa=?, payment_method=?, bank_account_id=?, notes_text=?
        WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${auditGuard}
      `).bind(newDebit, newCredit, newDiscount, newMethod, newBank, newNotes, recordId, ...auth.bindings, auditId),
    ];

    pushEditMoneyDiff(stmts, auth, {
      hasCashBook,
      direction: isRefund ? 'out' : 'in',
      oldMethod, oldBankId: oldBank, oldAmount: oldCash,
      newMethod, newBankId: newBank, newAmount,
      date: today,
      cashSourceModule: 'Customer Payment Edit',
      bankEntryType: 'Customer Payment Edit',
      refId: recordId,
      descPrefix: 'Customer payment edit',
      notes: reason,
      actorId, now,
      guardSql: auditGuard,
      guardBinds: [auditId],
    });
    stmts.push(
      auth.db.prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
      `).bind(...auth.bindings)
    );

    let results;
    try { results = await auth.db.batch(stmts); }
    catch (err) {
      const msg = String(err?.message || '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) return { status: 'insufficient-drawer', message: 'Insufficient cash in drawer for payment adjustment.' };
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required', message: 'Start Day before editing a Cash customer payment.' };
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Edit engine update unavailable');
    const gateRow = results[results.length - 1]?.results?.[0];
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (movesCash && requireCashSession && gateRow.session_ok === 0) return { status: 'session-required', message: 'Start Day before editing a Cash customer payment.' };
      return { status: 'conflict', message: 'Customer payment changed concurrently or bank account is inactive.' };
    }
    return { status: 'updated', kind, recordId, auditId };
  }

  if (kind === 'finance-transaction' && await hasTable(auth.db, 'owner_finance_transactions')) {
    const orig = await auth.db.prepare(`
      SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa,
             payment_method, bank_account_id, notes_text
      FROM owner_finance_transactions WHERE finance_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    if (!orig) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, orig.tx_type)
      ? FINANCE_TRANSACTION_SPECS[orig.tx_type]
      : { isOpening: false, cashDirection: 'in' };
    const oldAmount = Number(orig.amount_paisa);
    const oldMethod = orig.payment_method === 'Bank' ? 'Bank' : 'Cash';
    const oldBank = oldMethod === 'Bank' ? String(orig.bank_account_id || '') : '';

    const newAmount = payload.amount !== undefined ? parsePaisa(payload.amount, { allowZero: false }) : oldAmount;
    const newMethod = spec.isOpening
      ? 'Cash'
      : ((payload.paymentMethod ?? payload.method) !== undefined ? normalizeMethod(payload.paymentMethod ?? payload.method) : oldMethod);
    const rawNewBank = (!spec.isOpening && payload.bankAccountId !== undefined) ? cleanText(payload.bankAccountId ?? '', 40) : oldBank;
    const newBank = (!spec.isOpening && newMethod === 'Bank') ? rawNewBank : '';
    const newNotes = payload.notes !== undefined ? cleanText(payload.notes, 250) : String(orig.notes_text || '');
    if (newAmount === null || newBank === null || newNotes === null ||
        (!spec.isOpening && newMethod === 'Bank' && !BANK_ID.test(newBank))) {
      return { status: 'invalid', message: 'Invalid finance transaction update fields.' };
    }

    const sameAccount = oldMethod === newMethod && oldBank === newBank;
    const movesCash = !spec.isOpening && (
      (sameAccount && newMethod === 'Cash' && newAmount !== oldAmount) ||
      (!sameAccount && (oldMethod === 'Cash' || newMethod === 'Cash'))
    );
    const needsBank = !spec.isOpening && newMethod === 'Bank' && (!sameAccount || newAmount !== oldAmount);
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const requireCashSession = movesCash ? await isCashSessionRequired(auth.db) : false;

    const extraConds = [];
    const extraBinds = [];
    if (movesCash && requireCashSession) extraConds.push(`AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
    if (needsBank) {
      extraConds.push(`AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      extraBinds.push(newBank);
    }

    const stmts = [
      auth.db.prepare(`
        INSERT INTO owner_delete_engine_audit(audit_id, entity_kind, record_id, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(
            SELECT 1 FROM owner_finance_transactions
            WHERE finance_id=? AND status='Active' AND amount_paisa=? AND payment_method=? AND bank_account_id=?
          )
          ${extraConds.join(' ')}
        RETURNING audit_id
      `).bind(
        auditId, kind, recordId, reason, JSON.stringify(payload), actorId, now,
        ...auth.bindings, recordId, oldAmount, oldMethod, oldBank, ...extraBinds
      ),
      auth.db.prepare(`
        UPDATE owner_finance_transactions
        SET amount_paisa=?, payment_method=?, bank_account_id=?, notes_text=?, updated_at_ms=?
        WHERE finance_id=? AND status='Active' AND ${auth.sql} AND ${auditGuard}
      `).bind(newAmount, newMethod, newBank, newNotes, now, recordId, ...auth.bindings, auditId),
    ];

    if (!spec.isOpening && spec.cashDirection !== 'none') {
      pushEditMoneyDiff(stmts, auth, {
        hasCashBook,
        direction: spec.cashDirection,
        oldMethod, oldBankId: oldBank, oldAmount,
        newMethod, newBankId: newBank, newAmount,
        date: today,
        cashSourceModule: 'Finance Edit',
        bankEntryType: 'Finance Edit',
        refId: recordId,
        descPrefix: 'Finance edit',
        notes: reason,
        actorId, now,
        guardSql: auditGuard,
        guardBinds: [auditId],
      });
    }
    stmts.push(
      auth.db.prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
      `).bind(...auth.bindings)
    );

    let results;
    try { results = await auth.db.batch(stmts); }
    catch (err) {
      const msg = String(err?.message || '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) return { status: 'insufficient-drawer', message: 'Insufficient cash in drawer for finance adjustment.' };
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required', message: 'Start Day before editing a Cash finance transaction.' };
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Edit engine update unavailable');
    const gateRow = results[results.length - 1]?.results?.[0];
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (movesCash && requireCashSession && gateRow.session_ok === 0) return { status: 'session-required', message: 'Start Day before editing a Cash finance transaction.' };
      return { status: 'conflict', message: 'Finance transaction changed concurrently or bank account is inactive.' };
    }
    return { status: 'updated', kind, recordId, auditId };
  }

  if ((kind === 'vendor-payment' || kind === 'vendor-receipt') && await hasTable(auth.db, 'owner_vendor_ledger')) {
    const orig = await auth.db.prepare(`
      SELECT entry_id, vendor_id, entry_date, entry_type, amount_paisa,
             payment_method, bank_account_id, notes_text
      FROM owner_vendor_ledger WHERE entry_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    if (!orig) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const isPay = orig.entry_type === 'Vendor Pay';
    const balanceCol = isPay ? 'payable_paisa' : 'receivable_paisa';
    const oldAmount = Number(orig.amount_paisa);
    const oldMethod = orig.payment_method === 'Bank' ? 'Bank' : 'Cash';
    const oldBank = oldMethod === 'Bank' ? String(orig.bank_account_id || '') : '';

    const newAmount = payload.amount !== undefined ? parsePaisa(payload.amount, { allowZero: false }) : oldAmount;
    const newMethod = (payload.method ?? payload.paymentMethod) !== undefined
      ? normalizeMethod(payload.method ?? payload.paymentMethod)
      : oldMethod;
    const rawNewBank = payload.bankAccountId !== undefined ? cleanText(payload.bankAccountId ?? '', 40) : oldBank;
    const newBank = newMethod === 'Bank' ? rawNewBank : '';
    const newNotes = payload.notes !== undefined ? cleanText(payload.notes, 250) : (payload.note !== undefined ? cleanText(payload.note, 250) : String(orig.notes_text || ''));
    if (newAmount === null || newBank === null || newNotes === null ||
        (newMethod === 'Bank' && !BANK_ID.test(newBank))) {
      return { status: 'invalid', message: 'Invalid vendor transaction update fields.' };
    }

    const sameAccount = oldMethod === newMethod && oldBank === newBank;
    const movesCash = (sameAccount && newMethod === 'Cash' && newAmount !== oldAmount) ||
      (!sameAccount && (oldMethod === 'Cash' || newMethod === 'Cash'));
    const needsBank = newMethod === 'Bank' && (!sameAccount || newAmount !== oldAmount);
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const requireCashSession = movesCash ? await isCashSessionRequired(auth.db) : false;
    // Balance changes by (oldAmount - newAmount); ensure (balance + oldAmount - newAmount) >= 0.
    const balanceDelta = oldAmount - newAmount;

    const extraConds = [`AND EXISTS(SELECT 1 FROM owner_vendors v WHERE v.vendor_id=? AND v.${balanceCol} + ? >= 0)`];
    const extraBinds = [orig.vendor_id, balanceDelta];
    if (movesCash && requireCashSession) extraConds.push(`AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
    if (needsBank) {
      extraConds.push(`AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`);
      extraBinds.push(newBank);
    }

    const stmts = [
      auth.db.prepare(`
        INSERT INTO owner_delete_engine_audit(audit_id, entity_kind, record_id, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(
            SELECT 1 FROM owner_vendor_ledger
            WHERE entry_id=? AND status='Active' AND amount_paisa=? AND payment_method=? AND bank_account_id=?
          )
          ${extraConds.join(' ')}
        RETURNING audit_id
      `).bind(
        auditId, kind, recordId, reason, JSON.stringify(payload), actorId, now,
        ...auth.bindings, recordId, oldAmount, oldMethod, oldBank, ...extraBinds
      ),
      auth.db.prepare(`
        UPDATE owner_vendor_ledger
        SET amount_paisa=?, payment_method=?, bank_account_id=?, notes_text=?
        WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${auditGuard}
      `).bind(newAmount, newMethod, newBank, newNotes, recordId, ...auth.bindings, auditId),
      auth.db.prepare(`
        UPDATE owner_vendors
        SET ${balanceCol} = ${balanceCol} + ?
        WHERE vendor_id=? AND ${balanceCol} + ? >= 0 AND ${auth.sql} AND ${auditGuard}
      `).bind(balanceDelta, orig.vendor_id, balanceDelta, ...auth.bindings, auditId),
    ];

    pushEditMoneyDiff(stmts, auth, {
      hasCashBook,
      direction: isPay ? 'out' : 'in',
      oldMethod, oldBankId: oldBank, oldAmount,
      newMethod, newBankId: newBank, newAmount,
      date: today,
      cashSourceModule: 'Vendor Edit',
      bankEntryType: 'Vendor Edit',
      refId: recordId,
      descPrefix: 'Vendor edit',
      notes: reason,
      actorId, now,
      guardSql: auditGuard,
      guardBinds: [auditId],
    });
    stmts.push(
      auth.db.prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
      `).bind(...auth.bindings)
    );

    let results;
    try { results = await auth.db.batch(stmts); }
    catch (err) {
      const msg = String(err?.message || '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) return { status: 'insufficient-drawer', message: 'Insufficient cash in drawer for vendor adjustment.' };
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) return { status: 'session-required', message: 'Start Day before editing a Cash vendor transaction.' };
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Edit engine update unavailable');
    const gateRow = results[results.length - 1]?.results?.[0];
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (movesCash && requireCashSession && gateRow.session_ok === 0) return { status: 'session-required', message: 'Start Day before editing a Cash vendor transaction.' };
      return { status: 'conflict', message: 'Vendor balance insufficient, bank inactive, or entry changed concurrently.' };
    }
    return { status: 'updated', kind, recordId, auditId };
  }

  // Audited fallback for immutable MVP supplier-payment and stock vendor edit kinds.
  if (kind === 'supplier-payment') {
    const m = recordId.match(/^SPY-([0-9]{6,})$/);
    if (!m) {
      const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
      return gate?.results?.[0]?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const seq = Number(m[1]);
    const [ins, gate] = await auth.db.batch([
      auth.db.prepare(`
        INSERT INTO owner_delete_engine_audit(audit_id, entity_kind, record_id, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_mvp_supplier_cash_payment_receipts WHERE sequence=?)
        RETURNING audit_id
      `).bind(auditId, kind, recordId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, seq),
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if (!ins?.success || !gate?.success) throw new Error('Edit engine update unavailable');
    if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (!ins.results?.length) return { status: 'not-found' };
    return { status: 'updated', kind, recordId, auditId };
  }

  if (payload.items !== undefined) {
    const [gate] = await auth.db.batch([auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings)]);
    if (gate?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'conflict',
      message: 'Stock vendor line items cannot be modified directly; delete and re-record the entry.',
    };
  }
  const hasNotesEdit = payload.notes !== undefined || payload.note !== undefined;
  const newVendorNotes = hasNotesEdit ? cleanText(payload.notes ?? payload.note ?? '', 250) : null;
  if (hasNotesEdit && newVendorNotes === null) {
    return { status: 'invalid', message: 'Invalid vendor notes.' };
  }
  const fallbackStmts = [
    auth.db.prepare(`
      INSERT INTO owner_delete_engine_audit(audit_id, entity_kind, record_id, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql}
        AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=? AND status='Active')
      RETURNING audit_id
    `).bind(auditId, kind, recordId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings, recordId),
  ];
  if (hasNotesEdit) {
    fallbackStmts.push(
      auth.db.prepare(`
        UPDATE owner_vendor_ledger SET notes_text=?
        WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${auditGuard}
      `).bind(newVendorNotes, recordId, ...auth.bindings, auditId)
    );
  }
  fallbackStmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const fallbackRes = await auth.db.batch(fallbackStmts);
  if (fallbackRes.some(r => r?.success !== true)) throw new Error('Edit engine update unavailable');
  const fallbackGate = fallbackRes[fallbackRes.length - 1];
  if (fallbackGate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!fallbackRes[0]?.results?.length) return { status: 'not-found' };
  return { status: 'updated', kind, recordId, auditId };
}

function normalizeDeleteModule(raw) {
  const k = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!DELETE_MODULE_KEYS.has(k)) return null;
  if (k === 'sales') return 'sale';
  if (k === 'suppliers') return 'supplier';
  if (k === 'products') return 'product';
  if (k === 'vendors') return 'vendor';
  if (k === 'bank-transaction') return 'bank';
  if (k === 'customerpayment') return 'customer-payment';
  if (k === 'supplierpayment') return 'supplier-payment';
  if (k === 'purchasereturn') return 'purchase-return';
  if (k === 'finance-transaction') return 'finance';
  if (k === 'expensepayee') return 'expense-payee';
  return k;
}

async function runAtomicDeleteWithLog(auth, {
  delId, logModuleKey, recordId, recordDate, amountPaisa, displayName, cleanReason, snapshotObj, actorId, now,
  preconditionSql, preconditionBinds, followUpStmts, requiresOpenSession = false,
}) {
  const hasDeleteLog = await hasTable(auth.db, 'owner_delete_log');
  if (!hasDeleteLog) {
    throw new Error('owner_delete_log table required for atomic deletion');
  }
  const delGuard = `EXISTS(SELECT 1 FROM owner_delete_log WHERE delete_id=?)`;
  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_delete_log(
        delete_id, module_key, record_id, record_date, amount_paisa, display_name,
        reason_text, snapshot_json, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE ${auth.sql} AND ${preconditionSql}
      RETURNING delete_id
    `).bind(
      delId, logModuleKey, recordId, recordDate, amountPaisa, displayName,
      cleanReason, JSON.stringify(snapshotObj || {}), actorId, now,
      ...auth.bindings, ...preconditionBinds
    ),
    ...followUpStmts(delGuard, [delId]),
    auth.db.prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok
    `).bind(...auth.bindings),
  ];

  let results;
  try { results = await auth.db.batch(stmts); }
  catch (err) {
    const msg = String(err?.message || '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in active Cash Session drawer to reverse this transaction.' };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return { status: 'session-required', message: 'Start Day before deleting a Cash transaction.' };
    }
    throw err;
  }
  if (results.some(r => r?.success !== true)) throw new Error('Delete operation unavailable');
  const gateRow = results[results.length - 1]?.results?.[0];
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (requiresOpenSession && gateRow.session_ok === 0) {
      return { status: 'session-required', message: 'Start Day before deleting a Cash transaction.' };
    }
    return { status: 'conflict', message: 'Record already deleted, has live balance/stock, or failed precondition.' };
  }
  return { status: 'deleted', deleteId: delId, recordId, moduleKey: logModuleKey };
}

export async function deleteOwnerRecord(scope, { token, ownerSubject, moduleKey, recordId, reason = '', clearStock = false } = {}) {
  const mod = normalizeDeleteModule(moduleKey);
  if (!mod) return { status: 'invalid', message: 'Unsupported delete module.' };
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) {
    return { status: 'invalid', message: 'Invalid record ID.' };
  }
  const cleanReason = cleanText(reason ?? '', 250);
  if (cleanReason === null) return { status: 'invalid', message: 'Invalid deletion reason.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const delId = nextOwnerRecordId('DEL-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const today = dhakaTodayIso(now);

  // V2 Purchases (PUR-V2-...), V2 Sales (INV-V2-...), V2 Supplier Payments (SPV-...), and Purchase Returns (PRT-...)
  if (mod === 'purchase' && /^PUR-V2-[A-Za-z0-9_-]{3,40}$/.test(recordId)) {
    return deleteOwnerPurchaseV2(scope, {
      token, ownerSubject, purchaseId: recordId, reason: cleanReason, nowMs: now,
    });
  }
  if (mod === 'sale' && /^INV-V2-[A-Za-z0-9_-]{3,40}$/.test(recordId)) {
    const voided = await voidOwnerSaleV2(scope, {
      token, ownerSubject, invoiceId: recordId, reason: cleanReason, nowMs: now,
    });
    if (voided.status === 'voided') {
      return { status: 'deleted', deleteId: voided.deleteId || delId, recordId, moduleKey: 'sale' };
    }
    return voided;
  }
  if (mod === 'supplier-payment' && /^SPV-[A-Za-z0-9_-]{3,40}$/.test(recordId)) {
    return deleteOwnerSupplierPaymentV2(scope, {
      token, ownerSubject, paymentId: recordId, reason: cleanReason, nowMs: now,
    });
  }
  if (mod === 'purchase-return') {
    return deleteOwnerPurchaseReturn(scope, {
      token, ownerSubject, returnId: recordId, reason: cleanReason,
    });
  }

  // Immutable MVP receipts cannot be deleted — enforce fail-closed conflict after auth.
  if (mod === 'sale' || mod === 'purchase' || mod === 'supplier-payment') {
    const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    return {
      status: 'conflict',
      message: `Immutable MVP ${mod} receipts cannot be deleted directly; use returns or offsetting entries.`,
    };
  }

  // Bank transaction deletion delegates atomically to reverseOwnerBankEntry with owner_delete_log in one batch.
  if (mod === 'bank') {
    const rev = await reverseOwnerBankEntry(scope, {
      token, ownerSubject, entryId: recordId, reason: cleanReason || 'Deleted bank entry',
      deleteLog: { deleteId: delId },
    });
    if (rev.status !== 'reversed') return rev;
    return { status: 'deleted', deleteId: delId, recordId, moduleKey: 'bank', reversalEntryId: rev.reversalEntryId };
  }

  if (mod === 'expense') {
    const row = await auth.db.prepare(`
      SELECT expense_id, expense_date, category_name, payee_name, amount_paisa, payment_method, bank_account_id, status
      FROM owner_expenses WHERE expense_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    if (row.status !== 'Active') {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'conflict', message: 'Expense already cancelled.' } : { status: 'denied' };
    }
    const isCash = row.payment_method !== 'Bank';
    const amt = Number(row.amount_paisa);
    const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
    if (isCash && requireCashSession && !hasCashBook) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1
        ? { status: 'conflict', message: 'Cash Book table is required to delete a Cash expense.' }
        : { status: 'denied' };
    }
    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'expense', recordId, recordDate: row.expense_date, amountPaisa: amt,
      displayName: row.category_name + (row.payee_name ? ' - ' + row.payee_name : ''),
      cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: `EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id=? AND status='Active')` +
        (isCash && requireCashSession ? ` AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')` : ''),
      preconditionBinds: [recordId],
      requiresOpenSession: isCash && requireCashSession,
      followUpStmts: (guardSql, guardBinds) => {
        const list = [
          auth.db.prepare(`
            UPDATE owner_expenses SET status='Cancelled', updated_at_ms=?
            WHERE expense_id=? AND status='Active' AND ${auth.sql} AND ${guardSql}
          `).bind(now, recordId, ...auth.bindings, ...guardBinds),
        ];
        if (isCash && hasCashBook) {
          pushCashBookStmt(list, auth, {
            date: today, sourceModule: 'Expense Delete', sourceId: recordId,
            debitPaisa: 0, creditPaisa: amt, desc: 'Expense delete ' + recordId,
            notes: cleanReason, actorId, now, guardSql, guardBinds,
          });
        } else if (!isCash && row.bank_account_id) {
          pushBankBookStmts(list, auth, {
            bankId: row.bank_account_id, date: today, entryType: 'Expense Delete', refId: recordId,
            debitPaisa: 0, creditPaisa: amt, desc: 'Expense delete ' + recordId,
            notes: cleanReason, actorId, now, guardSql, guardBinds,
          });
        }
        return list;
      },
    });
  }

  if (mod === 'expense-payee') {
    const row = await auth.db.prepare(`
      SELECT payee_id, payee_name, status FROM owner_expense_payees WHERE payee_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'expense_payee', recordId, recordDate: today, amountPaisa: 0,
      displayName: row.payee_name, cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: `EXISTS(SELECT 1 FROM owner_expense_payees WHERE payee_id=? AND status='Active')`,
      preconditionBinds: [recordId],
      followUpStmts: (guardSql, guardBinds) => [
        auth.db.prepare(`
          UPDATE owner_expense_payees SET status='Inactive'
          WHERE payee_id=? AND status='Active' AND ${auth.sql} AND ${guardSql}
        `).bind(recordId, ...auth.bindings, ...guardBinds),
      ],
    });
  }

  if (mod === 'finance') {
    const row = await auth.db.prepare(`
      SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, bank_account_id, status
      FROM owner_finance_transactions WHERE finance_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    if (row.status !== 'Active') {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'conflict', message: 'Finance transaction already cancelled.' } : { status: 'denied' };
    }
    const spec = Object.hasOwn(FINANCE_TRANSACTION_SPECS, row.tx_type)
      ? FINANCE_TRANSACTION_SPECS[row.tx_type]
      : { isOpening: false, cashDirection: 'in' };
    const isCash = !spec.isOpening && row.payment_method !== 'Bank';
    const amt = Number(row.amount_paisa);
    const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
    if (isCash && spec.cashDirection !== 'none' && requireCashSession && !hasCashBook) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1
        ? { status: 'conflict', message: 'Cash Book table is required to delete a Cash finance transaction.' }
        : { status: 'denied' };
    }
    const reverseDebit = spec.cashDirection === 'in' ? amt : 0;
    const reverseCredit = spec.cashDirection === 'out' ? amt : 0;

    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'finance', recordId, recordDate: row.tx_date, amountPaisa: amt,
      displayName: row.tx_type + ' (' + row.role_type + ')', cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: `EXISTS(SELECT 1 FROM owner_finance_transactions WHERE finance_id=? AND status='Active')` +
        (isCash && requireCashSession ? ` AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')` : ''),
      preconditionBinds: [recordId],
      requiresOpenSession: isCash && requireCashSession,
      followUpStmts: (guardSql, guardBinds) => {
        const list = [
          auth.db.prepare(`
            UPDATE owner_finance_transactions SET status='Cancelled', updated_at_ms=?
            WHERE finance_id=? AND status='Active' AND ${auth.sql} AND ${guardSql}
          `).bind(now, recordId, ...auth.bindings, ...guardBinds),
        ];
        if (!spec.isOpening && spec.cashDirection !== 'none') {
          if (isCash && hasCashBook) {
            pushCashBookStmt(list, auth, {
              date: today, sourceModule: 'Finance Delete', sourceId: recordId,
              debitPaisa: reverseDebit, creditPaisa: reverseCredit,
              desc: 'Finance delete ' + recordId, notes: cleanReason, actorId, now, guardSql, guardBinds,
            });
          } else if (!isCash && row.bank_account_id) {
            pushBankBookStmts(list, auth, {
              bankId: row.bank_account_id, date: today, entryType: 'Finance Delete', refId: recordId,
              debitPaisa: reverseDebit, creditPaisa: reverseCredit,
              desc: 'Finance delete ' + recordId, notes: cleanReason, actorId, now, guardSql, guardBinds,
            });
          }
        }
        return list;
      },
    });
  }

  if (mod === 'customer-payment') {
    const row = await auth.db.prepare(`
      SELECT entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
             discount_paisa, payment_method, bank_account_id, status
      FROM owner_customer_ledger WHERE entry_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    if (row.status !== 'Active') {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'conflict', message: 'Customer ledger entry already cancelled.' } : { status: 'denied' };
    }
    const isRefund = row.entry_type === 'Advance Refund';
    const cashAmt = isRefund
      ? Number(row.debit_paisa || 0)
      : Math.max(0, Number(row.credit_paisa || 0) - Number(row.discount_paisa || 0));
    const isCash = row.payment_method === 'Cash' && cashAmt > 0;
    const isBank = row.payment_method === 'Bank' && cashAmt > 0;
    const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
    const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
    if (isCash && requireCashSession && !hasCashBook) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1
        ? { status: 'conflict', message: 'Cash Book table is required to delete a Cash customer ledger entry.' }
        : { status: 'denied' };
    }

    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'customers', recordId, recordDate: row.entry_date, amountPaisa: cashAmt,
      displayName: row.customer_id + ' ' + row.entry_type, cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: `EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=? AND status='Active')` +
        (isCash && requireCashSession ? ` AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')` : ''),
      preconditionBinds: [recordId],
      requiresOpenSession: isCash && requireCashSession,
      followUpStmts: (guardSql, guardBinds) => {
        const list = [
          auth.db.prepare(`
            UPDATE owner_customer_ledger SET status='Cancelled'
            WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${guardSql}
          `).bind(recordId, ...auth.bindings, ...guardBinds),
        ];
        if (isCash && hasCashBook) {
          pushCashBookStmt(list, auth, {
            date: today, sourceModule: 'Customer Payment Delete', sourceId: recordId,
            debitPaisa: isRefund ? 0 : cashAmt,
            creditPaisa: isRefund ? cashAmt : 0,
            desc: 'Customer ledger delete ' + recordId, notes: cleanReason, actorId, now, guardSql, guardBinds,
          });
        } else if (isBank && row.bank_account_id) {
          pushBankBookStmts(list, auth, {
            bankId: row.bank_account_id, date: today, entryType: 'Customer Payment Delete', refId: recordId,
            debitPaisa: isRefund ? 0 : cashAmt,
            creditPaisa: isRefund ? cashAmt : 0,
            desc: 'Customer ledger delete ' + recordId, notes: cleanReason, actorId, now, guardSql, guardBinds,
          });
        }
        return list;
      },
    });
  }

  if (mod === 'product') {
    const row = await auth.db.prepare(`
      SELECT product_id, product_name, is_deleted FROM products WHERE product_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const wantClearStock = clearStock === true;
    const [hasStockMovements, hasV2SaleLines, hasV2PurLines] = await Promise.all([
      wantClearStock ? hasTable(auth.db, 'owner_stock_movements') : false,
      hasTable(auth.db, 'owner_v2_sale_lines'),
      hasTable(auth.db, 'owner_v2_purchase_lines'),
    ]);
    const extraPreConds = [];
    const extraPreBinds = [];
    if (hasV2SaleLines) {
      extraPreConds.push(`NOT EXISTS(SELECT 1 FROM owner_v2_sale_lines vl JOIN owner_v2_sales vs ON vs.sequence=vl.sale_sequence WHERE vl.product_id=? AND vs.status='Posted')`);
      extraPreBinds.push(recordId);
    }
    if (hasV2PurLines) {
      extraPreConds.push(`NOT EXISTS(SELECT 1 FROM owner_v2_purchase_lines pl JOIN owner_v2_purchases vp ON vp.sequence=pl.purchase_sequence WHERE pl.product_id=? AND vp.status='Posted')`);
      extraPreBinds.push(recordId);
    }
    const extraSql = extraPreConds.length ? '\n          AND ' + extraPreConds.join('\n          AND ') : '';
    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'products', recordId, recordDate: today, amountPaisa: 0,
      displayName: row.product_name, cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: wantClearStock
        ? `EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          AND NOT EXISTS(SELECT 1 FROM owner_mvp_sale_receipts WHERE product_id=?)
          AND NOT EXISTS(SELECT 1 FROM owner_mvp_purchase_lines WHERE product_id=?)${extraSql}`
        : `EXISTS(SELECT 1 FROM products WHERE product_id=? AND is_deleted=0)
          AND COALESCE((SELECT quantity_micro FROM owner_mvp_product_stock WHERE product_id=?), 0) = 0
          AND NOT EXISTS(SELECT 1 FROM owner_mvp_sale_receipts WHERE product_id=?)
          AND NOT EXISTS(SELECT 1 FROM owner_mvp_purchase_lines WHERE product_id=?)${extraSql}`,
      preconditionBinds: wantClearStock
        ? [recordId, recordId, recordId, ...extraPreBinds]
        : [recordId, recordId, recordId, recordId, ...extraPreBinds],
      followUpStmts: (guardSql, guardBinds) => {
        const list = [];
        if (wantClearStock && hasStockMovements) {
          list.push(
            auth.db.prepare(`
              INSERT INTO owner_stock_movements(
                product_id, movement_date, movement_type, qty_delta_micro, balance_after_micro,
                unit_cost_paisa, reference_id, reason_text, notes_text, actor_id, created_at_ms
              )
              SELECT s.product_id, ?, 'Adjustment', -s.quantity_micro, 0, 0, ?, 'Pre-delete clearance', ?, ?, ?
              FROM owner_mvp_product_stock s
              WHERE s.product_id=? AND s.quantity_micro > 0 AND ${auth.sql} AND ${guardSql}
            `).bind(today, delId, cleanReason, actorId, now, recordId, ...auth.bindings, ...guardBinds)
          );
        }
        if (wantClearStock) {
          list.push(
            auth.db.prepare(`
              UPDATE owner_mvp_product_stock SET quantity_micro = 0
              WHERE product_id=? AND quantity_micro > 0 AND ${auth.sql} AND ${guardSql}
            `).bind(recordId, ...auth.bindings, ...guardBinds)
          );
        }
        list.push(
          auth.db.prepare(`
            UPDATE products SET is_deleted=1, status='Inactive', record_version=record_version+1
            WHERE product_id=? AND is_deleted=0 AND ${auth.sql} AND ${guardSql}
          `).bind(recordId, ...auth.bindings, ...guardBinds)
        );
        return list;
      },
    });
  }

  if (mod === 'supplier') {
    const row = await auth.db.prepare(`
      SELECT s.supplier_id, p.display_name, s.current_due_paisa, s.status
      FROM owner_supplier_master s JOIN parties p ON p.party_id=s.party_id
      WHERE s.supplier_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    const [hasV2Purchases, hasV2SupPays] = await Promise.all([
      hasTable(auth.db, 'owner_v2_purchases'),
      hasTable(auth.db, 'owner_v2_supplier_payments'),
    ]);
    const extraSupConds = [];
    const extraSupBinds = [];
    if (hasV2Purchases) {
      extraSupConds.push(`NOT EXISTS(SELECT 1 FROM owner_v2_purchases WHERE supplier_id=? AND status='Posted')`);
      extraSupBinds.push(recordId);
    }
    if (hasV2SupPays) {
      extraSupConds.push(`NOT EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE supplier_id=? AND status='Posted')`);
      extraSupBinds.push(recordId);
    }
    const extraSupSql = extraSupConds.length ? ' AND ' + extraSupConds.join(' AND ') : '';
    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'suppliers', recordId, recordDate: today, amountPaisa: Number(row.current_due_paisa || 0),
      displayName: row.display_name, cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: `EXISTS(SELECT 1 FROM owner_supplier_master WHERE supplier_id=? AND status='Active' AND current_due_paisa=0)${extraSupSql}`,
      preconditionBinds: [recordId, ...extraSupBinds],
      followUpStmts: (guardSql, guardBinds) => [
        auth.db.prepare(`
          UPDATE owner_supplier_master SET status='Inactive'
          WHERE supplier_id=? AND status='Active' AND current_due_paisa=0 AND ${auth.sql} AND ${guardSql}
        `).bind(recordId, ...auth.bindings, ...guardBinds),
      ],
    });
  }

  if (mod === 'vendor') {
    const row = await auth.db.prepare(`
      SELECT vendor_id, vendor_name, payable_paisa, receivable_paisa, status
      FROM owner_vendors WHERE vendor_id=? LIMIT 1
    `).bind(recordId).first();
    if (!row) {
      const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
    }
    return runAtomicDeleteWithLog(auth, {
      delId, logModuleKey: 'vendors', recordId, recordDate: today, amountPaisa: 0,
      displayName: row.vendor_name, cleanReason, snapshotObj: row, actorId, now,
      preconditionSql: `EXISTS(SELECT 1 FROM owner_vendors WHERE vendor_id=? AND status='Active' AND payable_paisa=0 AND receivable_paisa=0)`,
      preconditionBinds: [recordId],
      followUpStmts: (guardSql, guardBinds) => [
        auth.db.prepare(`
          UPDATE owner_vendors SET status='Inactive'
          WHERE vendor_id=? AND status='Active' AND payable_paisa=0 AND receivable_paisa=0 AND ${auth.sql} AND ${guardSql}
        `).bind(recordId, ...auth.bindings, ...guardBinds),
      ],
    });
  }

  // All 7 vendor-* ledger deletes resolve against owner_vendor_ledger.
  const row = await auth.db.prepare(`
    SELECT entry_id, vendor_id, entry_date, entry_type, amount_paisa,
           payment_method, bank_account_id, items_json, status
    FROM owner_vendor_ledger WHERE entry_id=? LIMIT 1
  `).bind(recordId).first();
  if (!row) {
    const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gateRow?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  if (row.status !== 'Active') {
    const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gateRow?.allowed === 1 ? { status: 'conflict', message: 'Vendor ledger entry already deleted.' } : { status: 'denied' };
  }

  const amt = Number(row.amount_paisa || 0);
  const et = row.entry_type;
  const isCash = (et === 'Vendor Pay' || et === 'Vendor Receipt') && row.payment_method !== 'Bank' && amt > 0;
  const isBank = (et === 'Vendor Pay' || et === 'Vendor Receipt') && row.payment_method === 'Bank' && amt > 0;
  const isStockVendorEntry = et === 'Vendor Return' || et === 'Vendor Issue' || et === 'Vendor Return Received';
  const requireCashSession = isCash ? await isCashSessionRequired(auth.db) : false;
  const hasCashBook = isCash ? await hasTable(auth.db, 'owner_cash_book') : false;
  if (isCash && requireCashSession && !hasCashBook) {
    const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gateRow?.allowed === 1
      ? { status: 'conflict', message: 'Cash Book table is required to delete a Cash vendor transaction.' }
      : { status: 'denied' };
  }

  const parsedItems = [];
  let itemsValid = true;
  try {
    const rawItems = JSON.parse(row.items_json || '[]');
    if (!Array.isArray(rawItems) || (isStockVendorEntry && rawItems.length === 0)) {
      itemsValid = false;
    } else {
      for (const it of rawItems) {
        const pid = typeof it?.productId === 'string' ? it.productId.trim() : '';
        const qm = parseMicroQty(it?.quantity ?? it?.qty);
        if (!PRODUCT_ID.test(pid) || qm === null) {
          if (isStockVendorEntry) { itemsValid = false; break; }
          continue;
        }
        parsedItems.push({ productId: pid, qtyMicro: qm });
      }
    }
  } catch { itemsValid = !isStockVendorEntry; }
  if (isStockVendorEntry && !itemsValid) {
    const gateRow = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gateRow?.allowed === 1
      ? { status: 'conflict', message: 'Corrupt or empty vendor item list; stock reversal aborted.' }
      : { status: 'denied' };
  }

  const preConds = [`EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=? AND status='Active')`];
  const preBinds = [recordId];
  if (isCash && requireCashSession) preConds.push(`EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`);
  if (et === 'Vendor Issue') {
    preConds.push(`EXISTS(SELECT 1 FROM owner_vendors WHERE vendor_id=? AND receivable_paisa >= ?)`);
    preBinds.push(row.vendor_id, amt);
  }
  if (et === 'Vendor Return Received') {
    for (const it of parsedItems) {
      preConds.push(`EXISTS(SELECT 1 FROM owner_mvp_product_stock WHERE product_id=? AND quantity_micro >= ?)`);
      preBinds.push(it.productId, it.qtyMicro);
    }
  }

  return runAtomicDeleteWithLog(auth, {
    delId, logModuleKey: 'vendors', recordId, recordDate: row.entry_date, amountPaisa: amt,
    displayName: row.vendor_id + ' ' + et, cleanReason, snapshotObj: row, actorId, now,
    preconditionSql: preConds.join(' AND '),
    preconditionBinds: preBinds,
    requiresOpenSession: isCash && requireCashSession,
    followUpStmts: (guardSql, guardBinds) => {
      const list = [
        auth.db.prepare(`
          UPDATE owner_vendor_ledger SET status='Deleted'
          WHERE entry_id=? AND status='Active' AND ${auth.sql} AND ${guardSql}
        `).bind(recordId, ...auth.bindings, ...guardBinds),
      ];
      if (et === 'Vendor Pay' || et === 'Vendor Return') {
        list.push(
          auth.db.prepare(`
            UPDATE owner_vendors SET payable_paisa = payable_paisa + ?
            WHERE vendor_id=? AND ${auth.sql} AND ${guardSql}
          `).bind(amt, row.vendor_id, ...auth.bindings, ...guardBinds)
        );
      } else if (et === 'Vendor Receipt' || et === 'Vendor Return Received') {
        list.push(
          auth.db.prepare(`
            UPDATE owner_vendors SET receivable_paisa = receivable_paisa + ?
            WHERE vendor_id=? AND ${auth.sql} AND ${guardSql}
          `).bind(amt, row.vendor_id, ...auth.bindings, ...guardBinds)
        );
      } else if (et === 'Vendor Issue') {
        list.push(
          auth.db.prepare(`
            UPDATE owner_vendors SET receivable_paisa = receivable_paisa - ?
            WHERE vendor_id=? AND receivable_paisa >= ? AND ${auth.sql} AND ${guardSql}
          `).bind(amt, row.vendor_id, amt, ...auth.bindings, ...guardBinds)
        );
      }

      if (isCash && hasCashBook) {
        pushCashBookStmt(list, auth, {
          date: today, sourceModule: 'Vendor Delete', sourceId: recordId,
          debitPaisa: et === 'Vendor Receipt' ? amt : 0,
          creditPaisa: et === 'Vendor Pay' ? amt : 0,
          desc: 'Vendor delete ' + recordId, notes: cleanReason, actorId, now, guardSql, guardBinds,
        });
      } else if (isBank && row.bank_account_id) {
        pushBankBookStmts(list, auth, {
          bankId: row.bank_account_id, date: today, entryType: 'Vendor Delete', refId: recordId,
          debitPaisa: et === 'Vendor Receipt' ? amt : 0,
          creditPaisa: et === 'Vendor Pay' ? amt : 0,
          desc: 'Vendor delete ' + recordId, notes: cleanReason, actorId, now, guardSql, guardBinds,
        });
      }

      if (et === 'Vendor Return' || et === 'Vendor Issue') {
        for (const it of parsedItems) {
          list.push(
            auth.db.prepare(`
              INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
              SELECT ?, ? WHERE ${auth.sql} AND ${guardSql}
              ON CONFLICT(product_id) DO UPDATE
                SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
            `).bind(it.productId, it.qtyMicro, ...auth.bindings, ...guardBinds)
          );
        }
      } else if (et === 'Vendor Return Received') {
        for (const it of parsedItems) {
          list.push(
            auth.db.prepare(`
              UPDATE owner_mvp_product_stock SET quantity_micro = quantity_micro - ?
              WHERE product_id=? AND quantity_micro >= ? AND ${auth.sql} AND ${guardSql}
            `).bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, ...guardBinds)
          );
        }
      }
      return list;
    },
  });
}
