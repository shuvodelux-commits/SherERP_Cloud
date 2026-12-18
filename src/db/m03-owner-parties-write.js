/**
 * M03/ADR-008 Owner unified Party write adapter (create, profile update, role attachment,
 * and duplicate-awareness search).
 * Preserves immutable party_id and source IDs, SQL-time shop_identity + shop_owner_write_grant
 * checks, idempotent operation_id receipts, and zero changes to party_legacy_links.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
import { hashCanonicalOperationIntent } from './operation-intent-fingerprint.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';
import { PARTY_ROLES, readOwnerPartyDetail } from './m03-owner-parties-read.js';
import { recordOwnerSupplierOpening } from './m03-owner-supplier-create.js';
import { addOwnerFinanceTransaction } from './m03-owner-expense-finance.js';

const OPERATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const PARTY_ID_RE = /^PTY-(?:CUS-)?[0-9]{6,}$/;
const NOTE_ID_RE = /^PNT-[A-Za-z0-9_-]{3,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/;
const ROLE_SET = new Set(PARTY_ROLES);
const FINANCE_ROLES = new Set(['Owner', 'Lender', 'Borrower']);

function dhakaTodayIso(ms = Date.now()) {
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function toPaisa(raw) {
  const s = String(raw ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(p) && p >= 0 ? p : null;
}

function cleanText(value, max = 180) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || !value.isWellFormed() || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  return value.trim();
}

function normalizeRoles(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > PARTY_ROLES.length) return null;
  const seen = new Set();
  for (const r of raw) {
    if (typeof r !== 'string' || !ROLE_SET.has(r) || seen.has(r)) return null;
    seen.add(r);
  }
  return PARTY_ROLES.filter(r => seen.has(r));
}

async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

async function authContext(scope, token) {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

const RANGE_ID_QUERIES = Object.freeze({
  'PTY-': `SELECT MAX(CAST(substr(party_id, 5) AS INTEGER)) AS mx FROM parties WHERE party_id GLOB 'PTY-5[0-9][0-9][0-9][0-9][0-9]'`,
  'CUS-': `SELECT MAX(CAST(substr(customer_id, 5) AS INTEGER)) AS mx FROM owner_customer_master WHERE customer_id GLOB 'CUS-5[0-9][0-9][0-9][0-9][0-9]'`,
  'SUP-': `SELECT MAX(CAST(substr(supplier_id, 5) AS INTEGER)) AS mx FROM owner_supplier_master WHERE supplier_id GLOB 'SUP-5[0-9][0-9][0-9][0-9][0-9]'`,
});
const rangeHighWater = new WeakMap();
const MAX_RANGE_ID_RETRIES = 6;

function isRangeIdUniqueError(err) {
  const msg = `${err?.message || ''} ${err?.errstr || ''}`;
  return /UNIQUE constraint failed/i.test(msg) &&
    /(owner_party_create_receipts\.party_id|parties\.party_id|owner_customer_master\.customer_id|owner_supplier_master\.supplier_id)/i.test(msg);
}

async function nextRangeId(db, prefix, minBump = 0) {
  const sql = RANGE_ID_QUERIES[prefix];
  if (!sql) throw new TypeError('Unsupported range prefix');
  const row = await db.prepare(sql).first();
  const dbMax = Number.isSafeInteger(row?.mx) && row.mx >= 500000 ? row.mx : 500000;
  let perDb = rangeHighWater.get(db);
  if (!perDb) {
    perDb = { 'PTY-': 500000, 'CUS-': 500000, 'SUP-': 500000 };
    rangeHighWater.set(db, perDb);
  }
  const next = Math.max(dbMax, perDb[prefix], minBump) + 1;
  if (next > 599999) throw new Error('Party range ID ceiling reached');
  perDb[prefix] = next;
  return prefix + String(next).padStart(6, '0');
}

/**
 * Duplicate-awareness search by normalized name or phone.
 * Surfaces potential matches for human confirmation; NEVER auto-merges identities.
 */
export async function searchOwnerPartyMatches(db, { name = '', phone = '' } = {}) {
  const qName = (cleanText(name, 120) || '').toLowerCase();
  const qPhoneDigits = (cleanText(phone, 40) || '').replace(/\D/g, '');
  if (!qName && qPhoneDigits.length < 4) return [];

  const hasProfiles = await hasTable(db, 'owner_party_profiles');
  const rows = (await db.prepare(hasProfiles
    ? `SELECT p.party_id, p.display_name, COALESCE(pr.name_bn, '') AS name_bn, p.phone, p.address
       FROM parties p
       LEFT JOIN owner_party_profiles pr ON pr.party_id=p.party_id
       WHERE p.status='ACTIVE' LIMIT 1000`
    : `SELECT p.party_id, p.display_name, '' AS name_bn, p.phone, p.address
       FROM parties p WHERE p.status='ACTIVE' LIMIT 1000`
  ).all())?.results || [];

  const matches = [];
  for (const r of rows) {
    const rName = String(r.display_name || '').toLowerCase();
    const rBn = String(r.name_bn || '').toLowerCase();
    const rPhone = String(r.phone || '').replace(/\D/g, '');
    const nameHit = qName.length >= 2 && (rName.includes(qName) || (rBn && rBn.includes(qName)));
    const phoneHit = qPhoneDigits.length >= 4 && rPhone.includes(qPhoneDigits);
    if (!nameHit && !phoneHit) continue;
    matches.push({
      partyId: r.party_id,
      displayName: r.display_name,
      nameBn: r.name_bn || '',
      phone: r.phone || '',
      address: r.address || '',
      matchedBy: nameHit && phoneHit ? 'name+phone' : (phoneHit ? 'phone' : 'name'),
    });
    if (matches.length >= 10) break;
  }
  return matches;
}

