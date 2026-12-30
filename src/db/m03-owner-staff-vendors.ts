/**
 * M03/M04/M08 Owner Staff Users, Roles & Vendors D1 adapter (M13-DB3 TypeScript).
 * Enforces SQL-time shop_identity + shop_owner_write_grant authority, protects
 * the last active Administrator, hashes staff passwords via PBKDF2-SHA256, and
 * preserves strictly gross Vendor payable/receivable balances.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { hashOwnerStaffPassword } from '../auth/m04-owner-staff-browser-auth.ts';
import {
  resolveOwnerOrStaffAuthContext,
  type BatchCapableShopD1Database,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { isUnifiedPartyId, resolvePartyRoleSourceId } from './m03-owner-party-id-resolver.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';

export interface StaffRoleRecord {
  readonly id: string;
  readonly name: string;
  readonly permissions: Record<string, unknown>;
  readonly status: string;
  readonly 'Role ID': string;
  readonly 'Role Name': string;
  readonly 'Allowed Modules': string;
  readonly Permissions: string;
  readonly Status: string;
}

export interface StaffRolesBootstrapResult {
  readonly roles: StaffRoleRecord[];
  readonly moduleOptions: { readonly key: string; readonly label: string; readonly permissionMode: string }[];
  readonly deleteWindowOptions: { readonly key: string; readonly label: string }[];
}

export interface StaffUsersBootstrapResult {
  readonly users: {
    readonly id: string;
    readonly name: string;
    readonly mobile: string;
    readonly role: string;
    readonly status: string;
  }[];
  readonly roles: StaffRoleRecord[];
}

export interface OwnerVendorSummaryRecord {
  readonly 'Vendor ID': string;
  readonly 'Vendor Name': string;
  readonly Phone: string;
  readonly Address: string;
  readonly Notes: string;
  readonly Payable: number;
  readonly Receivable: number;
  readonly Status: string;
}

export interface OwnerVendorsBootstrapResult {
  readonly vendors: OwnerVendorSummaryRecord[];
  readonly bankAccounts: {
    readonly id: string;
    readonly name: string;
    readonly bankName: string;
    readonly accountType: string;
    readonly currentBalance: number;
  }[];
  readonly products: {
    readonly id: string;
    readonly name: string;
    readonly brand: string;
    readonly category: string;
    readonly unit: string;
    readonly stock: number;
    readonly currentStock: number;
    readonly purchasePrice: number;
  }[];
  readonly currencySymbol: '৳';
}

export interface OwnerVendorDetailResult {
  readonly vendor: OwnerVendorSummaryRecord;
  readonly ledger: {
    readonly entryId: string;
    readonly date: string;
    readonly type: string;
    readonly amount: number;
    readonly paymentMethod: string;
    readonly items: unknown;
    readonly notes: string;
  }[];
}

export interface StaffVendorWriteOutcome {
  readonly status:
    | 'created'
    | 'updated'
    | 'deleted'
    | 'invalid'
    | 'denied'
    | 'not-found'
    | 'conflict'
    | 'session-required'
    | 'insufficient-drawer';
  readonly message?: string;
  readonly id?: string;
  readonly name?: string;
  readonly mobile?: string;
  readonly role?: string;
  readonly itemStatus?: string;
  readonly entryId?: string;
  readonly amount?: number;
}

export interface RecordVendorEntryOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly vendorId?: unknown;
  readonly entryType?: unknown;
  readonly amount?: unknown;
  readonly method?: unknown;
  readonly bankAccountId?: unknown;
  readonly items?: unknown;
  readonly note?: unknown;
  readonly entryDate?: unknown;
}

interface OwnerOnlyAuthContext {
  readonly db: BatchCapableShopD1Database;
  readonly bindings: readonly [
    string | null | undefined,
    string | null | undefined,
    string | null | undefined,
    string,
  ];
}

interface ParsedVendorItem {
  readonly productId: string;
  readonly qtyMicro: number;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly lineTotal: number;
}

interface TableExistsRow {
  readonly ok?: number;
}

interface SettingValueRow {
  readonly value?: unknown;
}

interface AllowedGateRow {
  readonly allowed?: number;
  readonly vendor_ok?: number;
  readonly session_ok?: number;
  readonly bank_ok?: number;
}

interface RoleDbRow {
  readonly role_id: string;
  readonly role_name: string;
  readonly permissions_json?: string | null;
  readonly status: string;
}

interface UserDbRow {
  readonly user_id: string;
  readonly full_name: string;
  readonly mobile: string;
  readonly role_name: string;
  readonly status: string;
}

interface VendorDbRow {
  readonly vendor_id: string;
  readonly vendor_name: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly notes?: string | null;
  readonly payable_paisa: number;
  readonly receivable_paisa: number;
  readonly status: string;
}

interface BankAccountDbRow {
  readonly account_id: string;
  readonly account_name: string;
  readonly bank_name?: string | null;
  readonly account_type?: string | null;
  readonly current_balance_paisa: number;
}

interface VendorProductDbRow {
  readonly product_id: string;
  readonly product_name: string;
  readonly brand_text?: string | null;
  readonly category_name?: string | null;
  readonly base_unit_name?: string | null;
  readonly purchase_price_text?: string | number | null;
  readonly qty_micro?: number | null;
}

interface VendorLedgerDbRow {
  readonly entry_id: string;
  readonly entry_date: string;
  readonly entry_type: string;
  readonly amount_paisa: number;
  readonly payment_method: string;
  readonly items_json: string;
  readonly notes_text: string;
}

const ID_RE = /^[A-Z]{2,5}-[A-Za-z0-9_-]{3,28}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const PRODUCT_ID = /^PRD-[0-9]{6,}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const QTY_RE = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/;
const MICRO = 1_000_000;

function normalizePaymentMethod(raw: unknown): 'Bank' | 'Cash' {
  return raw === 'Bank' || raw === 'Mobile Banking' ? 'Bank' : 'Cash';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseNonNegPaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(p) && p >= 0 ? p : null;
}

function parseMicroQty(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!QTY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const micro = Number(w) * MICRO + Number(f.padEnd(6, '0'));
  return Number.isSafeInteger(micro) && micro > 0 ? micro : null;
}

function parseVendorItems(
  items: unknown,
): { readonly items: ParsedVendorItem[]; readonly totalPaisa: number } | null {
  if (!Array.isArray(items) || items.length === 0 || items.length > 50) return null;
  const seen = new Set<string>();
  const normalized: ParsedVendorItem[] = [];
  let totalPaisa = 0;
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return null;
    const item = rawItem as Record<string, unknown>;
    const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
    if (!PRODUCT_ID.test(productId) || seen.has(productId)) return null;
    seen.add(productId);
    const qtyMicro = parseMicroQty(item.quantity ?? item.qty);
    const unitRaw = item.unitValue ?? item.unitCost ?? item.unitPrice ?? item.price;
    const unitPaisa = parseNonNegPaisa(unitRaw);
    if (qtyMicro === null || unitPaisa === null) return null;
    const linePaisaBig = (BigInt(qtyMicro) * BigInt(unitPaisa) + 500_000n) / 1_000_000n;
    const linePaisa = Number(linePaisaBig);
    if (!Number.isSafeInteger(linePaisa) || linePaisa < 0) return null;
    totalPaisa += linePaisa;
    normalized.push({
      productId,
      qtyMicro,
      quantity: qtyMicro / MICRO,
      unitPrice: unitPaisa / 100,
      lineTotal: linePaisa / 100,
    });
  }
  if (!Number.isSafeInteger(totalPaisa) || totalPaisa <= 0 || totalPaisa > 1_000_000_000_000) {
    return null;
  }
  return { items: normalized, totalPaisa };
}

const AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER))`;

function cleanText(value: unknown, max = 160): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  return value.trim();
}

function parsePositivePaisa(value: unknown): number | null {
  const s = String(value ?? '').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  return Number.isSafeInteger(p) && p > 0 ? p : null;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

/**
 * Honors explicit `Require Cash Session = false` in Shop `settings` while
 * preserving strict default-ON behavior when the setting has not been configured.
 */
