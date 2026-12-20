/**
 * M12 Phase 2, Phase 3 & Phase 4 (P2-T1 / P3-T2 / P4-T3): Local SQLite Shadow-Read & Outbox Adapter.
 *
 * - Pure TypeScript core operating over an injectable `SqliteStatementDriver`
 *   (mounted on `@sqlite.org/sqlite-wasm` `opfs-sahpool` in the browser Worker
 *   and on `node:sqlite` in automated CI verification).
 * - Schema v1: mirrors live ERP `RawBundle` slices atomically while stripping
 *   sensitive auth/credential keys and isolating data per shop.
 * - Schema v2 (additive, non-destructive upgrade): adds `m12_outbox`,
 *   `m12_sync_cursors`, and `m12_local_id_map` for transactional optimistic
 *   writes, crash-safe outbox recovery, newest-first temp-ID remapping with
 *   safe empty-outbox pruning, and delta sync.
 */
import {
  LOCAL_SQLITE_SCHEMA_VERSION,
  buildShopSqliteFilename,
  isValidLocalSqliteShopId,
} from './local-sqlite-protocol.ts';

export type SqlPrimitive = string | number | null | Uint8Array;

export interface SqliteStatementDriver {
  exec(sql: string): void;
  run(sql: string, params?: readonly SqlPrimitive[]): { readonly changes: number };
  all(sql: string, params?: readonly SqlPrimitive[]): readonly Record<string, unknown>[];
  get(sql: string, params?: readonly SqlPrimitive[]): Record<string, unknown> | null;
  close(): void;
}

export interface LocalSqliteAdapterOptions {
  readonly shopId: string;
  readonly driver: SqliteStatementDriver;
}

export interface ShadowMirrorCounts {
  readonly products: number;
  readonly parties: number;
  readonly sales: number;
  readonly purchases: number;
  readonly bankAccounts: number;
  readonly expenses: number;
  readonly settings: number;
}

export interface ShadowMirrorResult {
  readonly shopId: string;
  readonly filename: string;
  readonly schemaVersion: typeof LOCAL_SQLITE_SCHEMA_VERSION;
  readonly syncedAtMs: number;
  readonly counts: ShadowMirrorCounts;
}

export interface ShadowDashboardSummary {
  readonly productCount: number;
  readonly activeProductCount: number;
  readonly lowStockCount: number;
  readonly totalStockValue: number;
  readonly partyCount: number;
  readonly totalReceivable: number;
  readonly totalPayable: number;
  readonly salesCount: number;
  readonly totalSalesAmount: number;
  readonly totalSalesDue: number;
  readonly purchaseCount: number;
  readonly totalPurchaseAmount: number;
  readonly totalExpenseAmount: number;
  readonly totalBankBalance: number;
}

export interface ShadowProductRow {
  readonly id: string;
  readonly name: string;
  readonly sku: string;
  readonly category: string;
  readonly unit: string;
  readonly stock: number;
  readonly reorderLevel: number;
  readonly purchasePrice: number;
  readonly sellingPrice: number;
  readonly status: string;
}

export interface ShadowPartyRow {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly primaryRole: string;
  readonly roles: readonly string[];
  readonly receivable: number;
  readonly payable: number;
  readonly status: string;
}

export interface ShadowReportsSummary {
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly salesCount: number;
  readonly salesTotal: number;
  readonly purchasesCount: number;
  readonly purchasesTotal: number;
  readonly expensesCount: number;
  readonly expensesTotal: number;
  readonly netOperatingFlow: number;
}

export interface ShadowParityMismatch {
  readonly field: string;
  readonly expected: number;
  readonly actual: number;
}

export interface ShadowParityResult {
  readonly status: 'ok' | 'error';
  readonly matched: boolean;
  readonly mismatches: readonly ShadowParityMismatch[];
  readonly latencyMs: number;
  readonly counts: {
    readonly products: number;
    readonly parties: number;
    readonly sales: number;
    readonly purchases: number;
  } | null;
  readonly error?: string;
}

export type SqliteOutboxStatus = 'queued' | 'syncing' | 'conflict' | 'failed';
export type SqliteOutboxResultStatus = 'synced' | SqliteOutboxStatus;
export type SqliteOptimisticProjectionKind = 'product' | 'party' | 'sale' | 'purchase' | 'expense';
export type SqliteEntityType =
  | 'product'
  | 'party'
  | 'sale'
  | 'purchase'
  | 'expense'
  | 'bank_account';
export type SqliteSyncSlice =
  | 'products'
  | 'parties'
  | 'sales'
  | 'purchases'
  | 'bankAccounts'
  | 'expenses'
  | 'settings';