/**
 * Create a new unified Party with any non-empty subset of the 7 roles inside one D1 batch.
 * Idempotent by operationId; never touches party_legacy_links so legacy Supplier/Customer
 * CLEAN_SOURCE guards remain intact.
 */
export async function createOwnerParty(scope, { token, ownerSubject, input } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 'invalid', message: 'Invalid Party payload.' };
  }
  const operationId = typeof input.operationId === 'string' && OPERATION_ID.test(input.operationId)
    ? input.operationId
    : null;
  const displayName = cleanText(input.displayName ?? input.name, 120);
  const nameBn = cleanText(input.nameBn ?? '', 120);
  const phone = cleanText(input.phone ?? '', 40);
  const address = cleanText(input.address ?? '', 250);
  const notes = cleanText(input.notes ?? '', 500);
  const fatherName = cleanText(input.fatherName ?? '', 180);
  const relationType = ['Father', 'Husband'].includes(input.relationType) ? input.relationType : 'Father';
  const roles = normalizeRoles(input.roles);

  if (!operationId || !displayName || nameBn === null || phone === null || address === null ||
      notes === null || fatherName === null || !roles) {
    return { status: 'invalid', message: 'Valid operationId, name, and at least one Party role are required.' };
  }
  if (typeof ownerSubject !== 'string' || !ownerSubject.trim()) return { status: 'denied' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const hasReceipts = await hasTable(auth.db, 'owner_party_create_receipts');
  if (!hasReceipts) return { status: 'unsupported', message: 'Unified Party migration 0026 is not installed.' };

  const actorId = 'google:' + ownerSubject.trim();
  const intentHash = await hashCanonicalOperationIntent({
    tenantId: scope.shopId,
    actorId,
    operationType: 'parties.create',
    payload: { displayName, nameBn, phone, address, notes, fatherName, relationType, roles },
  });

  const existingReceipt = await auth.db.prepare(`
    SELECT actor_id, intent_hash, party_id, source_ids_json
    FROM owner_party_create_receipts WHERE operation_id=? LIMIT 1
  `).bind(operationId).first();
  if (existingReceipt) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gate?.allowed !== 1) return { status: 'denied' };
    if (existingReceipt.actor_id !== actorId || existingReceipt.intent_hash !== intentHash) {
      return { status: 'conflict', message: 'Operation ID was already used with different Party details.' };
    }
    return {
      status: 'replayed',
      partyId: existingReceipt.party_id,
      sourceIds: JSON.parse(existingReceipt.source_ids_json || '{}'),
    };
  }

  const supNameKey = displayName.toLowerCase();
  const supUniqueGuard = roles.includes('Supplier')
    ? `AND NOT EXISTS(SELECT 1 FROM owner_supplier_master WHERE name_key=? AND status='Active')`
    : '';
  const supGuardBinds = roles.includes('Supplier') ? [supNameKey] : [];
  const receiptGuard = `EXISTS(SELECT 1 FROM owner_party_create_receipts WHERE operation_id=? AND party_id=?)`;
  const requestedFinanceRoles = roles.filter(r => FINANCE_ROLES.has(r));

  for (let attempt = 0; attempt < MAX_RANGE_ID_RETRIES; attempt += 1) {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const partyId = await nextRangeId(auth.db, 'PTY-');
    const sourceIds = {};

    if (roles.includes('Customer')) {
      sourceIds.Customer = await nextRangeId(auth.db, 'CUS-');
    }
    if (roles.includes('Supplier')) {
      sourceIds.Supplier = await nextRangeId(auth.db, 'SUP-');
    }
    if (roles.includes('Vendor')) {
      sourceIds.Vendor = nextOwnerRecordId('VND-', now);
    }
    let financePersonId = '';
    if (requestedFinanceRoles.length > 0) {
      financePersonId = nextOwnerRecordId('FINP-', now);
      for (const r of requestedFinanceRoles) sourceIds[r] = financePersonId;
    }
    if (roles.includes('Payee')) {
      sourceIds.Payee = nextOwnerRecordId('PAY-', now);
    }

    const cusIdGuard = sourceIds.Customer
      ? `AND NOT EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=?)`
      : '';
    const supIdGuard = sourceIds.Supplier
      ? `AND NOT EXISTS(SELECT 1 FROM owner_supplier_master WHERE supplier_id=?)`
      : '';
    const rangeIdGuardBinds = [];
    if (sourceIds.Customer) rangeIdGuardBinds.push(sourceIds.Customer);
    if (sourceIds.Supplier) rangeIdGuardBinds.push(sourceIds.Supplier);

    const stmts = [
      auth.db.prepare(`
        INSERT INTO owner_party_create_receipts(
          operation_id, actor_id, intent_hash, party_id, source_ids_json, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND NOT EXISTS(SELECT 1 FROM owner_party_create_receipts WHERE operation_id=?)
          AND NOT EXISTS(SELECT 1 FROM parties WHERE party_id=?)
          ${cusIdGuard}
          ${supIdGuard}
          ${supUniqueGuard}
        RETURNING sequence
      `).bind(
        operationId, actorId, intentHash, partyId, JSON.stringify(sourceIds), now,
        ...auth.bindings, operationId, partyId, ...rangeIdGuardBinds, ...supGuardBinds
      ),
      auth.db.prepare(`
        INSERT INTO parties(party_id, display_name, party_kind, phone, address, status, created_at, updated_at)
        SELECT ?, ?, 'UNKNOWN', ?, ?, 'ACTIVE', ?, ?
        WHERE ${auth.sql} AND ${receiptGuard}
      `).bind(partyId, displayName, phone, address, nowIso, nowIso, ...auth.bindings, operationId, partyId),
      auth.db.prepare(`
        INSERT INTO owner_party_profiles(party_id, name_bn, notes, updated_at_ms)
        SELECT ?, ?, ?, ?
        WHERE ${auth.sql} AND ${receiptGuard}
      `).bind(partyId, nameBn, notes, now, ...auth.bindings, operationId, partyId),
    ];

    for (const role of roles) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO party_roles(party_id, role, status, created_at)
          SELECT ?, ?, 'ACTIVE', ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(partyId, role, nowIso, ...auth.bindings, operationId, partyId)
      );
    }

    if (sourceIds.Customer) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_customer_master(
            customer_id, party_id, father_name, relation_type, notes,
            opening_paisa, current_due_paisa, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(sourceIds.Customer, partyId, fatherName, relationType, notes, now, ...auth.bindings, operationId, partyId)
      );
    }

    if (sourceIds.Supplier) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_supplier_master(
            supplier_id, party_id, name_key, notes, opening_paisa, current_due_paisa, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, 0, 0, 'Active', ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(sourceIds.Supplier, partyId, supNameKey, notes, now, ...auth.bindings, operationId, partyId)
      );
    }

    if (sourceIds.Vendor) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_vendors(
            vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(sourceIds.Vendor, displayName, phone, address, notes, now, ...auth.bindings, operationId, partyId),
        auth.db.prepare(`
          INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
          SELECT ?, 'Vendor', ?, ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(partyId, sourceIds.Vendor, now, ...auth.bindings, operationId, partyId)
      );
    }

    if (financePersonId) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_finance_persons(
            person_id, person_name, roles_json, phone, description, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 'Active', ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(financePersonId, displayName, JSON.stringify(requestedFinanceRoles), phone, notes, now, ...auth.bindings, operationId, partyId)
      );
      for (const r of requestedFinanceRoles) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
            SELECT ?, ?, ?, ?
            WHERE ${auth.sql} AND ${receiptGuard}
          `).bind(partyId, r, financePersonId, now, ...auth.bindings, operationId, partyId)
        );
      }
    }

    if (sourceIds.Payee) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_expense_payees(
            payee_id, payee_name, phone, description, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Active', ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(sourceIds.Payee, displayName, phone, notes, now, ...auth.bindings, operationId, partyId),
        auth.db.prepare(`
          INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
          SELECT ?, 'Payee', ?, ?
          WHERE ${auth.sql} AND ${receiptGuard}
        `).bind(partyId, sourceIds.Payee, now, ...auth.bindings, operationId, partyId)
      );
    }

    const gateSelectBinds = [...auth.bindings, partyId];
    const cusTakenExpr = sourceIds.Customer
      ? `EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=?)`
      : `0`;
    if (sourceIds.Customer) gateSelectBinds.push(sourceIds.Customer);
    const supTakenExpr = sourceIds.Supplier
      ? `EXISTS(SELECT 1 FROM owner_supplier_master WHERE supplier_id=?)`
      : `0`;
    if (sourceIds.Supplier) gateSelectBinds.push(sourceIds.Supplier);
    gateSelectBinds.push(operationId);

    stmts.push(
      auth.db.prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM parties WHERE party_id=?) AS party_taken,
          ${cusTakenExpr} AS cus_taken,
          ${supTakenExpr} AS sup_taken,
          r.actor_id, r.intent_hash, r.party_id, r.source_ids_json
        FROM (SELECT 1) gate
        LEFT JOIN owner_party_create_receipts r ON r.operation_id=?
      `).bind(...gateSelectBinds)
    );

    let results;
    try {
      results = await auth.db.batch(stmts);
    } catch (err) {
      if (isRangeIdUniqueError(err) && attempt + 1 < MAX_RANGE_ID_RETRIES) continue;
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Party creation unavailable');
    const gateRow = results[results.length - 1]?.results?.[0];
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length === 1) {
      return { status: 'created', partyId, roles, sourceIds };
    }
    if (gateRow.party_id) {
      if (gateRow.actor_id === actorId && gateRow.intent_hash === intentHash) {
        return {
          status: 'replayed',
          partyId: gateRow.party_id,
          sourceIds: JSON.parse(gateRow.source_ids_json || '{}'),
        };
      }
      return { status: 'conflict', message: 'Operation ID was already used with different Party details.' };
    }
    const idCollided = gateRow.party_taken === 1 || gateRow.cus_taken === 1 || gateRow.sup_taken === 1;
    if (idCollided) {
      if (attempt + 1 < MAX_RANGE_ID_RETRIES) continue;
      return { status: 'conflict', message: 'Concurrent Party ID allocation conflict; please retry.' };
    }
    return { status: 'conflict', message: 'An active Supplier with this name already exists.' };
  }
  return { status: 'conflict', message: 'Concurrent Party ID allocation conflict; please retry.' };
}

/**
 * Update an existing Party's contact/Bangla profile and/or attach additional roles
 * on the SAME immutable party_id without rekeying existing source IDs or netting balances.
 */
export async function updateOwnerParty(scope, { token, ownerSubject, partyId, payload } = {}) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Invalid Party ID.' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid Party update payload.' };
  }
  if (typeof ownerSubject !== 'string' || !ownerSubject.trim()) return { status: 'denied' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const existing = await readOwnerPartyDetail(auth.db, partyId);
  if (!existing) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  const partyExists = await auth.db.prepare(`SELECT 1 AS ok FROM parties WHERE party_id=? AND status='ACTIVE' LIMIT 1`).bind(partyId).first();
  if (partyExists?.ok !== 1) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1
      ? { status: 'conflict', message: 'Standalone legacy record must be migrated before multi-role editing.' }
      : { status: 'denied' };
  }

  const displayName = payload.displayName !== undefined || payload.name !== undefined
    ? cleanText(payload.displayName ?? payload.name, 120)
    : existing.displayName;
  const nameBn = payload.nameBn !== undefined ? cleanText(payload.nameBn, 120) : (existing.nameBn || '');
  const phone = payload.phone !== undefined ? cleanText(payload.phone, 40) : (existing.phone || '');
  const address = payload.address !== undefined ? cleanText(payload.address, 250) : (existing.address || '');
  const notes = payload.notes !== undefined ? cleanText(payload.notes, 500) : (existing.notes || '');
  const fatherName = payload.fatherName !== undefined ? cleanText(payload.fatherName, 180) : (existing.fatherName || '');
  const relationType = payload.relationType !== undefined
    ? (['Father', 'Husband'].includes(payload.relationType) ? payload.relationType : null)
    : (existing.relationType || 'Father');

  if (!displayName || nameBn === null || phone === null || address === null ||
      notes === null || fatherName === null || relationType === null) {
    return { status: 'invalid', message: 'Valid Party profile fields are required.' };
  }

  let attachRoles = [];
  if (payload.attachRoles !== undefined) {
    if (!Array.isArray(payload.attachRoles) || payload.attachRoles.some(r => typeof r !== 'string' || !ROLE_SET.has(r))) {
      return { status: 'invalid', message: 'Invalid role in attachRoles.' };
    }
    attachRoles = PARTY_ROLES.filter(r => payload.attachRoles.includes(r) && !existing.roles.includes(r));
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const hasProfiles = await hasTable(auth.db, 'owner_party_profiles');
  const hasRoleLinks = await hasTable(auth.db, 'owner_party_role_links');
  if (attachRoles.some(r => r !== 'Customer' && r !== 'Supplier') && !hasRoleLinks) {
    return { status: 'unsupported', message: 'Unified Party migration 0026 is required to attach Vendor/Finance/Payee roles.' };
  }

  const supNameKey = displayName.toLowerCase();

  if (existing.roles.includes('Supplier') || attachRoles.includes('Supplier')) {
    const dup = await auth.db.prepare(`
      SELECT supplier_id FROM owner_supplier_master
      WHERE name_key=? AND status='Active' AND party_id != ? LIMIT 1
    `).bind(supNameKey, partyId).first();
    if (dup) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      return gate?.allowed === 1
        ? { status: 'conflict', message: 'Another active Supplier already uses this name.' }
        : { status: 'denied' };
    }
  }

  const attachFinRoles = attachRoles.filter(r => FINANCE_ROLES.has(r));
  const existingFinRole = existing.roles.find(r => FINANCE_ROLES.has(r));
  const existingFinPersonId = existingFinRole ? existing.sourceIds[existingFinRole] : '';
  const needsRangeRetry = attachRoles.includes('Customer') || attachRoles.includes('Supplier');
  const maxAttempts = needsRangeRetry ? MAX_RANGE_ID_RETRIES : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const nextSourceIds = { ...existing.sourceIds };
    if (attachRoles.includes('Customer')) {
      nextSourceIds.Customer = await nextRangeId(auth.db, 'CUS-');
    }
    if (attachRoles.includes('Supplier')) {
      nextSourceIds.Supplier = await nextRangeId(auth.db, 'SUP-');
    }
    if (attachRoles.includes('Vendor')) {
      nextSourceIds.Vendor = nextOwnerRecordId('VND-', now);
    }
    let newFinPersonId = '';
    if (attachFinRoles.length > 0) {
      if (existingFinPersonId) {
        for (const r of attachFinRoles) nextSourceIds[r] = existingFinPersonId;
      } else {
        newFinPersonId = nextOwnerRecordId('FINP-', now);
        for (const r of attachFinRoles) nextSourceIds[r] = newFinPersonId;
      }
    }
    if (attachRoles.includes('Payee')) {
      nextSourceIds.Payee = nextOwnerRecordId('PAY-', now);
    }

    const stmts = [
      auth.db.prepare(`
        UPDATE parties SET display_name=?, phone=?, address=?, updated_at=?
        WHERE party_id=? AND status='ACTIVE' AND ${auth.sql}
        RETURNING party_id
      `).bind(displayName, phone, address, nowIso, partyId, ...auth.bindings),
    ];

    if (hasProfiles) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_party_profiles(party_id, name_bn, notes, updated_at_ms)
          SELECT ?, ?, ?, ? WHERE ${auth.sql}
          ON CONFLICT(party_id) DO UPDATE SET
            name_bn=excluded.name_bn, notes=excluded.notes, updated_at_ms=excluded.updated_at_ms
        `).bind(partyId, nameBn, notes, now, ...auth.bindings)
      );
    }

    if (existing.sourceIds.Customer) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_customer_master SET father_name=?, relation_type=?, notes=?
          WHERE customer_id=? AND party_id=? AND ${auth.sql}
        `).bind(fatherName, relationType, notes, existing.sourceIds.Customer, partyId, ...auth.bindings)
      );
    }
    if (existing.sourceIds.Supplier) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_supplier_master SET name_key=?, notes=?
          WHERE supplier_id=? AND party_id=? AND ${auth.sql}
        `).bind(supNameKey, notes, existing.sourceIds.Supplier, partyId, ...auth.bindings)
      );
    }
    if (existing.sourceIds.Vendor) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_vendors SET vendor_name=?, phone=?, address=?, notes=?
          WHERE vendor_id=? AND ${auth.sql}
        `).bind(displayName, phone, address, notes, existing.sourceIds.Vendor, ...auth.bindings)
      );
    }
    if (existingFinPersonId) {
      const mergedFinRoles = PARTY_ROLES.filter(
        r => FINANCE_ROLES.has(r) && (existing.roles.includes(r) || attachFinRoles.includes(r))
      );
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_finance_persons SET person_name=?, phone=?, description=?, roles_json=?
          WHERE person_id=? AND ${auth.sql}
        `).bind(displayName, phone, notes, JSON.stringify(mergedFinRoles), existingFinPersonId, ...auth.bindings)
      );
    }
    if (existing.sourceIds.Payee) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_expense_payees SET payee_name=?, phone=?, description=?
          WHERE payee_id=? AND ${auth.sql}
        `).bind(displayName, phone, notes, existing.sourceIds.Payee, ...auth.bindings)
      );
    }

    for (const role of attachRoles) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO party_roles(party_id, role, status, created_at)
          SELECT ?, ?, 'ACTIVE', ? WHERE ${auth.sql}
          ON CONFLICT(party_id, role) DO UPDATE SET status='ACTIVE'
        `).bind(partyId, role, nowIso, ...auth.bindings)
      );
    }

    if (attachRoles.includes('Customer')) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_customer_master(
            customer_id, party_id, father_name, relation_type, notes,
            opening_paisa, current_due_paisa, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${auth.sql}
        `).bind(nextSourceIds.Customer, partyId, fatherName, relationType, notes, now, ...auth.bindings)
      );
    }
    if (attachRoles.includes('Supplier')) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_supplier_master(
            supplier_id, party_id, name_key, notes, opening_paisa, current_due_paisa, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${auth.sql}
        `).bind(nextSourceIds.Supplier, partyId, supNameKey, notes, now, ...auth.bindings)
      );
    }
    if (attachRoles.includes('Vendor')) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_vendors(
            vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${auth.sql}
        `).bind(nextSourceIds.Vendor, displayName, phone, address, notes, now, ...auth.bindings),
        auth.db.prepare(`
          INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
          SELECT ?, 'Vendor', ?, ? WHERE ${auth.sql}
        `).bind(partyId, nextSourceIds.Vendor, now, ...auth.bindings)
      );
    }
    if (attachFinRoles.length > 0) {
      const finId = existingFinPersonId || newFinPersonId;
      if (newFinPersonId) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_finance_persons(
              person_id, person_name, roles_json, phone, description, status, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, 'Active', ? WHERE ${auth.sql}
          `).bind(newFinPersonId, displayName, JSON.stringify(attachFinRoles), phone, notes, now, ...auth.bindings)
        );
      }
      for (const r of attachFinRoles) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
            SELECT ?, ?, ?, ? WHERE ${auth.sql}
          `).bind(partyId, r, finId, now, ...auth.bindings)
        );
      }
    }
    if (attachRoles.includes('Payee')) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_expense_payees(
            payee_id, payee_name, phone, description, status, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Active', ? WHERE ${auth.sql}
        `).bind(nextSourceIds.Payee, displayName, phone, notes, now, ...auth.bindings),
        auth.db.prepare(`
          INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
          SELECT ?, 'Payee', ?, ? WHERE ${auth.sql}
        `).bind(partyId, nextSourceIds.Payee, now, ...auth.bindings)
      );
    }

    stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

    let results;
    try {
      results = await auth.db.batch(stmts);
    } catch (err) {
      if (needsRangeRetry && isRangeIdUniqueError(err) && attempt + 1 < maxAttempts) continue;
      throw err;
    }
    if (results.some(r => r?.success !== true)) throw new Error('Party update unavailable');
    if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) return { status: 'not-found' };

    return {
      status: 'updated',
      partyId,
      roles: PARTY_ROLES.filter(r => existing.roles.includes(r) || attachRoles.includes(r)),
      sourceIds: nextSourceIds,
    };
  }
  return { status: 'conflict', message: 'Concurrent Party ID allocation conflict; please retry.' };
}