async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind('Require Cash Session')
      .first<SettingValueRow>();
    if (!row) return true;
    const raw = String(row.value ?? '').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'no') return false;
    return true;
  } catch {
    return true;
  }
}

async function authContext(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
): Promise<OwnerOnlyAuthContext | null> {
  if (!scope?.shopDb || typeof scope.shopDb.batch !== 'function') return null;
  const digest = await hashOpaqueSessionToken(token);
  if (!digest) return null;
  return {
    db: scope.shopDb as BatchCapableShopD1Database,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, digest],
  };
}

async function hashStaffPassword(password: unknown): Promise<string | null> {
  return hashOwnerStaffPassword(password);
}

// --- Roles (5) ---

const ROLE_MODULE_OPTIONS = Object.freeze([
  Object.freeze({ key: 'dashboard', label: 'Dashboard', permissionMode: '' }),
  Object.freeze({ key: 'pos', label: 'POS', permissionMode: '' }),
  Object.freeze({ key: 'sales', label: 'Sales', permissionMode: '' }),
  Object.freeze({ key: 'returns', label: 'Sales Return', permissionMode: '' }),
  Object.freeze({ key: 'purchase', label: 'Purchases', permissionMode: '' }),
  Object.freeze({ key: 'suppliers', label: 'Suppliers', permissionMode: '' }),
  Object.freeze({ key: 'vendors', label: 'Vendor', permissionMode: '' }),
  Object.freeze({ key: 'products', label: 'Products', permissionMode: '' }),
  Object.freeze({ key: 'customers', label: 'Customers', permissionMode: '' }),
  Object.freeze({ key: 'bank', label: 'Bank Accounts', permissionMode: '' }),
  Object.freeze({ key: 'expense', label: 'Expenses', permissionMode: '' }),
  Object.freeze({ key: 'finance', label: 'Business Finance', permissionMode: '' }),
  Object.freeze({ key: 'daybook', label: 'Day Book', permissionMode: '' }),
  Object.freeze({ key: 'cashReconciliation', label: 'Cash Reconciliation', permissionMode: '' }),
  Object.freeze({ key: 'reports', label: 'Reports', permissionMode: '' }),
  Object.freeze({ key: 'settings', label: 'Settings', permissionMode: '' }),
  Object.freeze({ key: 'users', label: 'Users', permissionMode: '' }),
  Object.freeze({ key: 'roles', label: 'Roles', permissionMode: '' }),
  Object.freeze({ key: 'openingBalance', label: 'Opening Balance Edit', permissionMode: 'editOnly' }),
  Object.freeze({ key: 'settlementDiscount', label: 'Settlement Discount', permissionMode: 'editOnly' }),
  Object.freeze({ key: 'posCost', label: 'POS Purchase Price', permissionMode: '' }),
]);

