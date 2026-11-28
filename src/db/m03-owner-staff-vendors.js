/**
 * M03/M04/M08 Owner Staff Users, Roles & Vendors D1 adapter.
 * Enforces SQL-time shop_identity + shop_owner_write_grant authority, protects
 * the last active Administrator, hashes staff passwords via Web Crypto, and
 * preserves strictly gross Vendor payable/receivable balances.
 */
import { hashOpaqueSessionToken } from '../auth/session-token.js';

const ID_RE = /^[A-Z]{2,5}-[A-Za-z0-9_-]{3,28}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value, max = 160) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value.trim();
}

function parsePositivePaisa(value) {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(p) && p > 0 ? p : null;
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

async function hashStaffPassword(password) {
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) return null;
  const bytes = new TextEncoder().encode('shererp-staff-v1:' + password);
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return 'sha256:' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

// --- Roles (5) ---

export async function readOwnerRolesBootstrap(db) {
  if (!await hasTable(db, 'owner_staff_roles')) return { roles: [] };
  const res = await db.prepare(`SELECT role_id, role_name, permissions_json, status FROM owner_staff_roles ORDER BY sequence ASC LIMIT 200`).all();
  return {
    roles: (res?.results || []).map(r => ({
      id: r.role_id,
      name: r.role_name,
      permissions: JSON.parse(r.permissions_json),
      status: r.status,
    })),
  };
}

export async function addOwnerRole(scope, { token, payload } = {}) {
  const name = cleanText(payload?.name ?? payload?.roleName, 80);
  const perms = payload?.permissions && typeof payload.permissions === 'object' && !Array.isArray(payload.permissions) ? payload.permissions : {};
  if (!name || name === 'Administrator') return { status: 'invalid', message: 'Valid non-reserved role name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = 'ROL-' + String(now % 1_000_000).padStart(6, '0');
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
      SELECT ?, ?, ?, 'Active', ? WHERE ${AUTH}
      RETURNING role_id
    `).bind(id, name, JSON.stringify(perms), now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Role create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerRole(scope, { token, roleId, payload } = {}) {
  if (typeof roleId !== 'string' || !ID_RE.test(roleId)) return { status: 'invalid', message: 'Invalid role ID.' };
  const name = cleanText(payload?.name ?? payload?.roleName, 80);
  const perms = payload?.permissions && typeof payload.permissions === 'object' && !Array.isArray(payload.permissions) ? payload.permissions : {};
  if (!name || name === 'Administrator') return { status: 'invalid', message: 'Valid role name is required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_staff_roles SET role_name=?, permissions_json=? WHERE role_id=? AND role_name<>'Administrator' AND ${AUTH} RETURNING role_id`)
      .bind(name, JSON.stringify(perms), roleId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Role update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: roleId };
}

export async function setOwnerRoleStatus(scope, { token, roleId, status } = {}) {
  if (typeof roleId !== 'string' || !ID_RE.test(roleId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid role ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_staff_roles SET status=? WHERE role_id=? AND role_name<>'Administrator' AND ${AUTH} RETURNING role_id`)
      .bind(status, roleId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Role status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: roleId, itemStatus: status };
}

export async function deleteOwnerRole(scope, { token, roleId } = {}) {
  if (typeof roleId !== 'string' || !ID_RE.test(roleId)) return { status: 'invalid', message: 'Invalid role ID.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [del, gate] = await auth.db.batch([
    auth.db.prepare(`
      DELETE FROM owner_staff_roles
      WHERE role_id=? AND role_name<>'Administrator'
        AND NOT EXISTS(SELECT 1 FROM owner_staff_users WHERE role_name=owner_staff_roles.role_name AND status='Active')
        AND ${AUTH}
      RETURNING role_id
    `).bind(roleId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('Role delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'conflict', message: 'Role not found, reserved, or assigned to active users.' };
  return { status: 'deleted', id: roleId };
}

// --- Users (6) ---

export async function readOwnerUsersBootstrap(db) {
  const users = (await hasTable(db, 'owner_staff_users'))
    ? ((await db.prepare(`SELECT user_id, full_name, mobile, role_name, status FROM owner_staff_users ORDER BY sequence ASC LIMIT 500`).all())?.results || [])
    : [];
  const { roles } = await readOwnerRolesBootstrap(db);
  return {
    users: users.map(u => ({ id: u.user_id, name: u.full_name, mobile: u.mobile, role: u.role_name, status: u.status })),
    roles,
  };
}

export async function createOwnerUser(scope, { token, payload } = {}) {
  const name = cleanText(payload?.name ?? payload?.fullName, 120);
  const mobile = cleanText(payload?.mobile ?? payload?.phone, 40);
  const role = cleanText(payload?.role ?? payload?.roleName, 80);
  const pwHash = await hashStaffPassword(payload?.password);
  if (!name || !mobile || mobile.replace(/\D/g, '').length < 7 || !role || !pwHash) {
    return { status: 'invalid', message: 'Valid name, mobile (7+ digits), role, and password (6+ chars) are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = 'USR-' + String(now % 1_000_000).padStart(6, '0');
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
      SELECT ?, ?, ?, ?, ?, 'Active', 1, ?, ? WHERE ${AUTH}
      RETURNING user_id
    `).bind(id, name, mobile, role, pwHash, now, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('User create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name, mobile, role };
}

export async function updateOwnerUser(scope, { token, userId, payload } = {}) {
  if (typeof userId !== 'string' || !ID_RE.test(userId)) return { status: 'invalid', message: 'Invalid user ID.' };
  const name = cleanText(payload?.name ?? payload?.fullName, 120);
  const mobile = cleanText(payload?.mobile ?? payload?.phone, 40);
  const role = cleanText(payload?.role ?? payload?.roleName, 80);
  if (!name || !mobile || !role) return { status: 'invalid', message: 'Valid name, mobile, and role are required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_staff_users
      SET full_name=?, mobile=?, role_name=?, auth_version=auth_version+1, updated_at_ms=?
      WHERE user_id=? AND ${AUTH}
      RETURNING user_id
    `).bind(name, mobile, role, now, userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('User update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: userId };
}

export async function resetOwnerUserPassword(scope, { token, userId, password } = {}) {
  if (typeof userId !== 'string' || !ID_RE.test(userId)) return { status: 'invalid', message: 'Invalid user ID.' };
  const pwHash = await hashStaffPassword(password);
  if (!pwHash) return { status: 'invalid', message: 'Password must be 6 to 128 characters.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_staff_users SET password_hash=?, auth_version=auth_version+1, updated_at_ms=?
      WHERE user_id=? AND ${AUTH} RETURNING user_id
    `).bind(pwHash, now, userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Password reset unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: userId };
}

export async function setOwnerUserStatus(scope, { token, userId, status } = {}) {
  if (typeof userId !== 'string' || !ID_RE.test(userId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid user ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const lastAdminGuard = status === 'Inactive'
    ? `AND (role_name<>'Administrator' OR (SELECT COUNT(*) FROM owner_staff_users WHERE role_name='Administrator' AND status='Active')>1)`
    : '';
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`
      UPDATE owner_staff_users SET status=?, auth_version=auth_version+1, updated_at_ms=?
      WHERE user_id=? ${lastAdminGuard} AND ${AUTH} RETURNING user_id
    `).bind(status, now, userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('User status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'conflict', message: 'User not found or cannot deactivate the last active Administrator.' };
  return { status: 'updated', id: userId, itemStatus: status };
}

export async function deleteOwnerUser(scope, { token, userId } = {}) {
  if (typeof userId !== 'string' || !ID_RE.test(userId)) return { status: 'invalid', message: 'Invalid user ID.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [del, gate] = await auth.db.batch([
    auth.db.prepare(`
      DELETE FROM owner_staff_users
      WHERE user_id=?
        AND (role_name<>'Administrator' OR (SELECT COUNT(*) FROM owner_staff_users WHERE role_name='Administrator' AND status='Active')>1)
        AND ${AUTH}
      RETURNING user_id
    `).bind(userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('User delete unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) return { status: 'conflict', message: 'User not found or cannot delete the last active Administrator.' };
  return { status: 'deleted', id: userId };
}

// --- Vendors (10) ---

export async function readOwnerVendorsBootstrap(db) {
  const vendors = (await hasTable(db, 'owner_vendors'))
    ? ((await db.prepare(`SELECT vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status FROM owner_vendors ORDER BY sequence ASC LIMIT 500`).all())?.results || [])
    : [];
  return {
    vendors: vendors.map(v => ({
      'Vendor ID': v.vendor_id,
      'Vendor Name': v.vendor_name,
      Phone: v.phone || '',
      Address: v.address || '',
      Notes: v.notes || '',
      Payable: v.payable_paisa / 100,
      Receivable: v.receivable_paisa / 100,
      Status: v.status,
    })),
    currencySymbol: '৳',
  };
}

export async function addOwnerVendor(scope, { token, payload } = {}) {
  const name = cleanText(payload?.name ?? payload?.vendorName, 120);
  const phone = cleanText(payload?.phone ?? '', 40);
  const address = cleanText(payload?.address ?? '', 250);
  const notes = cleanText(payload?.notes ?? '', 500);
  if (!name || phone === null || address === null || notes === null) {
    return { status: 'invalid', message: 'Vendor name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = 'VND-' + String(now % 1_000_000).padStart(6, '0');
  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_vendors(vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status, created_at_ms)
      SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${AUTH}
      RETURNING vendor_id
    `).bind(id, name, phone, address, notes, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Vendor create unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerVendor(scope, { token, vendorId, payload } = {}) {
  if (typeof vendorId !== 'string' || !ID_RE.test(vendorId)) return { status: 'invalid', message: 'Invalid Vendor ID.' };
  const name = cleanText(payload?.name ?? payload?.vendorName, 120);
  const phone = cleanText(payload?.phone ?? '', 40);
  const address = cleanText(payload?.address ?? '', 250);
  const notes = cleanText(payload?.notes ?? '', 500);
  if (!name || phone === null || address === null || notes === null) return { status: 'invalid', message: 'Valid Vendor details required.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_vendors SET vendor_name=?, phone=?, address=?, notes=? WHERE vendor_id=? AND ${AUTH} RETURNING vendor_id`)
      .bind(name, phone, address, notes, vendorId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Vendor update unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: vendorId };
}

export async function setOwnerVendorStatus(scope, { token, vendorId, status } = {}) {
  if (typeof vendorId !== 'string' || !ID_RE.test(vendorId) || !['Active', 'Inactive'].includes(status)) {
    return { status: 'invalid', message: 'Invalid Vendor ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch([
    auth.db.prepare(`UPDATE owner_vendors SET status=? WHERE vendor_id=? AND ${AUTH} RETURNING vendor_id`)
      .bind(status, vendorId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Vendor status unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: vendorId, itemStatus: status };
}

export async function readOwnerVendorDetail(db, vendorId) {
  if (typeof vendorId !== 'string' || !ID_RE.test(vendorId)) throw new TypeError('Invalid Vendor ID');
  if (!await hasTable(db, 'owner_vendors')) return null;
  const v = await db.prepare(`SELECT vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status FROM owner_vendors WHERE vendor_id=? LIMIT 1`).bind(vendorId).first();
  if (!v) return null;
  const ledger = (await hasTable(db, 'owner_vendor_ledger'))
    ? ((await db.prepare(`SELECT entry_id, entry_date, entry_type, amount_paisa, payment_method, items_json, notes_text FROM owner_vendor_ledger WHERE vendor_id=? AND status='Active' ORDER BY sequence DESC LIMIT 100`).bind(vendorId).all())?.results || [])
    : [];
  return {
    vendor: {
      'Vendor ID': v.vendor_id, 'Vendor Name': v.vendor_name, Phone: v.phone || '',
      Address: v.address || '', Notes: v.notes || '',
      Payable: v.payable_paisa / 100, Receivable: v.receivable_paisa / 100, Status: v.status,
    },
    ledger: ledger.map(e => ({
      entryId: e.entry_id, date: e.entry_date, type: e.entry_type,
      amount: e.amount_paisa / 100, paymentMethod: e.payment_method,
      items: JSON.parse(e.items_json), notes: e.notes_text,
    })),
  };
}

const VENDOR_ENTRY_TYPES = Object.freeze(new Set([
  'Vendor Pay',
  'Vendor Return',
  'Vendor Issue',
  'Vendor Receipt',
  'Vendor Return Received',
]));

export async function recordOwnerVendorEntry(scope, {
  token, ownerSubject, vendorId, entryType, amount, method = '', bankAccountId = '',
  items = [], note = '', entryDate = '',
} = {}) {
  if (typeof vendorId !== 'string' || !ID_RE.test(vendorId)) return { status: 'invalid', message: 'Invalid Vendor ID.' };
  if (typeof entryType !== 'string' || !VENDOR_ENTRY_TYPES.has(entryType)) {
    return { status: 'invalid', message: 'Invalid vendor entry type.' };
  }
  const amountPaisa = amount !== undefined ? parsePositivePaisa(amount) : Math.round(
    (Array.isArray(items) ? items : []).reduce((s, i) => s + (Number(i?.quantity ?? i?.qty ?? 0) * Number(i?.unitPrice ?? i?.price ?? 0)), 0) * 100
  );
  if (!Number.isSafeInteger(amountPaisa) || amountPaisa <= 0) {
    return { status: 'invalid', message: 'Valid positive amount or priced items are required.' };
  }
  const date = typeof entryDate === 'string' && DATE_RE.test(entryDate) ? entryDate : new Date().toISOString().slice(0, 10);
  const cleanNote = cleanText(note ?? '', 250);
  if (cleanNote === null) return { status: 'invalid', message: 'Invalid note.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const entryId = 'VLE-' + String(now % 1_000_000).padStart(6, '0');
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const [ins, gate] = await auth.db.batch([
    auth.db.prepare(`
      INSERT INTO owner_vendor_ledger(
        entry_id, vendor_id, entry_date, entry_type, amount_paisa,
        payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
      WHERE ${AUTH} AND EXISTS(SELECT 1 FROM owner_vendors WHERE vendor_id=? AND status='Active')
      RETURNING entry_id
    `).bind(entryId, vendorId, date, entryType, amountPaisa, method || '', bankAccountId || '', JSON.stringify(Array.isArray(items) ? items : []), cleanNote, actorId, now, ...auth.bindings, vendorId),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Vendor ledger write unavailable');
  if (gate.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (!ins.results?.length) return { status: 'not-found' };
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}
