/**
 * M03/ADR-008 Owner unified Party write adapter (create, profile update, role attachment,
 * and duplicate-awareness search).
 * Preserves immutable party_id and source IDs, SQL-time shop_identity + shop_owner_write_grant
 * checks, idempotent operation_id receipts, and zero changes to party_legacy_links.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';
import { hashCanonicalOperationIntent } from './operation-intent-fingerprint.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';
import { PARTY_ROLES, readOwnerPartyDetail } from './m03-owner-parties-read.js';

const OPERATION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const PARTY_ID_RE = /^PTY-(?:CUS-)?[0-9]{6,}$/;
const ROLE_SET = new Set(PARTY_ROLES);
const FINANCE_ROLES = new Set(['Owner', 'Lender', 'Borrower']);

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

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
  if (typeof scope?.shopDb?.batch !== 'function') return null;
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  return {
    db: scope.shopDb,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, digest],
  };
}

async function nextRangeId(db, table, col, prefix) {
  const glob = prefix + '5[0-9][0-9][0-9][0-9][0-9]';
  const row = await db.prepare(`
    SELECT MAX(CAST(substr(${col}, ${prefix.length + 1}) AS INTEGER)) AS mx
    FROM ${table} WHERE ${col} GLOB ?
  `).bind(glob).first();
  const base = Number.isSafeInteger(row?.mx) && row.mx >= 500000 ? row.mx : 500000;
  return prefix + String(base + 1).padStart(6, '0');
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
    const gate = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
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

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const partyId = await nextRangeId(auth.db, 'parties', 'party_id', 'PTY-');
  const sourceIds = {};

  if (roles.includes('Customer')) {
    sourceIds.Customer = await nextRangeId(auth.db, 'owner_customer_master', 'customer_id', 'CUS-');
  }
  if (roles.includes('Supplier')) {
    sourceIds.Supplier = await nextRangeId(auth.db, 'owner_supplier_master', 'supplier_id', 'SUP-');
  }
  if (roles.includes('Vendor')) {
    sourceIds.Vendor = nextOwnerRecordId('VND-', now);
  }
  const requestedFinanceRoles = roles.filter(r => FINANCE_ROLES.has(r));
  let financePersonId = '';
  if (requestedFinanceRoles.length > 0) {
    financePersonId = nextOwnerRecordId('FINP-', now);
    for (const r of requestedFinanceRoles) sourceIds[r] = financePersonId;
  }
  if (roles.includes('Payee')) {
    sourceIds.Payee = nextOwnerRecordId('PAY-', now);
  }

  const supNameKey = displayName.toLowerCase();
  const supUniqueGuard = roles.includes('Supplier')
    ? `AND NOT EXISTS(SELECT 1 FROM owner_supplier_master WHERE name_key=? AND status='Active')`
    : '';
  const supGuardBinds = roles.includes('Supplier') ? [supNameKey] : [];
  const receiptGuard = `EXISTS(SELECT 1 FROM owner_party_create_receipts WHERE operation_id=? AND party_id=?)`;

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_party_create_receipts(
        operation_id, actor_id, intent_hash, party_id, source_ids_json, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?
      WHERE ${AUTH}
        AND NOT EXISTS(SELECT 1 FROM owner_party_create_receipts WHERE operation_id=?)
        AND NOT EXISTS(SELECT 1 FROM parties WHERE party_id=?)
        ${supUniqueGuard}
      RETURNING sequence
    `).bind(
      operationId, actorId, intentHash, partyId, JSON.stringify(sourceIds), now,
      ...auth.bindings, operationId, partyId, ...supGuardBinds
    ),
    auth.db.prepare(`
      INSERT INTO parties(party_id, display_name, party_kind, phone, address, status, created_at, updated_at)
      SELECT ?, ?, 'UNKNOWN', ?, ?, 'ACTIVE', ?, ?
      WHERE ${AUTH} AND ${receiptGuard}
    `).bind(partyId, displayName, phone, address, nowIso, nowIso, ...auth.bindings, operationId, partyId),
    auth.db.prepare(`
      INSERT INTO owner_party_profiles(party_id, name_bn, notes, updated_at_ms)
      SELECT ?, ?, ?, ?
      WHERE ${AUTH} AND ${receiptGuard}
    `).bind(partyId, nameBn, notes, now, ...auth.bindings, operationId, partyId),
  ];

  for (const role of roles) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO party_roles(party_id, role, status, created_at)
        SELECT ?, ?, 'ACTIVE', ?
        WHERE ${AUTH} AND ${receiptGuard}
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
        WHERE ${AUTH} AND ${receiptGuard}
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
        WHERE ${AUTH} AND ${receiptGuard}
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
        WHERE ${AUTH} AND ${receiptGuard}
      `).bind(sourceIds.Vendor, displayName, phone, address, notes, now, ...auth.bindings, operationId, partyId),
      auth.db.prepare(`
        INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
        SELECT ?, 'Vendor', ?, ?
        WHERE ${AUTH} AND ${receiptGuard}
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
        WHERE ${AUTH} AND ${receiptGuard}
      `).bind(financePersonId, displayName, JSON.stringify(requestedFinanceRoles), phone, notes, now, ...auth.bindings, operationId, partyId)
    );
    for (const r of requestedFinanceRoles) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
          SELECT ?, ?, ?, ?
          WHERE ${AUTH} AND ${receiptGuard}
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
        WHERE ${AUTH} AND ${receiptGuard}
      `).bind(sourceIds.Payee, displayName, phone, notes, now, ...auth.bindings, operationId, partyId),
      auth.db.prepare(`
        INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
        SELECT ?, 'Payee', ?, ?
        WHERE ${AUTH} AND ${receiptGuard}
      `).bind(partyId, sourceIds.Payee, now, ...auth.bindings, operationId, partyId)
    );
  }

  stmts.push(
    auth.db.prepare(`
      SELECT ${AUTH} AS allowed,
        r.actor_id, r.intent_hash, r.party_id, r.source_ids_json
      FROM (SELECT 1) gate
      LEFT JOIN owner_party_create_receipts r ON r.operation_id=?
    `).bind(...auth.bindings, operationId)
  );

  const results = await auth.db.batch(stmts);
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
  return { status: 'conflict', message: 'An active Supplier with this name already exists.' };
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
    const gate = await auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found' } : { status: 'denied' };
  }
  const partyExists = await auth.db.prepare(`SELECT 1 AS ok FROM parties WHERE party_id=? LIMIT 1`).bind(partyId).first();
  if (partyExists?.ok !== 1) {
    return { status: 'conflict', message: 'Standalone legacy record must be migrated before multi-role editing.' };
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

  const nextSourceIds = { ...existing.sourceIds };
  const supNameKey = displayName.toLowerCase();

  if (existing.roles.includes('Supplier') || attachRoles.includes('Supplier')) {
    const dup = await auth.db.prepare(`
      SELECT supplier_id FROM owner_supplier_master
      WHERE name_key=? AND status='Active' AND party_id != ? LIMIT 1
    `).bind(supNameKey, partyId).first();
    if (dup) {
      return { status: 'conflict', message: 'Another active Supplier already uses this name.' };
    }
  }

  if (attachRoles.includes('Customer')) {
    nextSourceIds.Customer = await nextRangeId(auth.db, 'owner_customer_master', 'customer_id', 'CUS-');
  }
  if (attachRoles.includes('Supplier')) {
    nextSourceIds.Supplier = await nextRangeId(auth.db, 'owner_supplier_master', 'supplier_id', 'SUP-');
  }
  if (attachRoles.includes('Vendor')) {
    nextSourceIds.Vendor = nextOwnerRecordId('VND-', now);
  }
  const attachFinRoles = attachRoles.filter(r => FINANCE_ROLES.has(r));
  const existingFinRole = existing.roles.find(r => FINANCE_ROLES.has(r));
  const existingFinPersonId = existingFinRole ? existing.sourceIds[existingFinRole] : '';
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
      WHERE party_id=? AND ${AUTH}
      RETURNING party_id
    `).bind(displayName, phone, address, nowIso, partyId, ...auth.bindings),
  ];

  if (hasProfiles) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_party_profiles(party_id, name_bn, notes, updated_at_ms)
        SELECT ?, ?, ?, ? WHERE ${AUTH}
        ON CONFLICT(party_id) DO UPDATE SET
          name_bn=excluded.name_bn, notes=excluded.notes, updated_at_ms=excluded.updated_at_ms
      `).bind(partyId, nameBn, notes, now, ...auth.bindings)
    );
  }

  if (existing.sourceIds.Customer) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_customer_master SET father_name=?, relation_type=?, notes=?
        WHERE customer_id=? AND party_id=? AND ${AUTH}
      `).bind(fatherName, relationType, notes, existing.sourceIds.Customer, partyId, ...auth.bindings)
    );
  }
  if (existing.sourceIds.Supplier) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master SET name_key=?, notes=?
        WHERE supplier_id=? AND party_id=? AND ${AUTH}
      `).bind(supNameKey, notes, existing.sourceIds.Supplier, partyId, ...auth.bindings)
    );
  }
  if (existing.sourceIds.Vendor) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_vendors SET vendor_name=?, phone=?, address=?, notes=?
        WHERE vendor_id=? AND ${AUTH}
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
        WHERE person_id=? AND ${AUTH}
      `).bind(displayName, phone, notes, JSON.stringify(mergedFinRoles), existingFinPersonId, ...auth.bindings)
    );
  }
  if (existing.sourceIds.Payee) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_expense_payees SET payee_name=?, phone=?, description=?
        WHERE payee_id=? AND ${AUTH}
      `).bind(displayName, phone, notes, existing.sourceIds.Payee, ...auth.bindings)
    );
  }

  for (const role of attachRoles) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO party_roles(party_id, role, status, created_at)
        SELECT ?, ?, 'ACTIVE', ? WHERE ${AUTH}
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
        SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${AUTH}
      `).bind(nextSourceIds.Customer, partyId, fatherName, relationType, notes, now, ...auth.bindings)
    );
  }
  if (attachRoles.includes('Supplier')) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_supplier_master(
          supplier_id, party_id, name_key, notes, opening_paisa, current_due_paisa, status, created_at_ms
        )
        SELECT ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${AUTH}
      `).bind(nextSourceIds.Supplier, partyId, supNameKey, notes, now, ...auth.bindings)
    );
  }
  if (attachRoles.includes('Vendor')) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_vendors(
          vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${AUTH}
      `).bind(nextSourceIds.Vendor, displayName, phone, address, notes, now, ...auth.bindings),
      auth.db.prepare(`
        INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
        SELECT ?, 'Vendor', ?, ? WHERE ${AUTH}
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
          SELECT ?, ?, ?, ?, ?, 'Active', ? WHERE ${AUTH}
        `).bind(newFinPersonId, displayName, JSON.stringify(attachFinRoles), phone, notes, now, ...auth.bindings)
      );
    }
    for (const r of attachFinRoles) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
          SELECT ?, ?, ?, ? WHERE ${AUTH}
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
        SELECT ?, ?, ?, ?, 'Active', ? WHERE ${AUTH}
      `).bind(nextSourceIds.Payee, displayName, phone, notes, now, ...auth.bindings),
      auth.db.prepare(`
        INSERT INTO owner_party_role_links(party_id, role, source_id, created_at_ms)
        SELECT ?, 'Payee', ?, ? WHERE ${AUTH}
      `).bind(partyId, nextSourceIds.Payee, now, ...auth.bindings)
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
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