const ROLE_DELETE_WINDOW_OPTIONS = Object.freeze([
  Object.freeze({ key: 'disabled', label: 'Disabled' }),
  Object.freeze({ key: 'same', label: 'Same Day' }),
  Object.freeze({ key: '1', label: '1 Day' }),
  Object.freeze({ key: '3', label: '3 Days' }),
  Object.freeze({ key: '7', label: '7 Days' }),
  Object.freeze({ key: '15', label: '15 Days' }),
  Object.freeze({ key: '30', label: '30 Days' }),
  Object.freeze({ key: 'unlimited', label: 'Unlimited' }),
]);

function parseRolePermissionsJson(raw: unknown): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(typeof raw === 'string' && raw ? raw : '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export async function readOwnerRolesBootstrap(
  db: D1DatabaseLike,
): Promise<StaffRolesBootstrapResult> {
  const moduleOptions = ROLE_MODULE_OPTIONS.map((m) => ({ ...m }));
  const deleteWindowOptions = ROLE_DELETE_WINDOW_OPTIONS.map((o) => ({ ...o }));
  if (!(await hasTable(db, 'owner_staff_roles'))) {
    return { roles: [], moduleOptions, deleteWindowOptions };
  }
  const res = await db
    .prepare(
      `SELECT role_id, role_name, permissions_json, status FROM owner_staff_roles ORDER BY sequence ASC LIMIT 200`,
    )
    .all<RoleDbRow>();
  return {
    roles: (res?.results || []).map((r) => {
      const permissions = parseRolePermissionsJson(r.permissions_json);
      const allowedModules = Object.keys(permissions)
        .filter((key) => {
          const p = permissions[key];
          if (!p || typeof p !== 'object') return false;
          const pr = p as Record<string, unknown>;
          return (
            pr.view === true ||
            pr.add === true ||
            pr.edit === true ||
            (pr.delete !== undefined && pr.delete !== false && pr.delete !== 'disabled')
          );
        })
        .join(',');
      return {
        id: r.role_id,
        name: r.role_name,
        permissions,
        status: r.status,
        'Role ID': r.role_id,
        'Role Name': r.role_name,
        'Allowed Modules': allowedModules,
        Permissions:
          typeof r.permissions_json === 'string' && r.permissions_json
            ? r.permissions_json
            : JSON.stringify(permissions),
        Status: r.status,
      };
    }),
    moduleOptions,
    deleteWindowOptions,
  };
}

export async function addOwnerRole(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec.roleName, 80);
  const perms =
    rec.permissions && typeof rec.permissions === 'object' && !Array.isArray(rec.permissions)
      ? rec.permissions
      : {};
  if (!name || name === 'Administrator') {
    return { status: 'invalid', message: 'Valid non-reserved role name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('ROL-', now);
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_staff_roles(role_id, role_name, permissions_json, status, created_at_ms)
      SELECT ?, ?, ?, 'Active', ? WHERE ${AUTH}
      RETURNING role_id
    `)
      .bind(id, name, JSON.stringify(perms), now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Role create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerRole(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    roleId,
    payload,
  }: { readonly token?: unknown; readonly roleId?: unknown; readonly payload?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof roleId !== 'string' || !ID_RE.test(roleId)) {
    return { status: 'invalid', message: 'Invalid role ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec.roleName, 80);
  const perms =
    rec.permissions && typeof rec.permissions === 'object' && !Array.isArray(rec.permissions)
      ? rec.permissions
      : {};
  if (!name || name === 'Administrator') {
    return { status: 'invalid', message: 'Valid role name is required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_staff_roles SET role_name=?, permissions_json=? WHERE role_id=? AND role_name<>'Administrator' AND ${AUTH} RETURNING role_id`,
      )
      .bind(name, JSON.stringify(perms), roleId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Role update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: roleId };
}