/**
 * Add a persistent timestamped note on any Party (all 7 roles supported).
 * Requires migration 0028 (owner_party_notes). Zero query parameters.
 */
export async function addOwnerPartyNote(scope, { token, ownerSubject, partyId, role = '', text, date } = {}) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Invalid Party ID.' };
  }
  const cleanRole = typeof role === 'string' && role.trim() ? role.trim() : '';
  if (cleanRole && !ROLE_SET.has(cleanRole)) {
    return { status: 'invalid', message: 'Invalid Party role.' };
  }
  const noteText = cleanText(text, 500);
  if (!noteText) {
    return { status: 'invalid', message: 'Note text is required (1–500 characters).' };
  }
  const now = Date.now();
  const noteDate = typeof date === 'string' && DATE_RE.test(date.trim()) ? date.trim() : dhakaTodayIso(now);

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (!await hasTable(auth.db, 'owner_party_notes')) {
    return { status: 'unavailable', message: 'Party notes require migration 0028.' };
  }

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }

  const noteId = nextOwnerRecordId('PNT-');
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_party_notes(
        note_id, party_id, role_scope, note_text, note_date, actor_id, created_at_ms, updated_at_ms, is_deleted
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0 WHERE ${auth.sql}
      RETURNING note_id
    `).bind(noteId, partyId, cleanRole, noteText, noteDate, actorId, now, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Party note save unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'denied' };

  return {
    status: 'created',
    note: {
      noteId,
      partyId,
      roleScope: cleanRole,
      text: noteText,
      date: noteDate,
      createdAtMs: now,
      updatedAtMs: now,
    },
  };
}

/**
 * Edit an existing persistent Party note.
 */
export async function updateOwnerPartyNote(scope, { token, partyId, noteId, text } = {}) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Invalid Party ID.' };
  }
  if (typeof noteId !== 'string' || !NOTE_ID_RE.test(noteId)) {
    return { status: 'invalid', message: 'Invalid Note ID.' };
  }
  const noteText = cleanText(text, 500);
  if (!noteText) {
    return { status: 'invalid', message: 'Note text is required (1–500 characters).' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (!await hasTable(auth.db, 'owner_party_notes')) {
    return { status: 'unavailable', message: 'Party notes require migration 0028.' };
  }

  const now = Date.now();
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_party_notes
      SET note_text=?, updated_at_ms=?
      WHERE note_id=? AND party_id=? AND is_deleted=0 AND ${auth.sql}
      RETURNING note_id, role_scope, note_date, created_at_ms, updated_at_ms
    `).bind(noteText, now, noteId, partyId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Party note update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  const row = upd.results?.[0];
  if (!row) return { status: 'not-found' };

  return {
    status: 'updated',
    note: {
      noteId: row.note_id,
      partyId,
      roleScope: row.role_scope || '',
      text: noteText,
      date: row.note_date,
      createdAtMs: Number(row.created_at_ms || 0),
      updatedAtMs: Number(row.updated_at_ms || now),
    },
  };
}

