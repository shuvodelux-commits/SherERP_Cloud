/**
 * M12 Phase 2 (P2-T1): Local SQLite Shadow-Read Adapter.
 *
 * - Pure TypeScript core operating over an injectable `SqliteStatementDriver`
 *   (mounted on `@sqlite.org/sqlite-wasm` `opfs-sahpool` in the browser Worker
 *   and on `node:sqlite` in automated CI verification).
 * - Mirrors live ERP `RawBundle` slices atomically while stripping sensitive
 *   auth/credential keys and isolating data per shop.
 * - Executes fast indexed shadow-read projections for Dashboard, Products,
 *   Parties, and Reports and compares parity without ever throwing into UI flows.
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
  wipeShopData(): Promise<void>;
  close(): void;
}

const SENSITIVE_KEY_RE =
  /(?:^password$|^pin$|^otp$|^jwt$|^bearer$|^authorization$|password_?hash|pin_?hash|quick_?pin|passcode|session_?token|token_?hash|access_?token|refresh_?token|recovery_?code|master_?key|backup_?key|secret|api_?key|private_?key|cookie|credential|totp)/i;
const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SANITIZE_DEPTH = 32;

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

/**
 * Recursively strips authentication, session, PIN, password, prototype, or
 * secret keys with cycle and depth guards so no credential material ever
 * enters local SQLite storage.
 */
export function stripSensitiveFields<T>(value: T): T {
  return sanitizeValue(value, new WeakSet<object>(), 0) as T;
}

interface NormalizedBundle {
  readonly products: readonly {
    id: string;
    name: string;
    sku: string;
    category: string;
    unit: string;
    stock: number;
    reorderLevel: number;
    purchasePrice: number;
    sellingPrice: number;
    status: string;
    isActive: number;
  }[];
  readonly parties: readonly {
    id: string;
    name: string;
    phone: string;
    primaryRole: string;
    rolesText: string;
    receivable: number;
    payable: number;
    status: string;
  }[];
  readonly sales: readonly {
    id: string;
    saleDate: string;
    partyId: string;
    partyName: string;
    total: number;
    paid: number;
    due: number;
    status: string;
    isVoided: number;
  }[];
  readonly purchases: readonly {
    id: string;
    purchaseDate: string;
    supplierId: string;
    supplierName: string;
    total: number;
    paid: number;
    due: number;
    status: string;
    isVoided: number;
  }[];
  readonly bankAccounts: readonly {
    id: string;
    name: string;
    accountType: string;
    balance: number;
    status: string;
    isActive: number;
  }[];
  readonly expenses: readonly {
    id: string;
    expenseDate: string;
    category: string;
    amount: number;
    status: string;
    isVoided: number;
  }[];
  readonly settingsEntries: readonly [string, string][];
}