export async function setOwnerRoleStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    roleId,
    status,
  }: { readonly token?: unknown; readonly roleId?: unknown; readonly status?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (
    typeof roleId !== 'string' ||
    !ID_RE.test(roleId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid role ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_staff_roles SET status=? WHERE role_id=? AND role_name<>'Administrator' AND ${AUTH} RETURNING role_id`,
      )
      .bind(status, roleId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Role status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: roleId, itemStatus: status };
}

export async function deleteOwnerRole(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, roleId }: { readonly token?: unknown; readonly roleId?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof roleId !== 'string' || !ID_RE.test(roleId)) {
    return { status: 'invalid', message: 'Invalid role ID.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [del, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      DELETE FROM owner_staff_roles
      WHERE role_id=? AND role_name<>'Administrator'
        AND NOT EXISTS(SELECT 1 FROM owner_staff_users WHERE role_name=owner_staff_roles.role_name AND status='Active')
        AND ${AUTH}
      RETURNING role_id
    `)
      .bind(roleId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('Role delete unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) {
    return { status: 'conflict', message: 'Role not found, reserved, or assigned to active users.' };
  }
  return { status: 'deleted', id: roleId };
}

// --- Users (6) ---

export async function readOwnerUsersBootstrap(
  db: D1DatabaseLike,
): Promise<StaffUsersBootstrapResult> {
  const users = (await hasTable(db, 'owner_staff_users'))
    ? (
        await db
          .prepare(
            `SELECT user_id, full_name, mobile, role_name, status FROM owner_staff_users ORDER BY sequence ASC LIMIT 500`,
          )
          .all<UserDbRow>()
      )?.results || []
    : [];
  const { roles } = await readOwnerRolesBootstrap(db);
  return {
    users: users.map((u) => ({
      id: u.user_id,
      name: u.full_name,
      mobile: u.mobile,
      role: u.role_name,
      status: u.status,
    })),
    roles,
  };
}

export async function createOwnerUser(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec.fullName, 120);
  const mobile = cleanText(rec.mobile ?? rec.phone, 40);
  const role = cleanText(rec.role ?? rec.roleName, 80);
  const pwHash = await hashStaffPassword(rec.password);
  if (!name || !mobile || mobile.replace(/\D/g, '').length < 7 || !role || !pwHash) {
    return {
      status: 'invalid',
      message: 'Valid name, mobile (7+ digits), role, and password (8+ chars) are required.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('USR-', now);
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_staff_users(user_id, full_name, mobile, role_name, password_hash, status, auth_version, created_at_ms, updated_at_ms)
      SELECT ?, ?, ?, ?, ?, 'Active', 1, ?, ? WHERE ${AUTH}
      RETURNING user_id
    `)
      .bind(id, name, mobile, role, pwHash, now, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('User create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name, mobile, role };
}

export async function updateOwnerUser(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    userId,
    payload,
  }: { readonly token?: unknown; readonly userId?: unknown; readonly payload?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof userId !== 'string' || !ID_RE.test(userId)) {
    return { status: 'invalid', message: 'Invalid user ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec.fullName, 120);
  const mobile = cleanText(rec.mobile ?? rec.phone, 40);
  const role = cleanText(rec.role ?? rec.roleName, 80);
  if (!name || !mobile || !role) {
    return { status: 'invalid', message: 'Valid name, mobile, and role are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_staff_users
      SET full_name=?, mobile=?, role_name=?, auth_version=auth_version+1, updated_at_ms=?
      WHERE user_id=? AND ${AUTH}
      RETURNING user_id
    `)
      .bind(name, mobile, role, now, userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('User update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: userId };
}

export async function resetOwnerUserPassword(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    userId,
    password,
  }: { readonly token?: unknown; readonly userId?: unknown; readonly password?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof userId !== 'string' || !ID_RE.test(userId)) {
    return { status: 'invalid', message: 'Invalid user ID.' };
  }
  const pwHash = await hashStaffPassword(password);
  if (!pwHash) return { status: 'invalid', message: 'Password must be 8 to 1024 characters.' };
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_staff_users SET password_hash=?, auth_version=auth_version+1, updated_at_ms=?
      WHERE user_id=? AND ${AUTH} RETURNING user_id
    `)
      .bind(pwHash, now, userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Password reset unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: userId };
}

export async function setOwnerUserStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    userId,
    status,
  }: { readonly token?: unknown; readonly userId?: unknown; readonly status?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (
    typeof userId !== 'string' ||
    !ID_RE.test(userId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid user ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const lastAdminGuard =
    status === 'Inactive'
      ? `AND (role_name<>'Administrator' OR (SELECT COUNT(*) FROM owner_staff_users WHERE role_name='Administrator' AND status='Active')>1)`
      : '';
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_staff_users SET status=?, auth_version=auth_version+1, updated_at_ms=?
      WHERE user_id=? ${lastAdminGuard} AND ${AUTH} RETURNING user_id
    `)
      .bind(status, now, userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('User status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) {
    return {
      status: 'conflict',
      message: 'User not found or cannot deactivate the last active Administrator.',
    };
  }
  return { status: 'updated', id: userId, itemStatus: status };
}

export async function deleteOwnerUser(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, userId }: { readonly token?: unknown; readonly userId?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof userId !== 'string' || !ID_RE.test(userId)) {
    return { status: 'invalid', message: 'Invalid user ID.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [del, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      DELETE FROM owner_staff_users
      WHERE user_id=?
        AND (role_name<>'Administrator' OR (SELECT COUNT(*) FROM owner_staff_users WHERE role_name='Administrator' AND status='Active')>1)
        AND ${AUTH}
      RETURNING user_id
    `)
      .bind(userId, ...auth.bindings),
    auth.db.prepare(`SELECT ${AUTH} AS allowed`).bind(...auth.bindings),
  ]);
  if (!del?.success || !gate?.success) throw new Error('User delete unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!del.results?.length) {
    return {
      status: 'conflict',
      message: 'User not found or cannot delete the last active Administrator.',
    };
  }
  return { status: 'deleted', id: userId };
}

// --- Vendors (10) ---

export async function readOwnerVendorsBootstrap(
  db: D1DatabaseLike,
): Promise<OwnerVendorsBootstrapResult> {
  const vendors = (await hasTable(db, 'owner_vendors'))
    ? (
        await db
          .prepare(
            `SELECT vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status FROM owner_vendors ORDER BY sequence ASC LIMIT 500`,
          )
          .all<VendorDbRow>()
      )?.results || []
    : [];
  const bankAccounts = (await hasTable(db, 'owner_bank_accounts'))
    ? (
        (
          await db
            .prepare(
              `SELECT account_id, account_name, bank_name, account_type, current_balance_paisa FROM owner_bank_accounts WHERE status='Active' ORDER BY sequence ASC LIMIT 500`,
            )
            .all<BankAccountDbRow>()
        )?.results || []
      ).map((a) => ({
        id: a.account_id,
        name: a.account_name,
        bankName: a.bank_name || '',
        accountType: a.account_type || 'Bank',
        currentBalance: a.current_balance_paisa / 100,
      }))
    : [];
  const hasProducts = await hasTable(db, 'products');
  const hasStock = hasProducts && (await hasTable(db, 'owner_mvp_product_stock'));
  const productRows = hasProducts
    ? (
        await db
          .prepare(
            hasStock
              ? `SELECT p.product_id, p.product_name, p.brand_text, p.category_name, p.base_unit_name, p.purchase_price_text,
                  COALESCE(s.quantity_micro, 0) AS qty_micro
           FROM products p
           LEFT JOIN owner_mvp_product_stock s ON s.product_id=p.product_id
           WHERE p.is_deleted=0 AND p.status='Active'
           ORDER BY p.product_id ASC LIMIT 1000`
              : `SELECT product_id, product_name, brand_text, category_name, base_unit_name, purchase_price_text, 0 AS qty_micro
           FROM products WHERE is_deleted=0 AND status='Active'
           ORDER BY product_id ASC LIMIT 1000`,
          )
          .all<VendorProductDbRow>()
      )?.results || []
    : [];
  return {
    vendors: vendors.map((v) => ({
      'Vendor ID': v.vendor_id,
      'Vendor Name': v.vendor_name,
      Phone: v.phone || '',
      Address: v.address || '',
      Notes: v.notes || '',
      Payable: v.payable_paisa / 100,
      Receivable: v.receivable_paisa / 100,
      Status: v.status,
    })),
    bankAccounts,
    products: productRows.map((p) => ({
      id: p.product_id,
      name: p.product_name,
      brand: p.brand_text || '',
      category: p.category_name || '',
      unit: p.base_unit_name || '',
      stock: Number(p.qty_micro || 0) / MICRO,
      currentStock: Number(p.qty_micro || 0) / MICRO,
      purchasePrice: Number(p.purchase_price_text) || 0,
    })),
    currencySymbol: '৳',
  };
}

export async function addOwnerVendor(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec.vendorName, 120);
  const phone = cleanText(rec.phone ?? '', 40);
  const address = cleanText(rec.address ?? '', 250);
  const notes = cleanText(rec.notes ?? '', 500);
  if (!name || phone === null || address === null || notes === null) {
    return { status: 'invalid', message: 'Vendor name is required.' };
  }
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const now = Date.now();
  const id = nextOwnerRecordId('VND-', now);
  const [ins, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      INSERT INTO owner_vendors(vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status, created_at_ms)
      SELECT ?, ?, ?, ?, ?, 0, 0, 'Active', ? WHERE ${auth.sql}
      RETURNING vendor_id
    `)
      .bind(id, name, phone, address, notes, now, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!ins?.success || !gate?.success) throw new Error('Vendor create unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  return { status: 'created', id, name };
}

export async function updateOwnerVendor(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    vendorId,
    payload,
  }: { readonly token?: unknown; readonly vendorId?: unknown; readonly payload?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof vendorId !== 'string' || !ID_RE.test(vendorId)) {
    return { status: 'invalid', message: 'Invalid Vendor ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec.vendorName, 120);
  const phone = cleanText(rec.phone ?? '', 40);
  const address = cleanText(rec.address ?? '', 250);
  const notes = cleanText(rec.notes ?? '', 500);
  if (!name || phone === null || address === null || notes === null) {
    return { status: 'invalid', message: 'Valid Vendor details required.' };
  }
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_vendors SET vendor_name=?, phone=?, address=?, notes=? WHERE vendor_id=? AND ${auth.sql} RETURNING vendor_id`,
      )
      .bind(name, phone, address, notes, vendorId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Vendor update unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: vendorId };
}

export async function setOwnerVendorStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    vendorId,
    status,
  }: { readonly token?: unknown; readonly vendorId?: unknown; readonly status?: unknown } = {},
): Promise<StaffVendorWriteOutcome> {
  if (
    typeof vendorId !== 'string' ||
    !ID_RE.test(vendorId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid Vendor ID or status.' };
  }
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_vendors SET status=? WHERE vendor_id=? AND ${auth.sql} RETURNING vendor_id`,
      )
      .bind(status, vendorId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Vendor status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', id: vendorId, itemStatus: status };
}

export async function readOwnerVendorDetail(
  db: D1DatabaseLike | null | undefined,
  vendorId: unknown,
): Promise<OwnerVendorDetailResult | null> {
  if (typeof vendorId !== 'string' || (!ID_RE.test(vendorId) && !isUnifiedPartyId(vendorId))) {
    throw new TypeError('Invalid Vendor ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_vendors'))) return null;
  let resolvedVendorId = vendorId;
  if (isUnifiedPartyId(vendorId)) {
    const resolved = await resolvePartyRoleSourceId(db, { id: vendorId, role: 'Vendor' });
    if (resolved.status !== 'ok') return null;
    resolvedVendorId = resolved.sourceId;
  }
  const v = await db
    .prepare(
      `SELECT vendor_id, vendor_name, phone, address, notes, payable_paisa, receivable_paisa, status FROM owner_vendors WHERE vendor_id=? LIMIT 1`,
    )
    .bind(resolvedVendorId)
    .first<VendorDbRow>();
  if (!v) return null;
  const ledger = (await hasTable(db, 'owner_vendor_ledger'))
    ? (
        await db
          .prepare(
            `SELECT entry_id, entry_date, entry_type, amount_paisa, payment_method, items_json, notes_text FROM owner_vendor_ledger WHERE vendor_id=? AND status='Active' ORDER BY sequence DESC LIMIT 100`,
          )
          .bind(resolvedVendorId)
          .all<VendorLedgerDbRow>()
      )?.results || []
    : [];
  return {
    vendor: {
      'Vendor ID': v.vendor_id,
      'Vendor Name': v.vendor_name,
      Phone: v.phone || '',
      Address: v.address || '',
      Notes: v.notes || '',
      Payable: v.payable_paisa / 100,
      Receivable: v.receivable_paisa / 100,
      Status: v.status,
    },
    ledger: ledger.map((e) => ({
      entryId: e.entry_id,
      date: e.entry_date,
      type: e.entry_type,
      amount: e.amount_paisa / 100,
      paymentMethod: e.payment_method,
      items: JSON.parse(e.items_json),
      notes: e.notes_text,
    })),
  };
}

const VENDOR_ENTRY_TYPES = Object.freeze(
  new Set([
    'Vendor Pay',
    'Vendor Return',
    'Vendor Issue',
    'Vendor Receipt',
    'Vendor Return Received',
  ]),
);

export async function recordOwnerVendorEntry(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    vendorId: rawVendorId,
    entryType,
    amount,
    method = '',
    bankAccountId = '',
    items = [],
    note = '',
    entryDate = '',
  }: RecordVendorEntryOptions = {},
): Promise<StaffVendorWriteOutcome> {
  if (typeof rawVendorId !== 'string' || (!ID_RE.test(rawVendorId) && !isUnifiedPartyId(rawVendorId))) {
    return { status: 'invalid', message: 'Invalid Vendor ID.' };
  }
  if (typeof entryType !== 'string' || !VENDOR_ENTRY_TYPES.has(entryType)) {
    return { status: 'invalid', message: 'Invalid vendor entry type.' };
  }
  const date = typeof entryDate === 'string' && DATE_RE.test(entryDate) ? entryDate : dhakaTodayIso();
  const cleanNote = cleanText(note ?? '', 250);
  if (cleanNote === null) return { status: 'invalid', message: 'Invalid note.' };

  const isMoneyEntry = entryType === 'Vendor Pay' || entryType === 'Vendor Receipt';
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  let vendorId = rawVendorId;
  if (isUnifiedPartyId(rawVendorId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawVendorId, role: 'Vendor' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, message: resolved.message };
    }
    vendorId = resolved.sourceId;
  }
  const now = Date.now();
  const entryId = nextOwnerRecordId('VLE-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  if (isMoneyEntry) {
    const amountPaisa = parsePositivePaisa(amount);
    if (amountPaisa === null || amountPaisa > 1_000_000_000_000) {
      return { status: 'invalid', message: 'Valid positive amount is required.' };
    }
    const normalizedMethod = normalizePaymentMethod(method || 'Cash');
    const cleanBank = normalizedMethod === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
    if (cleanBank === null || (normalizedMethod === 'Bank' && !BANK_ID.test(cleanBank))) {
      return {
        status: 'invalid',
        message: 'Valid active bank account is required for Bank vendor transaction.',
      };
    }
    const isPay = entryType === 'Vendor Pay';
    const balanceCol = isPay ? 'payable_paisa' : 'receivable_paisa';
    const requireCashSession =
      normalizedMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
    const stmts: D1PreparedStatementLike[] = [];

    if (normalizedMethod === 'Cash') {
      const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
      const sessionCond = requireCashSession
        ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
        : '';
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_vendor_ledger(
            entry_id, vendor_id, entry_date, entry_type, amount_paisa,
            payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
          )
          SELECT ?, v.vendor_id, ?, ?, ?, 'Cash', '', '[]', ?, 'Active', ?, ?
          FROM owner_vendors v
          WHERE v.vendor_id=? AND v.status='Active'
            AND v.${balanceCol} >= ?
            ${sessionCond}
            AND ${auth.sql}
          RETURNING entry_id
        `)
          .bind(
            entryId,
            date,
            entryType,
            amountPaisa,
            cleanNote,
            actorId,
            now,
            vendorId,
            amountPaisa,
            ...auth.bindings,
          ),
        auth.db
          .prepare(`
          UPDATE owner_vendors
          SET ${balanceCol} = ${balanceCol} - ?
          WHERE vendor_id=? AND status='Active' AND ${balanceCol} >= ?
            AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
        `)
          .bind(amountPaisa, vendorId, amountPaisa, ...auth.bindings, entryId),
      );
      if (hasCashBook) {
        const cashEntryId = nextOwnerRecordId('CSH-', now);
        const debitPaisa = isPay ? amountPaisa : 0;
        const creditPaisa = isPay ? 0 : amountPaisa;
        stmts.push(
          auth.db
            .prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, NULL, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
            FROM owner_mvp_cash_sessions s
            WHERE s.status='Open' AND ${auth.sql}
              AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
            ORDER BY s.sequence DESC LIMIT 1
          `)
            .bind(
              cashEntryId,
              date,
              entryType,
              entryId,
              debitPaisa,
              creditPaisa,
              entryType + ' ' + vendorId,
              cleanNote,
              actorId,
              now,
              ...auth.bindings,
              entryId,
            ),
        );
      }
    } else {
      const bankEntryId = nextOwnerRecordId('BKE-', now);
      const debitPaisa = isPay ? amountPaisa : 0;
      const creditPaisa = isPay ? 0 : amountPaisa;
      const balDelta = creditPaisa - debitPaisa;
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_vendor_ledger(
            entry_id, vendor_id, entry_date, entry_type, amount_paisa,
            payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
          )
          SELECT ?, v.vendor_id, ?, ?, ?, 'Bank', ?, '[]', ?, 'Active', ?, ?
          FROM owner_vendors v
          WHERE v.vendor_id=? AND v.status='Active'
            AND v.${balanceCol} >= ?
            AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
            AND ${auth.sql}
          RETURNING entry_id
        `)
          .bind(
            entryId,
            date,
            entryType,
            amountPaisa,
            cleanBank,
            cleanNote,
            actorId,
            now,
            vendorId,
            amountPaisa,
            cleanBank,
            ...auth.bindings,
          ),
        auth.db
          .prepare(`
          UPDATE owner_vendors
          SET ${balanceCol} = ${balanceCol} - ?
          WHERE vendor_id=? AND status='Active' AND ${balanceCol} >= ?
            AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
        `)
          .bind(amountPaisa, vendorId, amountPaisa, ...auth.bindings, entryId),
        auth.db
          .prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
        `)
          .bind(
            bankEntryId,
            cleanBank,
            date,
            entryType,
            debitPaisa,
            creditPaisa,
            entryId,
            entryType + ' ' + vendorId,
            cleanNote,
            actorId,
            now,
            ...auth.bindings,
            entryId,
          ),
        auth.db
          .prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id=? AND status='Active' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
        `)
          .bind(balDelta, cleanBank, ...auth.bindings, bankEntryId),
      );
    }

    stmts.push(
      auth.db
        .prepare(`
        SELECT ${auth.sql} AS allowed,
          EXISTS(SELECT 1 FROM owner_vendors WHERE vendor_id=? AND status='Active') AS vendor_ok,
          EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
          EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
      `)
        .bind(...auth.bindings, vendorId, cleanBank),
    );

    let results: readonly D1QueryResultLike[];
    try {
      results = await auth.db.batch<D1QueryResultLike>(stmts);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
        return {
          status: 'insufficient-drawer',
          message: 'Insufficient cash in active Cash Session drawer for Vendor Pay.',
        };
      }
      if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
        return {
          status: 'session-required',
          message: 'Start Day before recording a Cash vendor transaction.',
        };
      }
      throw err;
    }
    if (results.some((r) => r?.success !== true)) throw new Error('Vendor ledger write unavailable');
    const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
    if (gateRow?.allowed !== 1) return { status: 'denied' };
    if (!results[0]?.results?.length) {
      if (gateRow.vendor_ok === 0) return { status: 'not-found' };
      if (normalizedMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
        return {
          status: 'session-required',
          message: 'Start Day before recording a Cash vendor transaction.',
        };
      }
      if (normalizedMethod === 'Bank' && gateRow.bank_ok === 0) {
        return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
      }
      return {
        status: 'conflict',
        message: isPay
          ? 'Payment exceeds Vendor Payable balance.'
          : 'Receipt exceeds Vendor Receivable balance.',
      };
    }
    return { status: 'created', entryId, amount: amountPaisa / 100 };
  }

  // Stock-moving Vendor entries: Vendor Return, Vendor Issue, Vendor Return Received.
  const parsed = parseVendorItems(items);
  if (!parsed) {
    return {
      status: 'invalid',
      message: 'Provide 1 to 50 unique priced product items with positive quantities.',
    };
  }
  const amountPaisa = parsed.totalPaisa;
  const itemsJson = JSON.stringify(
    parsed.items.map(({ productId, quantity, unitPrice, lineTotal }) => ({
      productId,
      quantity,
      unitPrice,
      lineTotal,
    })),
  );
  const isStockOut = entryType === 'Vendor Return' || entryType === 'Vendor Issue';

  const condClauses: string[] = [`v.vendor_id=?`, `v.status='Active'`];
  const condBinds: unknown[] = [vendorId];
  if (entryType === 'Vendor Return') {
    condClauses.push(`v.payable_paisa >= ?`);
    condBinds.push(amountPaisa);
  } else if (entryType === 'Vendor Return Received') {
    condClauses.push(`v.receivable_paisa >= ?`);
    condBinds.push(amountPaisa);
  }
  for (const it of parsed.items) {
    if (isStockOut) {
      condClauses.push(
        `EXISTS(SELECT 1 FROM products p JOIN owner_mvp_product_stock s ON s.product_id=p.product_id WHERE p.product_id=? AND p.is_deleted=0 AND s.quantity_micro >= ?)`,
      );
      condBinds.push(it.productId, it.qtyMicro);
    } else {
      condClauses.push(`EXISTS(SELECT 1 FROM products p WHERE p.product_id=? AND p.is_deleted=0)`);
      condBinds.push(it.productId);
    }
  }
  condClauses.push(auth.sql);
  condBinds.push(...auth.bindings);

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_vendor_ledger(
        entry_id, vendor_id, entry_date, entry_type, amount_paisa,
        payment_method, bank_account_id, items_json, notes_text, status, actor_id, created_at_ms
      )
      SELECT ?, v.vendor_id, ?, ?, ?, '', '', ?, ?, 'Active', ?, ?
      FROM owner_vendors v
      WHERE ${condClauses.join(' AND ')}
      RETURNING entry_id
    `)
      .bind(entryId, date, entryType, amountPaisa, itemsJson, cleanNote, actorId, now, ...condBinds),
  ];

  if (entryType === 'Vendor Return') {
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_vendors SET payable_paisa = payable_paisa - ?
        WHERE vendor_id=? AND status='Active' AND payable_paisa >= ?
          AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
      `)
        .bind(amountPaisa, vendorId, amountPaisa, ...auth.bindings, entryId),
    );
  } else if (entryType === 'Vendor Issue') {
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_vendors SET receivable_paisa = receivable_paisa + ?
        WHERE vendor_id=? AND status='Active'
          AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
      `)
        .bind(amountPaisa, vendorId, ...auth.bindings, entryId),
    );
  } else {
    stmts.push(
      auth.db
        .prepare(`
        UPDATE owner_vendors SET receivable_paisa = receivable_paisa - ?
        WHERE vendor_id=? AND status='Active' AND receivable_paisa >= ?
          AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
      `)
        .bind(amountPaisa, vendorId, amountPaisa, ...auth.bindings, entryId),
    );
  }

  for (const it of parsed.items) {
    if (isStockOut) {
      stmts.push(
        auth.db
          .prepare(`
          UPDATE owner_mvp_product_stock
          SET quantity_micro = quantity_micro - ?
          WHERE product_id=? AND quantity_micro >= ?
            AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
        `)
          .bind(it.qtyMicro, it.productId, it.qtyMicro, ...auth.bindings, entryId),
      );
    } else {
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
          SELECT ?, ?
          WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_vendor_ledger WHERE entry_id=?)
          ON CONFLICT(product_id) DO UPDATE
            SET quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
        `)
          .bind(it.productId, it.qtyMicro, ...auth.bindings, entryId),
      );
    }
  }

  stmts.push(
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_vendors WHERE vendor_id=? AND status='Active') AS vendor_ok
    `)
      .bind(...auth.bindings, vendorId),
  );

  const results = await auth.db.batch<D1QueryResultLike>(stmts);
  if (results.some((r) => r?.success !== true)) throw new Error('Vendor ledger write unavailable');
  const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.vendor_ok === 0) return { status: 'not-found' };
    return {
      status: 'conflict',
      message: 'Insufficient product stock or vendor balance for this operation.',
    };
  }
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}