/**
 * Delete (soft-archive) a Party note.
 */
export async function deleteOwnerPartyNote(scope, { token, partyId, noteId } = {}) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Invalid Party ID.' };
  }
  if (typeof noteId !== 'string' || !NOTE_ID_RE.test(noteId)) {
    return { status: 'invalid', message: 'Invalid Note ID.' };
  }

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  if (!await hasTable(auth.db, 'owner_party_notes')) {
    return { status: 'unavailable', message: 'Party notes require migration 0028.' };
  }

  const now = Date.now();
  const [del, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_party_notes
      SET is_deleted=1, updated_at_ms=?
      WHERE note_id=? AND party_id=? AND is_deleted=0 AND ${auth.sql}
      RETURNING note_id
    `).bind(now, noteId, partyId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('Party note delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'not-found' };
  return { status: 'deleted', noteId };
}

/**
 * Set or update role-specific Opening Balance on a Party.
 * - Customer: updates owner_customer_master.opening_paisa & current_due_paisa atomically.
 * - Supplier: delegates to immutable recordOwnerSupplierOpening.
 * - Owner/Lender/Borrower: posts historical opening finance transaction (no Cash/Bank impact).
 * - Vendor: updates payable_paisa or receivable_paisa atomically.
 */
export async function setOwnerPartyOpening(scope, { token, ownerSubject, partyId, payload } = {}) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Invalid Party ID.' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Invalid opening balance payload.' };
  }
  const role = typeof payload.role === 'string' ? payload.role.trim() : '';
  if (!ROLE_SET.has(role)) return { status: 'invalid', message: 'Valid Party role is required.' };
  const side = payload.side === 'payable' || payload.side === 'receivable' ? payload.side : '';
  const paisa = toPaisa(payload.amount);
  if (paisa === null) return { status: 'invalid', message: 'Opening amount must be a valid non-negative number.' };
  const date = typeof payload.date === 'string' && DATE_RE.test(payload.date.trim())
    ? payload.date.trim()
    : dhakaTodayIso();
  const notes = cleanText(payload.notes ?? '', 250);
  if (notes === null) return { status: 'invalid', message: 'Invalid opening balance notes.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party || !party.roles.includes(role)) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  const sourceId = party.sourceIds[role] || '';
  if (!sourceId) return { status: 'not-found' };

  if (role === 'Payee') {
    return { status: 'invalid', message: 'Payee is an expense identity and does not carry an opening debt balance.' };
  }

  if (role === 'Supplier') {
    if (paisa === 0) return { status: 'invalid', message: 'Enter a non-zero opening amount for Supplier.' };
    const signedStr = (side === 'receivable' ? '-' : '') + (paisa / 100).toFixed(2);
    const opId = typeof payload.operationId === 'string' && OPERATION_ID.test(payload.operationId)
      ? payload.operationId
      : crypto.randomUUID();
    const res = await recordOwnerSupplierOpening(scope, {
      token,
      ownerSubject,
      supplierId: sourceId,
      operationId: opId,
      openingBalance: signedStr,
    });
    if (res.status === 'created' || res.status === 'recorded' || res.status === 'replayed') {
      return { status: 'updated', partyId, role, openingPaisa: side === 'receivable' ? -paisa : paisa };
    }
    return res.status === 'conflict'
      ? { status: 'conflict', message: 'Supplier opening is already recorded or transactions exist.' }
      : res;
  }

  if (FINANCE_ROLES.has(role)) {
    if (paisa <= 0) return { status: 'invalid', message: 'Enter a positive opening amount.' };
    const txType = role === 'Owner' ? 'Opening Owner Capital'
      : (role === 'Lender' ? 'Opening Loan' : 'Opening Borrower Loan');
    const res = await addOwnerFinanceTransaction(scope, {
      token,
      ownerSubject,
      payload: {
        personId: sourceId,
        roleType: role,
        type: txType,
        amount: (paisa / 100).toFixed(2),
        paymentMethod: 'Cash',
        date,
        notes: notes || 'Opening balance',
      },
    });
    if (res.status === 'created') {
      return { status: 'updated', partyId, role, openingPaisa: paisa };
    }
    return res;
  }

  if (role === 'Customer') {
    if (!await hasTable(auth.db, 'owner_customer_openings')) {
      return { status: 'unavailable', message: 'Customer opening balances require migration 0028.' };
    }
    const signedPaisa = side === 'payable' ? -paisa : paisa;
    const now = Date.now();
    const actorId = 'google:' + String(ownerSubject || 'owner');
    const [upd, gate] = await auth.db.batch([
      auth.db.prepare(`
        INSERT INTO owner_customer_openings(customer_id, signed_opening_paisa, as_of_date, notes_text, actor_id, updated_at_ms)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=?)
        ON CONFLICT(customer_id) DO UPDATE
          SET signed_opening_paisa = excluded.signed_opening_paisa,
              as_of_date = excluded.as_of_date,
              notes_text = excluded.notes_text,
              actor_id = excluded.actor_id,
              updated_at_ms = excluded.updated_at_ms
          WHERE ${auth.sql}
        RETURNING customer_id
      `).bind(sourceId, signedPaisa, date, notes, actorId, now, ...auth.bindings, sourceId, ...auth.bindings),
      auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
    ]);
    if (!upd?.success || !gate?.success) throw new Error('Customer opening update unavailable');
    if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (!upd.results?.length) return { status: 'not-found' };
    return { status: 'updated', partyId, role, openingPaisa: signedPaisa };
  }

  // Vendor opening balance (independent gross payable or receivable side)
  const col = side === 'receivable' ? 'receivable_paisa' : 'payable_paisa';
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_vendors SET ${col}=? WHERE vendor_id=? AND ${auth.sql} RETURNING vendor_id
    `).bind(paisa, sourceId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Vendor opening update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', partyId, role, openingPaisa: paisa };
}