export interface SqliteOutboxRecord {
  readonly operationId: string;
  readonly shopId: string;
  readonly endpoint: string;
  readonly method: 'POST';
  readonly payload: Record<string, unknown>;
  readonly payloadSha256: string;
  readonly dependsOnOperationId: string | null;
  readonly status: SqliteOutboxStatus;
  readonly retryCount: number;
  readonly interruptedRecoveryCount: number;
  readonly lastError: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SqliteOptimisticProjection {
  readonly kind: SqliteOptimisticProjectionKind;
  readonly row: Record<string, unknown>;
}

export interface EnqueueSqliteOutboxWriteInput {
  readonly operationId: string;
  readonly endpoint: string;
  readonly payload: Record<string, unknown>;
  readonly payloadSha256?: string;
  readonly dependsOnOperationId?: string | null;
  readonly createdAtMs?: number;
  readonly optimisticProjection?: SqliteOptimisticProjection;
}

export interface EnqueueSqliteOutboxWriteResult {
  readonly duplicate: boolean;
  readonly record: SqliteOutboxRecord;
}

export interface ListPendingOutboxOptions {
  readonly includeStatuses?: readonly SqliteOutboxStatus[];
  readonly recoverInterruptedSyncing?: boolean;
  readonly limit?: number;
}

export interface SqliteLocalIdMappingInput {
  readonly localId: string;
  readonly entityType: SqliteEntityType;
  readonly serverId: string;
}

export interface SqliteLocalIdMappingRecord {
  readonly localId: string;
  readonly entityType: SqliteEntityType;
  readonly serverId: string;
  readonly operationId: string;
  readonly mappedAtMs: number;
}

export interface MarkSqliteOutboxResultInput {
  readonly operationId: string;
  readonly status: SqliteOutboxResultStatus;
  readonly incrementRetry?: boolean;
  readonly lastError?: string | null;
  readonly updatedAtMs?: number;
  readonly idMappings?: readonly SqliteLocalIdMappingInput[];
}

export interface MarkSqliteOutboxResultOutput {
  readonly operationId: string;
  readonly status: SqliteOutboxResultStatus;
  readonly removed: boolean;
  readonly updated: boolean;
  readonly mappingsRecorded: number;
}

export interface ListLocalIdMappingsOptions {
  readonly entityType?: SqliteEntityType;
  readonly localId?: string;
  readonly order?: 'asc' | 'desc';
  readonly limit?: number;
}

export interface PruneLocalIdMappingsOptions {
  readonly maxEntries?: number;
  readonly olderThanMs?: number;
  readonly requireEmptyOutbox?: boolean;
}

export interface PruneLocalIdMappingsResult {
  readonly prunedCount: number;
  readonly remainingCount: number;
  readonly skippedBecauseOutboxNotEmpty: boolean;
}

export interface SqliteSyncCursor {
  readonly slice: SqliteSyncSlice;
  readonly cursor: string;
  readonly watermarkMs: number;
  readonly updatedAtMs: number;
}

export interface SqliteDeltaSliceChange {
  readonly upserts?: readonly Record<string, unknown>[];
  readonly deletes?: readonly string[];
}

export interface SqliteDeltaSettingsChange {
  readonly upserts?: Record<string, unknown>;
  readonly deletes?: readonly string[];
}

export interface SqliteDeltaCursorInput {
  readonly slice: SqliteSyncSlice;
  readonly cursor: string;
  readonly watermarkMs: number;
}

export interface ApplyDeltaBatchInput {
  readonly slices?: {
    readonly products?: SqliteDeltaSliceChange;
    readonly parties?: SqliteDeltaSliceChange;
    readonly sales?: SqliteDeltaSliceChange;
    readonly purchases?: SqliteDeltaSliceChange;
    readonly bankAccounts?: SqliteDeltaSliceChange;
    readonly expenses?: SqliteDeltaSliceChange;
    readonly settings?: SqliteDeltaSettingsChange;
  };
  readonly cursors?: readonly SqliteDeltaCursorInput[];
  readonly appliedAtMs?: number;
}

export interface ApplyDeltaBatchResult {
  readonly upsertedCount: number;
  readonly deletedCount: number;
  readonly cursorsUpdated: number;
  readonly appliedAtMs: number;
}

export interface LocalSqliteAdapter {
  readonly shopId: string;
  readonly filename: string;
  init(): Promise<void>;
  mirrorRawBundle(
    bundle: Record<string, unknown>,
    options?: { readonly syncedAtMs?: number },
  ): Promise<ShadowMirrorResult>;
  queryDashboardSummary(): Promise<ShadowDashboardSummary>;
  queryProducts(filters?: {
    readonly search?: string;
    readonly category?: string;
    readonly lowStockOnly?: boolean;
    readonly limit?: number;
  }): Promise<readonly ShadowProductRow[]>;
  queryParties(filters?: {
    readonly role?: string;
    readonly search?: string;
    readonly dueOnly?: boolean;
    readonly limit?: number;
  }): Promise<readonly ShadowPartyRow[]>;
  queryReportsSummary(filters?: {
    readonly fromDate?: string;
    readonly toDate?: string;
  }): Promise<ShadowReportsSummary>;
  compareShadowReadParity(bundle: Record<string, unknown>): Promise<ShadowParityResult>;
  enqueueOutboxWrite(input: EnqueueSqliteOutboxWriteInput): Promise<EnqueueSqliteOutboxWriteResult>;
  listPendingOutbox(options?: ListPendingOutboxOptions): Promise<readonly SqliteOutboxRecord[]>;
  markOutboxResult(input: MarkSqliteOutboxResultInput): Promise<MarkSqliteOutboxResultOutput>;
  listLocalIdMappings(
    options?: ListLocalIdMappingsOptions,
  ): Promise<readonly SqliteLocalIdMappingRecord[]>;
  pruneLocalIdMappings(
    options?: PruneLocalIdMappingsOptions,
  ): Promise<PruneLocalIdMappingsResult>;
  getSyncCursors(): Promise<Record<string, SqliteSyncCursor>>;
  applyDeltaBatch(input: ApplyDeltaBatchInput): Promise<ApplyDeltaBatchResult>;
  wipeShopData(): Promise<void>;
  close(): void;
}

const SENSITIVE_KEY_RE =
  /(?:^password$|^pin$|^otp$|^jwt$|^bearer$|^authorization$|password_?hash|pin_?hash|quick_?pin|passcode|session_?token|token_?hash|access_?token|refresh_?token|recovery_?code|master_?key|backup_?key|secret|api_?key|private_?key|cookie|credential|totp)/i;
const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SANITIZE_DEPTH = 32;
const UNSAFE_ID_CHAR_RE = /[\s\u0000-\u001f\u007f]/;

const OFFLINE_BLOCKED_ENDPOINT_PREFIXES = [
  '/api/owner/delete-engine/',
  '/api/owner/edit-engine/',
  '/api/owner/cash-session/close',
  '/api/owner/settings',
  '/api/owner/invoice-profile',
  '/api/owner/roles',
  '/api/owner/users',
  '/api/owner/returns/delete',
  '/api/owner/returns/update',
  '/api/owner/sales/update',
  '/api/owner/purchases/update',
  '/api/owner/customers/delete',
  '/api/owner/bank/ledger/reverse',
] as const;

const VALID_OUTBOX_STATUSES: ReadonlySet<string> = new Set(['queued', 'syncing', 'conflict', 'failed']);
const VALID_RESULT_STATUSES: ReadonlySet<string> = new Set([
  'synced',
  'queued',
  'syncing',
  'conflict',
  'failed',
]);
const VALID_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'product',
  'party',
  'sale',
  'purchase',
  'expense',
  'bank_account',
]);
const VALID_SYNC_SLICES: ReadonlySet<string> = new Set([
  'products',
  'parties',
  'sales',
  'purchases',
  'bankAccounts',
  'expenses',
  'settings',
]);

const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS m12_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS m12_products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku TEXT NOT NULL,
  category TEXT NOT NULL,
  unit TEXT NOT NULL,
  stock REAL NOT NULL,
  reorder_level REAL NOT NULL,
  purchase_price REAL NOT NULL,
  selling_price REAL NOT NULL,
  status TEXT NOT NULL,
  is_active INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_products_category ON m12_products(category);
CREATE INDEX IF NOT EXISTS idx_m12_products_low_stock ON m12_products(is_active, stock, reorder_level);

