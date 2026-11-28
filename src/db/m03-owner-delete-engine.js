/**
 * M03/M08 Owner DeleteEngine edit/correction D1 adapter for all 10 editable record kinds.
 * Enforces SQL-time shop_identity + shop_owner_write_grant checks and records immutable audit rows.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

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

const RECORD_ID_RE = /^[A-Za-z0-9_-]{3,40}$/;

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value, max = 250) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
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

export async function readOwnerRecordForEdit(db, kind, recordId) {
  if (!EDITABLE_KINDS.has(kind)) throw new TypeError('Unsupported edit kind');
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) throw new TypeError('Invalid record ID');

  if (kind === 'customer-payment') {
    if (!await hasTable(db, 'owner_customer_ledger')) return null;
    const r = await db.prepare(`
      SELECT entry_id, customer_id, entry_date, entry_type, credit_paisa, discount_paisa, payment_method, notes_text
      FROM owner_customer_ledger WHERE entry_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    return r ? { recordId: r.entry_id, kind, record: { ...r, amount: r.credit_paisa / 100, discount: r.discount_paisa / 100 } } : null;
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
      SELECT finance_id, tx_date, person_id, role_type, tx_type, amount_paisa, payment_method, reference_text, notes_text
      FROM owner_finance_transactions WHERE finance_id=? AND status='Active' LIMIT 1
    `).bind(recordId).first();
    return r ? { recordId: r.finance_id, kind, record: { ...r, amount: r.amount_paisa / 100 } } : null;
  }

  // All 7 vendor-* kinds resolve against owner_vendor_ledger
  if (!await hasTable(db, 'owner_vendor_ledger')) return null;
  const r = await db.prepare(`
    SELECT entry_id, vendor_id, entry_date, entry_type, amount_paisa, payment_method, items_json, notes_text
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

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_delete_engine_audit(audit_id, entity_kind, record_id, reason_text, payload_json, actor_id, created_at_ms)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${AUTH}
      RETURNING audit_id
    `).bind(auditId, kind, recordId, reason, JSON.stringify(payload), actorId, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Edit engine update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'updated', kind, recordId, auditId };
}