/**
 * Archive/delete an unused Party (all linked role balances must be 0 and no active
 * V1/V2 purchases, sales, payments, cheques, or ledger rows exist). Logs an immutable
 * audit snapshot into owner_delete_log.
 */
export async function deleteOwnerParty(scope, { token, ownerSubject, partyId, reason = '' } = {}) {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    return { status: 'invalid', message: 'Invalid Party ID.' };
  }
  const cleanReason = cleanText(reason || 'Deleted from Parties & Ledger', 250);
  if (cleanReason === null) return { status: 'invalid', message: 'Invalid delete reason.' };

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const preGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
  if (preGate?.allowed !== 1) return { status: 'denied' };

  const party = await readOwnerPartyDetail(auth.db, partyId);
  if (!party) {
    return { status: 'not-found' };
  }

  // Never delete a Party with non-zero balances on any role (preserves accounting conservation)
  for (const b of (party.roleBalances || [])) {
    if (Number(b.receivablePaisa || 0) > 0 || Number(b.payablePaisa || 0) > 0) {
      return {
        status: 'conflict',
        message: `Cannot delete ${party.displayName}: ${b.role} balance is non-zero. Settle balances first.`,
      };
    }
  }

  // Check active financial transaction history across V1 & V2 ledgers, invoices, payments, and cheques
  const [
    hasCusL, hasPur, hasVL, hasFT, hasExp, hasDelLog, hasNotes,
    hasV2Sales, hasV2Pur, hasV2SupPay, hasCheques,
  ] = await Promise.all([
    hasTable(auth.db, 'owner_customer_ledger'),
    hasTable(auth.db, 'owner_mvp_purchase_receipts'),
    hasTable(auth.db, 'owner_vendor_ledger'),
    hasTable(auth.db, 'owner_finance_transactions'),
    hasTable(auth.db, 'owner_expenses'),
    hasTable(auth.db, 'owner_delete_log'),
    hasTable(auth.db, 'owner_party_notes'),
    hasTable(auth.db, 'owner_v2_sales'),
    hasTable(auth.db, 'owner_v2_purchases'),
    hasTable(auth.db, 'owner_v2_supplier_payments'),
    hasTable(auth.db, 'owner_cheques'),
  ]);
  if (party.sourceIds.Customer && hasCusL) {
    const cRow = await auth.db.prepare(
      `SELECT 1 AS ok FROM owner_customer_ledger WHERE customer_id=? AND status='Active' LIMIT 1`
    ).bind(party.sourceIds.Customer).first();
    if (cRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with active Customer ledger history.' };
  }
  if (hasV2Sales) {
    const cusIds = [...new Set([party.sourceIds.Customer, partyId].filter(Boolean))];
    if (cusIds.length > 0) {
      const v2sRow = await auth.db.prepare(
        `SELECT 1 AS ok FROM owner_v2_sales WHERE customer_id IN (${cusIds.map(() => '?').join(',')}) AND status='Posted' LIMIT 1`
      ).bind(...cusIds).first();
      if (v2sRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with posted V2 Sales invoices.' };
    }
  }
  if (party.sourceIds.Supplier && hasPur) {
    const sRow = await auth.db.prepare(
      `SELECT 1 AS ok FROM owner_mvp_purchase_receipts WHERE supplier_id=? LIMIT 1`
    ).bind(party.sourceIds.Supplier).first();
    if (sRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with recorded Purchase receipts.' };
  }
  if (hasV2Pur) {
    const supIds = [...new Set([party.sourceIds.Supplier, partyId].filter(Boolean))];
    if (supIds.length > 0) {
      const v2pRow = await auth.db.prepare(
        `SELECT 1 AS ok FROM owner_v2_purchases WHERE supplier_id IN (${supIds.map(() => '?').join(',')}) AND status='Posted' LIMIT 1`
      ).bind(...supIds).first();
      if (v2pRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with posted V2 Purchases.' };
    }
  }
  if (hasV2SupPay) {
    const supIds = [...new Set([party.sourceIds.Supplier, partyId].filter(Boolean))];
    if (supIds.length > 0) {
      const v2spRow = await auth.db.prepare(
        `SELECT 1 AS ok FROM owner_v2_supplier_payments WHERE supplier_id IN (${supIds.map(() => '?').join(',')}) AND status='Posted' LIMIT 1`
      ).bind(...supIds).first();
      if (v2spRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with posted Supplier Payments.' };
    }
  }
  if (party.sourceIds.Vendor && hasVL) {
    const vRow = await auth.db.prepare(
      `SELECT 1 AS ok FROM owner_vendor_ledger WHERE vendor_id=? AND status='Active' LIMIT 1`
    ).bind(party.sourceIds.Vendor).first();
    if (vRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with active Vendor ledger entries.' };
  }
  const finId = party.sourceIds.Owner || party.sourceIds.Lender || party.sourceIds.Borrower || '';
  if (finId && hasFT) {
    const fRow = await auth.db.prepare(
      `SELECT 1 AS ok FROM owner_finance_transactions WHERE person_id=? AND status='Active' LIMIT 1`
    ).bind(finId).first();
    if (fRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with active Finance transactions.' };
  }
  if (party.sourceIds.Payee && hasExp) {
    const eRow = await auth.db.prepare(
      `SELECT 1 AS ok FROM owner_expenses WHERE payee_id=? AND status='Active' LIMIT 1`
    ).bind(party.sourceIds.Payee).first();
    if (eRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with recorded Expenses.' };
  }
  if (hasCheques) {
    const allIds = [...new Set([
      partyId,
      party.sourceIds.Customer,
      party.sourceIds.Supplier,
      party.sourceIds.Vendor,
      finId,
      party.sourceIds.Payee,
    ].filter(Boolean))];
    if (allIds.length > 0) {
      const chqRow = await auth.db.prepare(
        `SELECT 1 AS ok FROM owner_cheques WHERE party_id IN (${allIds.map(() => '?').join(',')}) AND status NOT IN ('Cancelled','Stopped') LIMIT 1`
      ).bind(...allIds).first();
      if (chqRow?.ok === 1) return { status: 'conflict', message: 'Cannot delete Party with active or cleared Cheques.' };
    }
  }

  const now = Date.now();
  const today = dhakaTodayIso(now);
  const nowIso = new Date(now).toISOString();
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const stmts = [];

  if (hasDelLog) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'parties', ?, ?, 0, ?, ?, ?, ?, ? WHERE ${auth.sql}
      `).bind(
        nextOwnerRecordId('DEL-'), partyId, today, party.displayName,
        cleanReason, JSON.stringify({ partyId, roles: party.roles, sourceIds: party.sourceIds }),
        actorId, now, ...auth.bindings
      )
    );
  }

  // Check if a `parties` master row exists (unified PTY-500001+ / legacy PTY-)
  const hasMasterRow = await auth.db.prepare(
    `SELECT 1 AS ok FROM parties WHERE party_id=? LIMIT 1`
  ).bind(partyId).first();
  if (hasMasterRow?.ok === 1) {
    stmts.push(
      auth.db.prepare(`UPDATE parties SET status='INACTIVE', updated_at=? WHERE party_id=? AND ${auth.sql}`)
        .bind(nowIso, partyId, ...auth.bindings)
    );
  }
  if (party.sourceIds.Customer) {
    stmts.push(
      auth.db.prepare(`UPDATE owner_customer_master SET status='Inactive' WHERE customer_id=? AND ${auth.sql}`)
        .bind(party.sourceIds.Customer, ...auth.bindings)
    );
  }
  if (party.sourceIds.Supplier) {
    stmts.push(
      auth.db.prepare(`UPDATE owner_supplier_master SET status='Inactive' WHERE supplier_id=? AND ${auth.sql}`)
        .bind(party.sourceIds.Supplier, ...auth.bindings)
    );
  }
  if (party.sourceIds.Vendor) {
    stmts.push(
      hasMasterRow?.ok === 1
        ? auth.db.prepare(`UPDATE owner_vendors SET status='Inactive' WHERE vendor_id=? AND ${auth.sql}`).bind(party.sourceIds.Vendor, ...auth.bindings)
        : auth.db.prepare(`DELETE FROM owner_vendors WHERE vendor_id=? AND ${auth.sql}`).bind(party.sourceIds.Vendor, ...auth.bindings)
    );
  }
  if (finId) {
    stmts.push(
      hasMasterRow?.ok === 1
        ? auth.db.prepare(`UPDATE owner_finance_persons SET status='Inactive' WHERE person_id=? AND ${auth.sql}`).bind(finId, ...auth.bindings)
        : auth.db.prepare(`DELETE FROM owner_finance_persons WHERE person_id=? AND ${auth.sql}`).bind(finId, ...auth.bindings)
    );
  }
  if (party.sourceIds.Payee) {
    stmts.push(
      hasMasterRow?.ok === 1
        ? auth.db.prepare(`UPDATE owner_expense_payees SET status='Inactive' WHERE payee_id=? AND ${auth.sql}`).bind(party.sourceIds.Payee, ...auth.bindings)
        : auth.db.prepare(`DELETE FROM owner_expense_payees WHERE payee_id=? AND ${auth.sql}`).bind(party.sourceIds.Payee, ...auth.bindings)
    );
  }
  if (hasNotes) {
    stmts.push(
      auth.db.prepare(`UPDATE owner_party_notes SET is_deleted=1, updated_at_ms=? WHERE party_id=? AND is_deleted=0 AND ${auth.sql}`)
        .bind(now, partyId, ...auth.bindings)
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (results.some(r => r?.success !== true)) throw new Error('Party delete unavailable');
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'deleted', partyId };
}