CREATE TABLE IF NOT EXISTS m12_parties (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  primary_role TEXT NOT NULL,
  roles_text TEXT NOT NULL,
  receivable REAL NOT NULL,
  payable REAL NOT NULL,
  status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_parties_role ON m12_parties(primary_role);
CREATE INDEX IF NOT EXISTS idx_m12_parties_due ON m12_parties(receivable, payable);

CREATE TABLE IF NOT EXISTS m12_sales (
  id TEXT PRIMARY KEY,
  sale_date TEXT NOT NULL,
  party_id TEXT NOT NULL,
  party_name TEXT NOT NULL,
  total REAL NOT NULL,
  paid REAL NOT NULL,
  due REAL NOT NULL,
  status TEXT NOT NULL,
  is_voided INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_sales_date ON m12_sales(is_voided, sale_date);

CREATE TABLE IF NOT EXISTS m12_purchases (
  id TEXT PRIMARY KEY,
  purchase_date TEXT NOT NULL,
  supplier_id TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  total REAL NOT NULL,
  paid REAL NOT NULL,
  due REAL NOT NULL,
  status TEXT NOT NULL,
  is_voided INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_purchases_date ON m12_purchases(is_voided, purchase_date);

CREATE TABLE IF NOT EXISTS m12_bank_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  account_type TEXT NOT NULL,
  balance REAL NOT NULL,
  status TEXT NOT NULL,
  is_active INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS m12_expenses (
  id TEXT PRIMARY KEY,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  status TEXT NOT NULL,
  is_voided INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_expenses_date ON m12_expenses(is_voided, expense_date);

CREATE TABLE IF NOT EXISTS m12_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);
`;

const SCHEMA_V2_SQL = `
CREATE TABLE IF NOT EXISTS m12_outbox (
  operation_id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  depends_on_operation_id TEXT,
  status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  interrupted_recovery_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_outbox_status_created
  ON m12_outbox(status, created_at_ms, operation_id);
CREATE INDEX IF NOT EXISTS idx_m12_outbox_depends
  ON m12_outbox(depends_on_operation_id);

CREATE TABLE IF NOT EXISTS m12_sync_cursors (
  slice TEXT PRIMARY KEY,
  cursor_value TEXT NOT NULL,
  watermark_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS m12_local_id_map (
  local_id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  server_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  mapped_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_m12_local_id_map_entity
  ON m12_local_id_map(entity_type, server_id);
CREATE INDEX IF NOT EXISTS idx_m12_local_id_map_mapped_at
  ON m12_local_id_map(mapped_at_ms DESC, local_id DESC);
`;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Record<string, unknown> => asRecord(item) !== null);
}

function toText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function isVoidedStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'void' || s === 'voided' || s === 'deleted' || s === 'cancelled' || s === 'canceled';
}

function isInactiveStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === 'inactive' || s === 'disabled' || s === 'archived' || s === 'deleted';
}

function escapeLikePattern(term: string): string {
  return term.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function clampLimit(limit: unknown, fallback = 200): number {
  const n = Number(limit);
  if (!Number.isInteger(n) || n <= 0) return fallback;
  return Math.min(n, 500);
}

function normalizeDatePrefix(raw: unknown): string {
  const s = toText(raw);
  return s.length >= 10 ? s.slice(0, 10) : s;
}

function sanitizeRoleToken(raw: unknown): string {
  return toText(raw).toLowerCase().replace(/\|/g, '');
}

function resolveSyncedAtMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.trunc(raw);
  }
  return Date.now();
}

function validateSafeId(raw: unknown, fieldName: string, maxLen = 64): string {
  if (typeof raw !== 'string') {
    throw new Error(`Invalid ${fieldName} for Local SQLite operation`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || UNSAFE_ID_CHAR_RE.test(trimmed)) {
    throw new Error(`Invalid ${fieldName} for Local SQLite operation`);
  }
  return trimmed;
}

function isBlockedOfflineEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || !endpoint.startsWith('/api/owner/')) return true;
  if (endpoint.includes('?')) return true;
  return OFFLINE_BLOCKED_ENDPOINT_PREFIXES.some(
    (prefix) => endpoint === prefix || endpoint.startsWith(prefix),
  );
}

function deduplicateById<T extends { readonly id: string }>(items: readonly T[]): readonly T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

function sanitizeValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (depth >= MAX_SANITIZE_DEPTH) return null;
  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const out = value.map((item) => sanitizeValue(item, seen, depth + 1));
    seen.delete(value);
    return out;
  }
  const rec = asRecord(value);
  if (!rec) return value;
  if (seen.has(rec)) return null;
  seen.add(rec);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (FORBIDDEN_OBJECT_KEYS.has(k) || SENSITIVE_KEY_RE.test(k)) continue;
    out[k] = sanitizeValue(v, seen, depth + 1);
  }
  seen.delete(rec);
  return out;
}

function canonicalizeStrict(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (depth > MAX_SANITIZE_DEPTH) {
    throw new Error('Local SQLite outbox payload exceeds maximum nesting depth');
  }
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'object') return value;

  if (seen.has(value)) {
    throw new Error('Local SQLite outbox payload must not contain cyclic references');
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) =>
        item === undefined ? null : canonicalizeStrict(item, seen, depth + 1),
      );
    }
    const rec = value as Record<string, unknown>;
    const sortedKeys = Object.keys(rec).sort();
    const out: Record<string, unknown> = {};
    for (const k of sortedKeys) {
      if (FORBIDDEN_OBJECT_KEYS.has(k)) continue;
      const v = rec[k];
      if (v === undefined) continue;
      out[k] = canonicalizeStrict(v, seen, depth + 1);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

async function computeCanonicalSha256(payload: unknown): Promise<string> {
  const canonicalJson = JSON.stringify(canonicalizeStrict(payload, new WeakSet<object>(), 0));
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('Web Crypto SHA-256 unavailable');
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Recursively strips authentication, session, PIN, password, prototype, or
 * secret keys with cycle and depth guards so no credential material ever
 * enters local SQLite storage.
 */
export function stripSensitiveFields<T>(value: T): T {
  return sanitizeValue(value, new WeakSet<object>(), 0) as T;
}

interface NormalizedProduct {
  readonly id: string;
  readonly name: string;
  readonly sku: string;
  readonly category: string;
  readonly unit: string;
  readonly stock: number;
  readonly reorderLevel: number;
  readonly purchasePrice: number;
  readonly sellingPrice: number;
  readonly status: string;
  readonly isActive: number;
}

interface NormalizedParty {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly primaryRole: string;
  readonly rolesText: string;
  readonly receivable: number;
  readonly payable: number;
  readonly status: string;
}

interface NormalizedSale {
  readonly id: string;
  readonly saleDate: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly total: number;
  readonly paid: number;
  readonly due: number;
  readonly status: string;
  readonly isVoided: number;
}

interface NormalizedPurchase {
  readonly id: string;
  readonly purchaseDate: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly total: number;
  readonly paid: number;
  readonly due: number;
  readonly status: string;
  readonly isVoided: number;
}

interface NormalizedBankAccount {
  readonly id: string;
  readonly name: string;
  readonly accountType: string;
  readonly balance: number;
  readonly status: string;
  readonly isActive: number;
}

interface NormalizedExpense {
  readonly id: string;
  readonly expenseDate: string;
  readonly category: string;
  readonly amount: number;
  readonly status: string;
  readonly isVoided: number;
}

interface NormalizedBundle {
  readonly products: readonly NormalizedProduct[];
  readonly parties: readonly NormalizedParty[];
  readonly sales: readonly NormalizedSale[];
  readonly purchases: readonly NormalizedPurchase[];
  readonly bankAccounts: readonly NormalizedBankAccount[];
  readonly expenses: readonly NormalizedExpense[];
  readonly settingsEntries: readonly [string, string][];
}

function normalizeProductRow(row: Record<string, unknown>, fallbackId: string): NormalizedProduct {
  const status = toText(row.status, 'active');
  return {
    id: toText(row.id ?? row.productId ?? row.product_id, fallbackId),
    name: toText(row.name ?? row.productName ?? row.product_name),
    sku: toText(row.sku ?? row.code),
    category: toText(row.category ?? row.categoryName),
    unit: toText(row.unit ?? row.baseUnit ?? row.base_unit),
    stock: toNum(row.stock ?? row.currentStock ?? row.qty ?? row.quantity),
    reorderLevel: toNum(row.reorderLevel ?? row.reorder_level ?? row.minStock ?? row.min_stock),
    purchasePrice: toNum(row.purchasePrice ?? row.purchase_price ?? row.costPrice ?? row.unitCost),
    sellingPrice: toNum(row.sellingPrice ?? row.selling_price ?? row.price),
    status,
    isActive: isInactiveStatus(status) ? 0 : 1,
  };
}

function normalizePartyRow(row: Record<string, unknown>, fallbackId: string): NormalizedParty {
  const primaryRole = toText(row.role ?? row.partyType ?? row.type, 'Customer');
  const roleList = new Set<string>();
  const cleanPrimary = sanitizeRoleToken(primaryRole);
  if (cleanPrimary) roleList.add(cleanPrimary);
  if (Array.isArray(row.roles)) {
    for (const r of row.roles) {
      const clean = sanitizeRoleToken(r);
      if (clean) roleList.add(clean);
    }
  }
  const rolesText = roleList.size > 0 ? `|${Array.from(roleList).join('|')}|` : '|customer|';
  return {
    id: toText(row.id ?? row.partyId ?? row.party_id, fallbackId),
    name: toText(row.name ?? row.partyName),
    phone: toText(row.phone ?? row.mobile),
    primaryRole,
    rolesText,
    receivable: toNum(row.receivable ?? row.customerDue ?? row.dueReceivable),
    payable: toNum(row.payable ?? row.supplierDue ?? row.duePayable),
    status: toText(row.status, 'active'),
  };
}

function normalizeSaleRow(row: Record<string, unknown>, fallbackId: string): NormalizedSale {
  const status = toText(row.status, 'posted');
  const total = toNum(row.total ?? row.grandTotal ?? row.netTotal);
  const paid = toNum(row.paid ?? row.paidAmount);
  const due = row.due !== undefined ? toNum(row.due) : Math.max(0, total - paid);
  return {
    id: toText(row.invoiceId ?? row.invoice_id ?? row.invoice ?? row.id, fallbackId),
    saleDate: normalizeDatePrefix(row.date ?? row.saleDate ?? row.createdAt),
    partyId: toText(row.partyId ?? row.customerId),
    partyName: toText(row.partyName ?? row.customerName ?? row.customer),
    total,
    paid,
    due,
    status,
    isVoided: isVoidedStatus(status) ? 1 : 0,
  };
}

function normalizePurchaseRow(row: Record<string, unknown>, fallbackId: string): NormalizedPurchase {
  const status = toText(row.status, 'posted');
  const total = toNum(row.total ?? row.grandTotal);
  const paid = toNum(row.paid ?? row.paidAmount);
  const due = row.due !== undefined ? toNum(row.due) : Math.max(0, total - paid);
  return {
    id: toText(row.purchaseId ?? row.purchase_id ?? row.id, fallbackId),
    purchaseDate: normalizeDatePrefix(row.date ?? row.purchaseDate ?? row.createdAt),
    supplierId: toText(row.supplierId ?? row.partyId),
    supplierName: toText(row.supplierName ?? row.supplier),
    total,
    paid,
    due,
    status,
    isVoided: isVoidedStatus(status) ? 1 : 0,
  };
}

function normalizeBankAccountRow(
  row: Record<string, unknown>,
  fallbackId: string,
): NormalizedBankAccount {
  const status = toText(row.status, 'active');
  return {
    id: toText(row.id ?? row.accountId ?? row.account_id, fallbackId),
    name: toText(row.name ?? row.accountName),
    accountType: toText(row.type ?? row.accountType, 'bank'),
    balance: toNum(row.balance ?? row.currentBalance),
    status,
    isActive: isInactiveStatus(status) ? 0 : 1,
  };
}

function normalizeExpenseRow(row: Record<string, unknown>, fallbackId: string): NormalizedExpense {
  const status = toText(row.status, 'active');
  return {
    id: toText(row.expenseId ?? row.expense_id ?? row.id, fallbackId),
    expenseDate: normalizeDatePrefix(row.date ?? row.expenseDate ?? row.createdAt),
    category: toText(row.category ?? row.categoryName),
    amount: toNum(row.amount ?? row.total),
    status,
    isVoided: isVoidedStatus(status) ? 1 : 0,
  };
}

function normalizeRawBundle(bundle: Record<string, unknown>): NormalizedBundle {
  const rawCatalog = asArray(bundle.catalog ?? bundle.products);
  const products = deduplicateById(
    rawCatalog.map((row, idx) => normalizeProductRow(row, `prod-${idx + 1}`)),
  );

  const rawParties = asArray(bundle.parties);
  const parties = deduplicateById(
    rawParties.map((row, idx) => normalizePartyRow(row, `party-${idx + 1}`)),
  );

  const rawSales = asArray(bundle.sales);
  const sales = deduplicateById(
    rawSales.map((row, idx) => normalizeSaleRow(row, `sale-${idx + 1}`)),
  );

  const rawPurchases = asArray(bundle.purchases);
  const purchases = deduplicateById(
    rawPurchases.map((row, idx) => normalizePurchaseRow(row, `purchase-${idx + 1}`)),
  );

  const rawBank = asArray(bundle.bankAccounts);
  const bankAccounts = deduplicateById(
    rawBank.map((row, idx) => normalizeBankAccountRow(row, `acc-${idx + 1}`)),
  );

  const expContainer = asRecord(bundle.expenses);
  const rawExpenses = Array.isArray(bundle.expenses)
    ? asArray(bundle.expenses)
    : asArray(expContainer?.expenses ?? expContainer?.rows ?? expContainer?.items);
  const expenses = deduplicateById(
    rawExpenses.map((row, idx) => normalizeExpenseRow(row, `exp-${idx + 1}`)),
  );

  const cleanSettings = stripSensitiveFields(asRecord(bundle.settings) ?? {});
  const settingsEntries: [string, string][] = Object.entries(cleanSettings).map(([k, v]) => [
    k,
    JSON.stringify(v ?? null),
  ]);

  return {
    products,
    parties,
    sales,
    purchases,
    bankAccounts,
    expenses,
    settingsEntries,
  };
}

function computeExpectedDashboardSummary(norm: NormalizedBundle): ShadowDashboardSummary {
  let activeProductCount = 0;
  let lowStockCount = 0;
  let totalStockValue = 0;
  for (const p of norm.products) {
    if (p.isActive === 1) {
      activeProductCount += 1;
      if (p.reorderLevel > 0 && p.stock <= p.reorderLevel) lowStockCount += 1;
      if (p.stock > 0) totalStockValue += p.stock * p.purchasePrice;
    }
  }

  let totalReceivable = 0;
  let totalPayable = 0;
  for (const pt of norm.parties) {
    totalReceivable += pt.receivable;
    totalPayable += pt.payable;
  }

  let salesCount = 0;
  let totalSalesAmount = 0;
  let totalSalesDue = 0;
  for (const s of norm.sales) {
    if (s.isVoided === 0) {
      salesCount += 1;
      totalSalesAmount += s.total;
      totalSalesDue += s.due;
    }
  }

  let purchaseCount = 0;
  let totalPurchaseAmount = 0;
  for (const p of norm.purchases) {
    if (p.isVoided === 0) {
      purchaseCount += 1;
      totalPurchaseAmount += p.total;
    }
  }

  let totalExpenseAmount = 0;
  for (const e of norm.expenses) {
    if (e.isVoided === 0) totalExpenseAmount += e.amount;
  }

  let totalBankBalance = 0;
  for (const b of norm.bankAccounts) {
    if (b.isActive === 1) totalBankBalance += b.balance;
  }

  return {
    productCount: norm.products.length,
    activeProductCount,
    lowStockCount,
    totalStockValue: roundMoney(totalStockValue),
    partyCount: norm.parties.length,
    totalReceivable: roundMoney(totalReceivable),
    totalPayable: roundMoney(totalPayable),
    salesCount,
    totalSalesAmount: roundMoney(totalSalesAmount),
    totalSalesDue: roundMoney(totalSalesDue),
    purchaseCount,
    totalPurchaseAmount: roundMoney(totalPurchaseAmount),
    totalExpenseAmount: roundMoney(totalExpenseAmount),
    totalBankBalance: roundMoney(totalBankBalance),
  };
}

function parseOutboxRow(row: Record<string, unknown>): SqliteOutboxRecord {
  let payload: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(toText(row.payload_json, '{}'));
    payload = asRecord(parsed) ?? {};
  } catch {
    payload = {};
  }
  const rawStatus = toText(row.status, 'queued');
  const status: SqliteOutboxStatus = VALID_OUTBOX_STATUSES.has(rawStatus)
    ? (rawStatus as SqliteOutboxStatus)
    : 'queued';
  return {
    operationId: toText(row.operation_id),
    shopId: toText(row.shop_id),
    endpoint: toText(row.endpoint),
    method: 'POST',
    payload,
    payloadSha256: toText(row.payload_sha256),
    dependsOnOperationId:
      typeof row.depends_on_operation_id === 'string' && row.depends_on_operation_id.trim()
        ? row.depends_on_operation_id.trim()
        : null,
    status,
    retryCount: Math.max(0, Math.trunc(toNum(row.retry_count))),
    interruptedRecoveryCount: Math.max(0, Math.trunc(toNum(row.interrupted_recovery_count))),
    lastError:
      typeof row.last_error === 'string' && row.last_error.length > 0 ? row.last_error : null,
    createdAtMs: Math.trunc(toNum(row.created_at_ms)),
    updatedAtMs: Math.trunc(toNum(row.updated_at_ms)),
  };
}

export function createLocalSqliteAdapter(options: LocalSqliteAdapterOptions): LocalSqliteAdapter {
  const { shopId, driver } = options;
  if (!isValidLocalSqliteShopId(shopId)) {
    throw new Error('Invalid shopId for LocalSqliteAdapter');
  }
  const filename = buildShopSqliteFilename(shopId);

  function upsertProduct(p: NormalizedProduct): void {
    driver.run(
      `INSERT OR REPLACE INTO m12_products
       (id, name, sku, category, unit, stock, reorder_level, purchase_price, selling_price, status, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.id,
        p.name,
        p.sku,
        p.category,
        p.unit,
        p.stock,
        p.reorderLevel,
        p.purchasePrice,
        p.sellingPrice,
        p.status,
        p.isActive,
      ],
    );
  }

  function upsertParty(pt: NormalizedParty): void {
    driver.run(
      `INSERT OR REPLACE INTO m12_parties
       (id, name, phone, primary_role, roles_text, receivable, payable, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [pt.id, pt.name, pt.phone, pt.primaryRole, pt.rolesText, pt.receivable, pt.payable, pt.status],
    );
  }

  function upsertSale(s: NormalizedSale): void {
    driver.run(
      `INSERT OR REPLACE INTO m12_sales
       (id, sale_date, party_id, party_name, total, paid, due, status, is_voided)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [s.id, s.saleDate, s.partyId, s.partyName, s.total, s.paid, s.due, s.status, s.isVoided],
    );
  }

  function upsertPurchase(p: NormalizedPurchase): void {
    driver.run(
      `INSERT OR REPLACE INTO m12_purchases
       (id, purchase_date, supplier_id, supplier_name, total, paid, due, status, is_voided)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, p.purchaseDate, p.supplierId, p.supplierName, p.total, p.paid, p.due, p.status, p.isVoided],
    );
  }

  function upsertBankAccount(b: NormalizedBankAccount): void {
    driver.run(
      `INSERT OR REPLACE INTO m12_bank_accounts
       (id, name, account_type, balance, status, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [b.id, b.name, b.accountType, b.balance, b.status, b.isActive],
    );
  }

  function upsertExpense(e: NormalizedExpense): void {
    driver.run(
      `INSERT OR REPLACE INTO m12_expenses
       (id, expense_date, category, amount, status, is_voided)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [e.id, e.expenseDate, e.category, e.amount, e.status, e.isVoided],
    );
  }

  function applyOptimisticProjection(
    projection: SqliteOptimisticProjection,
    operationId: string,
  ): void {
    const row = asRecord(projection?.row);
    if (!row) {
      throw new Error('Invalid optimistic projection row');
    }
    switch (projection.kind) {
      case 'product':
        upsertProduct(normalizeProductRow(row, `tmp-prod-${operationId}`));
        return;
      case 'party':
        upsertParty(normalizePartyRow(row, `tmp-party-${operationId}`));
        return;
      case 'sale':
        upsertSale(normalizeSaleRow(row, `tmp-sale-${operationId}`));
        return;
      case 'purchase':
        upsertPurchase(normalizePurchaseRow(row, `tmp-purchase-${operationId}`));
        return;
      case 'expense':
        upsertExpense(normalizeExpenseRow(row, `tmp-exp-${operationId}`));
        return;
      default:
        throw new Error(`Unsupported optimistic projection kind: ${String((projection as { kind?: unknown }).kind)}`);
    }
  }

  async function init(): Promise<void> {
    driver.exec('BEGIN IMMEDIATE');
    try {
      driver.exec(SCHEMA_V1_SQL);
      driver.exec(SCHEMA_V2_SQL);
      driver.run(
        'INSERT OR REPLACE INTO m12_meta(key, value) VALUES (?, ?)',
        ['schema_version', String(LOCAL_SQLITE_SCHEMA_VERSION)],
      );
      driver.run(
        'INSERT OR REPLACE INTO m12_meta(key, value) VALUES (?, ?)',
        ['shop_id', shopId],
      );
      driver.exec('COMMIT');
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore rollback failure if transaction never started
      }
      throw err;
    }
  }

  async function mirrorRawBundle(
    bundle: Record<string, unknown>,
    opts: { readonly syncedAtMs?: number } = {},
  ): Promise<ShadowMirrorResult> {
    const syncedAtMs = resolveSyncedAtMs(opts.syncedAtMs);
    const norm = normalizeRawBundle(bundle);

    driver.exec('BEGIN IMMEDIATE');
    try {
      driver.exec(`
        DELETE FROM m12_products;
        DELETE FROM m12_parties;
        DELETE FROM m12_sales;
        DELETE FROM m12_purchases;
        DELETE FROM m12_bank_accounts;
        DELETE FROM m12_expenses;
        DELETE FROM m12_settings;
      `);

      for (const p of norm.products) upsertProduct(p);
      for (const pt of norm.parties) upsertParty(pt);
      for (const s of norm.sales) upsertSale(s);
      for (const p of norm.purchases) upsertPurchase(p);
      for (const b of norm.bankAccounts) upsertBankAccount(b);
      for (const e of norm.expenses) upsertExpense(e);

      for (const [key, valJson] of norm.settingsEntries) {
        driver.run(
          'INSERT OR REPLACE INTO m12_settings(key, value_json) VALUES (?, ?)',
          [key, valJson],
        );
      }

      driver.run(
        'INSERT OR REPLACE INTO m12_meta(key, value) VALUES (?, ?)',
        ['synced_at_ms', String(syncedAtMs)],
      );

      driver.exec('COMMIT');
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore rollback failure if transaction never started
      }
      throw err;
    }

    return {
      shopId,
      filename,
      schemaVersion: LOCAL_SQLITE_SCHEMA_VERSION,
      syncedAtMs,
      counts: {
        products: norm.products.length,
        parties: norm.parties.length,
        sales: norm.sales.length,
        purchases: norm.purchases.length,
        bankAccounts: norm.bankAccounts.length,
        expenses: norm.expenses.length,
        settings: norm.settingsEntries.length,
      },
    };
  }

  async function queryDashboardSummary(): Promise<ShadowDashboardSummary> {
    const prod = driver.get(`
      SELECT
        COUNT(*) AS product_count,
        COALESCE(SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END), 0) AS active_count,
        COALESCE(SUM(CASE WHEN is_active = 1 AND reorder_level > 0 AND stock <= reorder_level THEN 1 ELSE 0 END), 0) AS low_stock_count,
        COALESCE(SUM(CASE WHEN is_active = 1 AND stock > 0 THEN stock * purchase_price ELSE 0 END), 0) AS stock_value
      FROM m12_products
    `);
    const party = driver.get(`
      SELECT
        COUNT(*) AS party_count,
        COALESCE(SUM(receivable), 0) AS total_receivable,
        COALESCE(SUM(payable), 0) AS total_payable
      FROM m12_parties
    `);
    const sale = driver.get(`
      SELECT
        COUNT(*) AS sales_count,
        COALESCE(SUM(total), 0) AS sales_total,
        COALESCE(SUM(due), 0) AS sales_due
      FROM m12_sales
      WHERE is_voided = 0
    `);
    const purchase = driver.get(`
      SELECT
        COUNT(*) AS purchase_count,
        COALESCE(SUM(total), 0) AS purchase_total
      FROM m12_purchases
      WHERE is_voided = 0
    `);
    const expense = driver.get(`
      SELECT COALESCE(SUM(amount), 0) AS expense_total
      FROM m12_expenses
      WHERE is_voided = 0
    `);
    const bank = driver.get(`
      SELECT COALESCE(SUM(balance), 0) AS bank_balance
      FROM m12_bank_accounts
      WHERE is_active = 1
    `);

    return {
      productCount: toNum(prod?.product_count),
      activeProductCount: toNum(prod?.active_count),
      lowStockCount: toNum(prod?.low_stock_count),
      totalStockValue: roundMoney(toNum(prod?.stock_value)),
      partyCount: toNum(party?.party_count),
      totalReceivable: roundMoney(toNum(party?.total_receivable)),
      totalPayable: roundMoney(toNum(party?.total_payable)),
      salesCount: toNum(sale?.sales_count),
      totalSalesAmount: roundMoney(toNum(sale?.sales_total)),
      totalSalesDue: roundMoney(toNum(sale?.sales_due)),
      purchaseCount: toNum(purchase?.purchase_count),
      totalPurchaseAmount: roundMoney(toNum(purchase?.purchase_total)),
      totalExpenseAmount: roundMoney(toNum(expense?.expense_total)),
      totalBankBalance: roundMoney(toNum(bank?.bank_balance)),
    };
  }

  async function queryProducts(
    filters: {
      readonly search?: string;
      readonly category?: string;
      readonly lowStockOnly?: boolean;
      readonly limit?: number;
    } = {},
  ): Promise<readonly ShadowProductRow[]> {
    const clauses: string[] = [];
    const params: SqlPrimitive[] = [];

    const search = toText(filters.search);
    if (search) {
      const pattern = `%${escapeLikePattern(search)}%`;
      clauses.push("(name LIKE ? ESCAPE '\\' OR sku LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern, pattern);
    }

    const category = toText(filters.category);
    if (category) {
      clauses.push('LOWER(category) = LOWER(?)');
      params.push(category);
    }

    if (filters.lowStockOnly) {
      clauses.push('is_active = 1 AND reorder_level > 0 AND stock <= reorder_level');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = clampLimit(filters.limit);
    params.push(limit);

    const rows = driver.all(
      `SELECT id, name, sku, category, unit, stock, reorder_level, purchase_price, selling_price, status
       FROM m12_products
       ${where}
       ORDER BY name ASC
       LIMIT ?`,
      params,
    );

    return rows.map((r) => ({
      id: toText(r.id),
      name: toText(r.name),
      sku: toText(r.sku),
      category: toText(r.category),
      unit: toText(r.unit),
      stock: toNum(r.stock),
      reorderLevel: toNum(r.reorder_level),
      purchasePrice: toNum(r.purchase_price),
      sellingPrice: toNum(r.selling_price),
      status: toText(r.status),
    }));
  }

  async function queryParties(
    filters: {
      readonly role?: string;
      readonly search?: string;
      readonly dueOnly?: boolean;
      readonly limit?: number;
    } = {},
  ): Promise<readonly ShadowPartyRow[]> {
    const clauses: string[] = [];
    const params: SqlPrimitive[] = [];

    const role = toText(filters.role).toLowerCase();
    if (role) {
      if (role.includes('|')) {
        return [];
      }
      clauses.push("roles_text LIKE ? ESCAPE '\\'");
      params.push(`%|${escapeLikePattern(role)}|%`);
    }

    const search = toText(filters.search);
    if (search) {
      const pattern = `%${escapeLikePattern(search)}%`;
      clauses.push("(name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')");
      params.push(pattern, pattern);
    }

    if (filters.dueOnly) {
      clauses.push('(receivable > 0 OR payable > 0)');
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = clampLimit(filters.limit);
    params.push(limit);

    const rows = driver.all(
      `SELECT id, name, phone, primary_role, roles_text, receivable, payable, status
       FROM m12_parties
       ${where}
       ORDER BY name ASC
       LIMIT ?`,
      params,
    );

    return rows.map((r) => {
      const rolesRaw = toText(r.roles_text);
      const roles = rolesRaw
        .split('|')
        .map((part) => part.trim())
        .filter(Boolean);
      return {
        id: toText(r.id),
        name: toText(r.name),
        phone: toText(r.phone),
        primaryRole: toText(r.primary_role),
        roles,
        receivable: toNum(r.receivable),
        payable: toNum(r.payable),
        status: toText(r.status),
      };
    });
  }

  async function queryReportsSummary(
    filters: { readonly fromDate?: string; readonly toDate?: string } = {},
  ): Promise<ShadowReportsSummary> {
    const fromDate = toText(filters.fromDate) || null;
    const toDate = toText(filters.toDate) || null;

    const buildDateFilter = (col: string): { sql: string; params: SqlPrimitive[] } => {
      const clauses = ['is_voided = 0'];
      const params: SqlPrimitive[] = [];
      if (fromDate) {
        clauses.push(`${col} >= ?`);
        params.push(fromDate);
      }
      if (toDate) {
        clauses.push(`${col} <= ?`);
        params.push(toDate);
      }
      return { sql: `WHERE ${clauses.join(' AND ')}`, params };
    };

    const saleFilter = buildDateFilter('sale_date');
    const saleRow = driver.get(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(total), 0) AS sum_total FROM m12_sales ${saleFilter.sql}`,
      saleFilter.params,
    );

    const purFilter = buildDateFilter('purchase_date');
    const purRow = driver.get(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(total), 0) AS sum_total FROM m12_purchases ${purFilter.sql}`,
      purFilter.params,
    );

    const expFilter = buildDateFilter('expense_date');
    const expRow = driver.get(
      `SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS sum_total FROM m12_expenses ${expFilter.sql}`,
      expFilter.params,
    );

    const salesTotal = roundMoney(toNum(saleRow?.sum_total));
    const purchasesTotal = roundMoney(toNum(purRow?.sum_total));
    const expensesTotal = roundMoney(toNum(expRow?.sum_total));

    return {
      fromDate,
      toDate,
      salesCount: toNum(saleRow?.cnt),
      salesTotal,
      purchasesCount: toNum(purRow?.cnt),
      purchasesTotal,
      expensesCount: toNum(expRow?.cnt),
      expensesTotal,
      netOperatingFlow: roundMoney(salesTotal - purchasesTotal - expensesTotal),
    };
  }

  async function compareShadowReadParity(
    bundle: Record<string, unknown>,
  ): Promise<ShadowParityResult> {
    const startedAt = Date.now();
    try {
      const norm = normalizeRawBundle(bundle);
      const expected = computeExpectedDashboardSummary(norm);
      const actual = await queryDashboardSummary();
      const mismatches: ShadowParityMismatch[] = [];

      const fields: readonly (keyof ShadowDashboardSummary)[] = [
        'productCount',
        'activeProductCount',
        'lowStockCount',
        'totalStockValue',
        'partyCount',
        'totalReceivable',
        'totalPayable',
        'salesCount',
        'totalSalesAmount',
        'totalSalesDue',
        'purchaseCount',
        'totalPurchaseAmount',
        'totalExpenseAmount',
        'totalBankBalance',
      ];

      for (const field of fields) {
        if (Math.abs(expected[field] - actual[field]) > 0.01) {
          mismatches.push({
            field,
            expected: expected[field],
            actual: actual[field],
          });
        }
      }

      return {
        status: 'ok',
        matched: mismatches.length === 0,
        mismatches,
        latencyMs: Math.max(0, Date.now() - startedAt),
        counts: {
          products: actual.productCount,
          parties: actual.partyCount,
          sales: actual.salesCount,
          purchases: actual.purchaseCount,
        },
      };
    } catch (err) {
      return {
        status: 'error',
        matched: false,
        mismatches: [],
        latencyMs: Math.max(0, Date.now() - startedAt),
        counts: null,
        error: err instanceof Error ? err.message : 'Local SQLite shadow-read failed',
      };
    }
  }

  async function enqueueOutboxWrite(
    input: EnqueueSqliteOutboxWriteInput,
  ): Promise<EnqueueSqliteOutboxWriteResult> {
    if (isBlockedOfflineEndpoint(input?.endpoint)) {
      throw new Error('This action requires an active online connection.');
    }
    const operationId = validateSafeId(input?.operationId, 'operationId');
    const rawPayload = asRecord(input?.payload);
    if (!rawPayload) {
      throw new Error('Invalid payload for enqueueOutboxWrite');
    }

    let dependsOnOperationId: string | null = null;
    if (input.dependsOnOperationId !== undefined && input.dependsOnOperationId !== null && input.dependsOnOperationId !== '') {
      dependsOnOperationId = validateSafeId(input.dependsOnOperationId, 'dependsOnOperationId');
      if (dependsOnOperationId === operationId) {
        throw new Error('Invalid dependsOnOperationId: operation cannot depend on itself');
      }
    }

    // Detect cyclic/over-deep structures before stripping sensitive keys
    canonicalizeStrict(rawPayload, new WeakSet<object>(), 0);
    const sanitizedPayload: Record<string, unknown> = {
      ...stripSensitiveFields(rawPayload),
      operationId,
    };

    const computedSha256 = await computeCanonicalSha256(sanitizedPayload);
    if (
      input.payloadSha256 !== undefined &&
      (typeof input.payloadSha256 !== 'string' || input.payloadSha256 !== computedSha256)
    ) {
      throw new Error('Payload SHA-256 mismatch for enqueueOutboxWrite');
    }
    const payloadSha256 = computedSha256;

    const createdAtMs = resolveSyncedAtMs(input.createdAtMs);
    const payloadJson = JSON.stringify(sanitizedPayload);

    driver.exec('BEGIN IMMEDIATE');
    try {
      const existing = driver.get(
        'SELECT * FROM m12_outbox WHERE operation_id = ?',
        [operationId],
      );
      if (existing) {
        const parsedExisting = parseOutboxRow(existing);
        if (
          parsedExisting.shopId === shopId &&
          parsedExisting.endpoint === input.endpoint &&
          parsedExisting.payloadSha256 === payloadSha256
        ) {
          driver.exec('COMMIT');
          return { duplicate: true, record: parsedExisting };
        }
        throw new Error('Conflicting payload or endpoint for existing operationId');
      }

      driver.run(
        `INSERT INTO m12_outbox (
           operation_id, shop_id, endpoint, method, payload_json, payload_sha256,
           depends_on_operation_id, status, retry_count, interrupted_recovery_count,
           last_error, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, 'POST', ?, ?, ?, 'queued', 0, 0, NULL, ?, ?)`,
        [
          operationId,
          shopId,
          input.endpoint,
          payloadJson,
          payloadSha256,
          dependsOnOperationId,
          createdAtMs,
          createdAtMs,
        ],
      );

      if (input.optimisticProjection !== undefined) {
        applyOptimisticProjection(input.optimisticProjection, operationId);
      }

      driver.exec('COMMIT');
      return {
        duplicate: false,
        record: {
          operationId,
          shopId,
          endpoint: input.endpoint,
          method: 'POST',
          payload: sanitizedPayload,
          payloadSha256,
          dependsOnOperationId,
          status: 'queued',
          retryCount: 0,
          interruptedRecoveryCount: 0,
          lastError: null,
          createdAtMs,
          updatedAtMs: createdAtMs,
        },
      };
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    }
  }

  async function listPendingOutbox(
    opts: ListPendingOutboxOptions = {},
  ): Promise<readonly SqliteOutboxRecord[]> {
    if (opts.recoverInterruptedSyncing === true) {
      const nowMs = Date.now();
      driver.exec('BEGIN IMMEDIATE');
      try {
        driver.run(
          `UPDATE m12_outbox
           SET status = 'queued',
               interrupted_recovery_count = interrupted_recovery_count + 1,
               updated_at_ms = ?,
               last_error = ?
           WHERE shop_id = ? AND status = 'syncing'`,
          [
            nowMs,
            'Previous sync was interrupted before confirmation; queued for safe idempotent replay.',
            shopId,
          ],
        );
        driver.exec('COMMIT');
      } catch (err) {
        try {
          driver.exec('ROLLBACK');
        } catch {
          // ignore
        }
        throw err;
      }
    }

    const clauses = ['shop_id = ?'];
    const params: SqlPrimitive[] = [shopId];

    if (Array.isArray(opts.includeStatuses) && opts.includeStatuses.length > 0) {
      const cleanStatuses = opts.includeStatuses.filter((s) => VALID_OUTBOX_STATUSES.has(s));
      if (cleanStatuses.length === 0) return [];
      clauses.push(`status IN (${cleanStatuses.map(() => '?').join(', ')})`);
      params.push(...cleanStatuses);
    }

    const limit = clampLimit(opts.limit);
    params.push(limit);

    const rows = driver.all(
      `SELECT *
       FROM m12_outbox
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at_ms ASC, operation_id ASC
       LIMIT ?`,
      params,
    );
    return rows.map(parseOutboxRow);
  }

  async function markOutboxResult(
    input: MarkSqliteOutboxResultInput,
  ): Promise<MarkSqliteOutboxResultOutput> {
    const operationId = validateSafeId(input?.operationId, 'operationId');
    if (typeof input?.status !== 'string' || !VALID_RESULT_STATUSES.has(input.status)) {
      throw new Error(`Invalid outbox result status: ${String(input?.status)}`);
    }
    const status = input.status as SqliteOutboxResultStatus;
    const updatedAtMs = resolveSyncedAtMs(input.updatedAtMs);

    const validatedMappings: SqliteLocalIdMappingInput[] = [];
    if (Array.isArray(input.idMappings)) {
      for (const item of input.idMappings) {
        const localId = validateSafeId(item?.localId, 'localId');
        const serverId = validateSafeId(item?.serverId, 'serverId');
        if (typeof item?.entityType !== 'string' || !VALID_ENTITY_TYPES.has(item.entityType)) {
          throw new Error(`Invalid entityType for idMapping: ${String(item?.entityType)}`);
        }
        validatedMappings.push({
          localId,
          entityType: item.entityType as SqliteEntityType,
          serverId,
        });
      }
    }

    driver.exec('BEGIN IMMEDIATE');
    try {
      if (status === 'synced') {
        const del = driver.run(
          'DELETE FROM m12_outbox WHERE shop_id = ? AND operation_id = ?',
          [shopId, operationId],
        );
        const removed = del.changes > 0;
        let mappingsRecorded = 0;
        if (removed) {
          for (const m of validatedMappings) {
            driver.run(
              `INSERT OR REPLACE INTO m12_local_id_map
               (local_id, entity_type, server_id, operation_id, mapped_at_ms)
               VALUES (?, ?, ?, ?, ?)`,
              [m.localId, m.entityType, m.serverId, operationId, updatedAtMs],
            );
            mappingsRecorded += 1;
          }
        }
        driver.exec('COMMIT');
        return {
          operationId,
          status: 'synced',
          removed,
          updated: false,
          mappingsRecorded,
        };
      }

      const retryInc = input.incrementRetry === true ? 1 : 0;
      const lastError =
        typeof input.lastError === 'string' && input.lastError.trim().length > 0
          ? input.lastError.trim().slice(0, 500)
          : null;
      const upd = driver.run(
        `UPDATE m12_outbox
         SET status = ?,
             retry_count = retry_count + ?,
             last_error = ?,
             updated_at_ms = ?
         WHERE shop_id = ? AND operation_id = ?`,
        [status, retryInc, lastError, updatedAtMs, shopId, operationId],
      );
      driver.exec('COMMIT');
      return {
        operationId,
        status,
        removed: false,
        updated: upd.changes > 0,
        mappingsRecorded: 0,
      };
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async function listLocalIdMappings(
    opts: ListLocalIdMappingsOptions = {},
  ): Promise<readonly SqliteLocalIdMappingRecord[]> {
    const clauses: string[] = [];
    const params: SqlPrimitive[] = [];

    if (opts.entityType !== undefined) {
      if (!VALID_ENTITY_TYPES.has(opts.entityType)) {
        return [];
      }
      clauses.push('entity_type = ?');
      params.push(opts.entityType);
    }
    if (opts.localId !== undefined && opts.localId !== '') {
      clauses.push('local_id = ?');
      params.push(validateSafeId(opts.localId, 'localId'));
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const orderDir = opts.order === 'asc' ? 'ASC' : 'DESC';
    const limit = clampLimit(opts.limit);
    params.push(limit);

    const rows = driver.all(
      `SELECT local_id, entity_type, server_id, operation_id, mapped_at_ms
       FROM m12_local_id_map
       ${where}
       ORDER BY mapped_at_ms ${orderDir}, local_id ${orderDir}
       LIMIT ?`,
      params,
    );

    return rows.map((r) => ({
      localId: toText(r.local_id),
      entityType: toText(r.entity_type) as SqliteEntityType,
      serverId: toText(r.server_id),
      operationId: toText(r.operation_id),
      mappedAtMs: Math.trunc(toNum(r.mapped_at_ms)),
    }));
  }

  async function pruneLocalIdMappings(
    opts: PruneLocalIdMappingsOptions = {},
  ): Promise<PruneLocalIdMappingsResult> {
    let maxEntries: number | null = null;
    if (opts.maxEntries !== undefined) {
      if (
        typeof opts.maxEntries !== 'number' ||
        !Number.isInteger(opts.maxEntries) ||
        opts.maxEntries < 0
      ) {
        throw new Error('Invalid maxEntries for pruneLocalIdMappings');
      }
      maxEntries = opts.maxEntries;
    }

    let olderThanMs: number | null = null;
    if (opts.olderThanMs !== undefined) {
      if (
        typeof opts.olderThanMs !== 'number' ||
        !Number.isFinite(opts.olderThanMs) ||
        opts.olderThanMs < 0
      ) {
        throw new Error('Invalid olderThanMs for pruneLocalIdMappings');
      }
      olderThanMs = Math.trunc(opts.olderThanMs);
    }

    const requireEmptyOutbox = opts.requireEmptyOutbox !== false;

    driver.exec('BEGIN IMMEDIATE');
    try {
      if (requireEmptyOutbox) {
        const outboxRow = driver.get(
          'SELECT COUNT(*) AS cnt FROM m12_outbox WHERE shop_id = ?',
          [shopId],
        );
        const pendingOutbox = Math.trunc(toNum(outboxRow?.cnt));
        if (pendingOutbox > 0) {
          const remRow = driver.get('SELECT COUNT(*) AS cnt FROM m12_local_id_map');
          driver.exec('COMMIT');
          return {
            prunedCount: 0,
            remainingCount: Math.trunc(toNum(remRow?.cnt)),
            skippedBecauseOutboxNotEmpty: true,
          };
        }
      }

      let prunedCount = 0;
      if (olderThanMs !== null) {
        const res = driver.run(
          'DELETE FROM m12_local_id_map WHERE mapped_at_ms < ?',
          [olderThanMs],
        );
        prunedCount += res.changes;
      }

      if (maxEntries !== null) {
        if (maxEntries === 0) {
          const res = driver.run('DELETE FROM m12_local_id_map');
          prunedCount += res.changes;
        } else {
          const res = driver.run(
            `DELETE FROM m12_local_id_map
             WHERE local_id NOT IN (
               SELECT local_id
               FROM m12_local_id_map
               ORDER BY mapped_at_ms DESC, local_id DESC
               LIMIT ?
             )`,
            [maxEntries],
          );
          prunedCount += res.changes;
        }
      }

      const remRow = driver.get('SELECT COUNT(*) AS cnt FROM m12_local_id_map');
      driver.exec('COMMIT');
      return {
        prunedCount,
        remainingCount: Math.trunc(toNum(remRow?.cnt)),
        skippedBecauseOutboxNotEmpty: false,
      };
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async function getSyncCursors(): Promise<Record<string, SqliteSyncCursor>> {
    const rows = driver.all(
      'SELECT slice, cursor_value, watermark_ms, updated_at_ms FROM m12_sync_cursors ORDER BY slice ASC',
    );
    const out: Record<string, SqliteSyncCursor> = {};
    for (const r of rows) {
      const slice = toText(r.slice);
      if (!VALID_SYNC_SLICES.has(slice)) continue;
      out[slice] = {
        slice: slice as SqliteSyncSlice,
        cursor: toText(r.cursor_value),
        watermarkMs: Math.trunc(toNum(r.watermark_ms)),
        updatedAtMs: Math.trunc(toNum(r.updated_at_ms)),
      };
    }
    return out;
  }

  async function applyDeltaBatch(input: ApplyDeltaBatchInput): Promise<ApplyDeltaBatchResult> {
    const appliedAtMs = resolveSyncedAtMs(input?.appliedAtMs);
    const slices = asRecord(input?.slices) ?? {};
    const cursors = Array.isArray(input?.cursors) ? input.cursors : [];

    // Pre-validate cursors before opening transaction
    const validatedCursors: SqliteDeltaCursorInput[] = [];
    for (const entry of cursors) {
      if (typeof entry?.slice !== 'string' || !VALID_SYNC_SLICES.has(entry.slice)) {
        throw new Error(`Invalid sync cursor slice: ${String(entry?.slice)}`);
      }
      const cursor = toText(entry.cursor);
      if (!cursor || cursor.length > 256) {
        throw new Error(`Invalid sync cursor value for slice ${entry.slice}`);
      }
      const watermarkMs = Number(entry.watermarkMs);
      if (!Number.isSafeInteger(watermarkMs) || watermarkMs < 0) {
        throw new Error(`Invalid sync cursor watermarkMs for slice ${entry.slice}`);
      }
      validatedCursors.push({
        slice: entry.slice as SqliteSyncSlice,
        cursor,
        watermarkMs,
      });
    }

    let upsertedCount = 0;
    let deletedCount = 0;

    driver.exec('BEGIN IMMEDIATE');
    try {
      const applyTableSlice = <T>(
        sliceRaw: unknown,
        tableName: string,
        normalizeFn: (row: Record<string, unknown>, fallbackId: string) => T,
        upsertFn: (norm: T) => void,
        fallbackPrefix: string,
      ): void => {
        const change = asRecord(sliceRaw);
        if (!change) return;
        const upserts = asArray(change.upserts);
        for (let i = 0; i < upserts.length; i += 1) {
          upsertFn(normalizeFn(upserts[i], `${fallbackPrefix}-${appliedAtMs}-${i + 1}`));
          upsertedCount += 1;
        }
        if (Array.isArray(change.deletes)) {
          for (const rawId of change.deletes) {
            const id = toText(rawId);
            if (!id) continue;
            const res = driver.run(`DELETE FROM ${tableName} WHERE id = ?`, [id]);
            deletedCount += res.changes;
          }
        }
      };

      applyTableSlice(slices.products, 'm12_products', normalizeProductRow, upsertProduct, 'delta-prod');
      applyTableSlice(slices.parties, 'm12_parties', normalizePartyRow, upsertParty, 'delta-party');
      applyTableSlice(slices.sales, 'm12_sales', normalizeSaleRow, upsertSale, 'delta-sale');
      applyTableSlice(slices.purchases, 'm12_purchases', normalizePurchaseRow, upsertPurchase, 'delta-pur');
      applyTableSlice(slices.bankAccounts, 'm12_bank_accounts', normalizeBankAccountRow, upsertBankAccount, 'delta-bank');
      applyTableSlice(slices.expenses, 'm12_expenses', normalizeExpenseRow, upsertExpense, 'delta-exp');

      const settingsChange = asRecord(slices.settings);
      if (settingsChange) {
        const rawSettingsUpserts = asRecord(settingsChange.upserts);
        if (rawSettingsUpserts) {
          const clean = stripSensitiveFields(rawSettingsUpserts);
          for (const [key, val] of Object.entries(clean)) {
            driver.run(
              'INSERT OR REPLACE INTO m12_settings(key, value_json) VALUES (?, ?)',
              [key, JSON.stringify(val ?? null)],
            );
            upsertedCount += 1;
          }
        }
        if (Array.isArray(settingsChange.deletes)) {
          for (const rawKey of settingsChange.deletes) {
            const key = toText(rawKey);
            if (!key) continue;
            const res = driver.run('DELETE FROM m12_settings WHERE key = ?', [key]);
            deletedCount += res.changes;
          }
        }
      }

      for (const c of validatedCursors) {
        driver.run(
          `INSERT OR REPLACE INTO m12_sync_cursors(slice, cursor_value, watermark_ms, updated_at_ms)
           VALUES (?, ?, ?, ?)`,
          [c.slice, c.cursor, c.watermarkMs, appliedAtMs],
        );
      }

      driver.run(
        'INSERT OR REPLACE INTO m12_meta(key, value) VALUES (?, ?)',
        ['synced_at_ms', String(appliedAtMs)],
      );

      driver.exec('COMMIT');
      return {
        upsertedCount,
        deletedCount,
        cursorsUpdated: validatedCursors.length,
        appliedAtMs,
      };
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async function wipeShopData(): Promise<void> {
    driver.exec('BEGIN IMMEDIATE');
    try {
      driver.exec(`
        DELETE FROM m12_products;
        DELETE FROM m12_parties;
        DELETE FROM m12_sales;
        DELETE FROM m12_purchases;
        DELETE FROM m12_bank_accounts;
        DELETE FROM m12_expenses;
        DELETE FROM m12_settings;
        DELETE FROM m12_outbox;
        DELETE FROM m12_sync_cursors;
        DELETE FROM m12_local_id_map;
        DELETE FROM m12_meta;
      `);
      driver.exec('COMMIT');
    } catch (err) {
      try {
        driver.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  function close(): void {
    driver.close();
  }

  return {
    shopId,
    filename,
    init,
    mirrorRawBundle,
    queryDashboardSummary,
    queryProducts,
    queryParties,
    queryReportsSummary,
    compareShadowReadParity,
    enqueueOutboxWrite,
    listPendingOutbox,
    markOutboxResult,
    listLocalIdMappings,
    pruneLocalIdMappings,
    getSyncCursors,
    applyDeltaBatch,
    wipeShopData,
    close,
  };
}