function normalizeRawBundle(bundle: Record<string, unknown>): NormalizedBundle {
  const rawCatalog = asArray(bundle.catalog ?? bundle.products);
  const products = deduplicateById(
    rawCatalog.map((row, idx) => {
      const status = toText(row.status, 'active');
      return {
        id: toText(row.id ?? row.productId ?? row.product_id, `prod-${idx + 1}`),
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
    }),
  );

  const rawParties = asArray(bundle.parties);
  const parties = deduplicateById(
    rawParties.map((row, idx) => {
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
        id: toText(row.id ?? row.partyId ?? row.party_id, `party-${idx + 1}`),
        name: toText(row.name ?? row.partyName),
        phone: toText(row.phone ?? row.mobile),
        primaryRole,
        rolesText,
        receivable: toNum(row.receivable ?? row.customerDue ?? row.dueReceivable),
        payable: toNum(row.payable ?? row.supplierDue ?? row.duePayable),
        status: toText(row.status, 'active'),
      };
    }),
  );

  const rawSales = asArray(bundle.sales);
  const sales = deduplicateById(
    rawSales.map((row, idx) => {
      const status = toText(row.status, 'posted');
      const total = toNum(row.total ?? row.grandTotal ?? row.netTotal);
      const paid = toNum(row.paid ?? row.paidAmount);
      const due = row.due !== undefined ? toNum(row.due) : Math.max(0, total - paid);
      return {
        id: toText(row.invoiceId ?? row.invoice_id ?? row.invoice ?? row.id, `sale-${idx + 1}`),
        saleDate: normalizeDatePrefix(row.date ?? row.saleDate ?? row.createdAt),
        partyId: toText(row.partyId ?? row.customerId),
        partyName: toText(row.partyName ?? row.customerName ?? row.customer),
        total,
        paid,
        due,
        status,
        isVoided: isVoidedStatus(status) ? 1 : 0,
      };
    }),
  );

  const rawPurchases = asArray(bundle.purchases);
  const purchases = deduplicateById(
    rawPurchases.map((row, idx) => {
      const status = toText(row.status, 'posted');
      const total = toNum(row.total ?? row.grandTotal);
      const paid = toNum(row.paid ?? row.paidAmount);
      const due = row.due !== undefined ? toNum(row.due) : Math.max(0, total - paid);
      return {
        id: toText(row.purchaseId ?? row.purchase_id ?? row.id, `purchase-${idx + 1}`),
        purchaseDate: normalizeDatePrefix(row.date ?? row.purchaseDate ?? row.createdAt),
        supplierId: toText(row.supplierId ?? row.partyId),
        supplierName: toText(row.supplierName ?? row.supplier),
        total,
        paid,
        due,
        status,
        isVoided: isVoidedStatus(status) ? 1 : 0,
      };
    }),
  );

  const rawBank = asArray(bundle.bankAccounts);
  const bankAccounts = deduplicateById(
    rawBank.map((row, idx) => {
      const status = toText(row.status, 'active');
      return {
        id: toText(row.id ?? row.accountId ?? row.account_id, `acc-${idx + 1}`),
        name: toText(row.name ?? row.accountName),
        accountType: toText(row.type ?? row.accountType, 'bank'),
        balance: toNum(row.balance ?? row.currentBalance),
        status,
        isActive: isInactiveStatus(status) ? 0 : 1,
      };
    }),
  );

  const expContainer = asRecord(bundle.expenses);
  const rawExpenses = Array.isArray(bundle.expenses)
    ? asArray(bundle.expenses)
    : asArray(expContainer?.expenses ?? expContainer?.rows ?? expContainer?.items);
  const expenses = deduplicateById(
    rawExpenses.map((row, idx) => {
      const status = toText(row.status, 'active');
      return {
        id: toText(row.expenseId ?? row.expense_id ?? row.id, `exp-${idx + 1}`),
        expenseDate: normalizeDatePrefix(row.date ?? row.expenseDate ?? row.createdAt),
        category: toText(row.category ?? row.categoryName),
        amount: toNum(row.amount ?? row.total),
        status,
        isVoided: isVoidedStatus(status) ? 1 : 0,
      };
    }),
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

export function createLocalSqliteAdapter(options: LocalSqliteAdapterOptions): LocalSqliteAdapter {
  const { shopId, driver } = options;
  if (!isValidLocalSqliteShopId(shopId)) {
    throw new Error('Invalid shopId for LocalSqliteAdapter');
  }
  const filename = buildShopSqliteFilename(shopId);

  async function init(): Promise<void> {
    driver.exec(SCHEMA_V1_SQL);
    driver.run(
      'INSERT OR REPLACE INTO m12_meta(key, value) VALUES (?, ?)',
      ['schema_version', String(LOCAL_SQLITE_SCHEMA_VERSION)],
    );
    driver.run(
      'INSERT OR REPLACE INTO m12_meta(key, value) VALUES (?, ?)',
      ['shop_id', shopId],
    );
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

      for (const p of norm.products) {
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

      for (const pt of norm.parties) {
        driver.run(
          `INSERT OR REPLACE INTO m12_parties
           (id, name, phone, primary_role, roles_text, receivable, payable, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [pt.id, pt.name, pt.phone, pt.primaryRole, pt.rolesText, pt.receivable, pt.payable, pt.status],
        );
      }

      for (const s of norm.sales) {
        driver.run(
          `INSERT OR REPLACE INTO m12_sales
           (id, sale_date, party_id, party_name, total, paid, due, status, is_voided)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [s.id, s.saleDate, s.partyId, s.partyName, s.total, s.paid, s.due, s.status, s.isVoided],
        );
      }

      for (const p of norm.purchases) {
        driver.run(
          `INSERT OR REPLACE INTO m12_purchases
           (id, purchase_date, supplier_id, supplier_name, total, paid, due, status, is_voided)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [p.id, p.purchaseDate, p.supplierId, p.supplierName, p.total, p.paid, p.due, p.status, p.isVoided],
        );
      }

      for (const b of norm.bankAccounts) {
        driver.run(
          `INSERT OR REPLACE INTO m12_bank_accounts
           (id, name, account_type, balance, status, is_active)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [b.id, b.name, b.accountType, b.balance, b.status, b.isActive],
        );
      }

      for (const e of norm.expenses) {
        driver.run(
          `INSERT OR REPLACE INTO m12_expenses
           (id, expense_date, category, amount, status, is_voided)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [e.id, e.expenseDate, e.category, e.amount, e.status, e.isVoided],
        );
      }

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
    wipeShopData,
    close,
  };
}
