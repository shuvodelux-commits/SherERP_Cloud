/**
 * M03 Owner operational Shop D1 snapshot loader for M09 Dashboard, DayBook, and Reports
 * (M13-DB4 TypeScript).
 * Reads strictly from the verified Owner Shop D1 without financial writes or side effects.
 * Wires live Phase 3 tables (Unified Cash Book, Bank Accounts/Book/Transfers, Expenses,
 * Finance, Customers, Purchase/Sales Returns, and Vendors) while staying backwards-compatible
 * with pre-Phase-3 Shops where optional tables may not exist yet.
 */
import type { D1DatabaseLike } from '../types/worker-env.js';
import { projectDashboardStats } from '../modules/dashboard-contract.ts';
import { projectReportsBootstrap } from '../modules/reports-bootstrap-read.ts';
import { FINANCE_TRANSACTION_SPECS } from './m03-owner-expense-finance.ts';
import { dhakaTodayIso, dhakaStampIso } from './m03-owner-dhaka-date.ts';

export interface LoadOwnerOperationalSnapshotOptions {
  readonly settingsOnly?: boolean;
  readonly today?: string | null;
}

export interface OwnerOperationalFinanceSummary {
  readonly ownerCapital: number;
  readonly ownerAdvance: number;
  readonly outstandingLoan: number;
  readonly lenderCredit: number;
  readonly borrowerReceivable: number;
  readonly borrowerCredit: number;
}

export interface OwnerOperationalSnapshotSettingsResult {
  readonly today: string;
  readonly settings: Record<string, unknown>;
  readonly reportsBootstrap: unknown;
}

export interface OwnerOperationalSnapshotResult extends OwnerOperationalSnapshotSettingsResult {
  readonly dashboardStats: unknown;
  readonly daybookSnapshot: {
    readonly sales: Record<string, unknown>[];
    readonly salesReturns: Record<string, unknown>[];
    readonly purchases: Record<string, unknown>[];
    readonly purchaseReturns: Record<string, unknown>[];
    readonly customerLedgerRows: Record<string, unknown>[];
    readonly supplierLedgerRows: Record<string, unknown>[];
    readonly expenses: Record<string, unknown>[];
    readonly financeTransactions: Record<string, unknown>[];
    readonly bankTransfers: Record<string, unknown>[];
    readonly bankEntries: Record<string, unknown>[];
    readonly stockMovements: readonly never[];
    readonly cashBookRows: Record<string, unknown>[];
  };
  readonly allSales: Record<string, unknown>[];
  readonly salesReturnItems: Record<string, unknown>[];
  readonly saleReturnItems: Record<string, unknown>[];
  readonly saleItems: Record<string, unknown>[];
  readonly saleBundleComponents: readonly never[];
  readonly lotConsumptions: Record<string, unknown>[];
  readonly warrantyReplacements: Record<string, unknown>[];
  readonly vendorSourcing: readonly never[];
  readonly expenses: Record<string, unknown>[];
  readonly settlementsByInvoice: Record<string, { readonly paidLater: number; readonly dueAmount: number }>;
  readonly activePurchases: Record<string, unknown>[];
  readonly purchaseReturnItems: Record<string, unknown>[];
  readonly settlementsByPurchase: Record<string, { readonly paidLater: number; readonly dueAmount: number }>;
  readonly activeProducts: Record<string, unknown>[];
  readonly stockLots: Record<string, unknown>[];
  readonly bankAccounts: Record<string, unknown>[];
  readonly bankRows: Record<string, unknown>[];
  readonly cashRows: Record<string, unknown>[];
  readonly activeCashRows: Record<string, unknown>[];
  readonly financeSummary: OwnerOperationalFinanceSummary;
  readonly expensePayable: number;
  readonly settlementDiscount: {
    readonly customerDiscountGiven: number;
    readonly supplierDiscountReceived: number;
    readonly netProfitImpact: number;
  };
  readonly vendors: Record<string, unknown>[];
  readonly vendorLedger: Record<string, unknown>[];
  readonly vendorSummary: {
    readonly totalPayable: number;
    readonly totalReceivable: number;
  };
}

interface TableExistsRow {
  readonly ok?: number;
}

const MICRO = 1_000_000;
const PAISA = 100;

function toMoney(paisa: unknown): number {
  return typeof paisa === 'number' && Number.isSafeInteger(paisa)
    ? Math.round(paisa) / PAISA
    : 0;
}

function toQty(micro: unknown): number {
  return typeof micro === 'number' && Number.isSafeInteger(micro) ? micro / MICRO : 0;
}

function isoDateFromMs(ms: unknown): string {
  return dhakaTodayIso(typeof ms === 'number' ? ms : Date.now());
}

/** Canonical 19-char YYYY-MM-DDTHH:MM:SS timestamp expected by M09 DayBook projectors. */
function isoStampFromMs(ms: unknown): string {
  return dhakaStampIso(typeof ms === 'number' ? ms : Date.now());
}

function padId(prefix: string, seq: unknown): string {
  return prefix + '-' + String(seq).padStart(6, '0');
}

function roundMoney(v: unknown): number {
  return Math.round(((Number(v) || 0) + Number.EPSILON) * 100) / 100;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

async function hasCashSessionColumn(db: D1DatabaseLike, column: string): Promise<boolean> {
  try {
    const row = await db
      .prepare(`SELECT 1 AS ok FROM pragma_table_info('owner_mvp_cash_sessions') WHERE name=? LIMIT 1`)
      .bind(column)
      .first<TableExistsRow>();
    return row?.ok === 1;
  } catch {
    return false;
  }
}

async function safeAll(db: D1DatabaseLike, sql: string): Promise<Record<string, unknown>[]> {
  const res = await db.prepare(sql).all<Record<string, unknown>>();
  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('Analytics snapshot query unavailable');
  }
  return res.results;
}

function parseJsonArray(raw: unknown): Record<string, unknown>[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  } catch {
    return [];
  }
}

export async function loadOwnerOperationalSnapshot(
  db: D1DatabaseLike | null | undefined,
  { settingsOnly = false, today = null }: LoadOwnerOperationalSnapshotOptions = {},
): Promise<OwnerOperationalSnapshotSettingsResult | OwnerOperationalSnapshotResult> {
  if (!db || typeof db.prepare !== 'function') {
    throw new TypeError('D1 database is required');
  }
  const todayStr =
    typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : dhakaTodayIso();

  const settingsMap = Object.create(null) as Record<string, unknown>;
  if (await hasTable(db, 'settings')) {
    const settingRows = await safeAll(db, `SELECT key, value FROM settings LIMIT 200`);
    for (const r of settingRows) {
      if (typeof r.key === 'string') settingsMap[r.key] = r.value ?? '';
    }
  }
  const currencySymbol =
    typeof settingsMap['Currency Symbol'] === 'string' ? settingsMap['Currency Symbol'] : '৳';
  settingsMap['Currency Symbol'] = currencySymbol;

  if (settingsOnly) {
    return {
      today: todayStr,
      settings: settingsMap,
      reportsBootstrap: projectReportsBootstrap(settingsMap, todayStr),
    };
  }

  const [
    hasProducts,
    hasStock,
    hasLots,
    hasSuppliers,
    hasPurchases,
    hasSales,
    hasFifo,
    hasReturns,
    hasCashSessions,
    hasSupPay,
    hasUnifiedCash,
    hasBankAccounts,
    hasBankBook,
    hasBankTransfers,
    hasCashBankTransfers,
    hasExpenses,
    hasFinancePersons,
    hasFinanceTx,
    hasFinancePayments,
    hasCustomers,
    hasCustomerLedger,
    hasCustomerOpenings,
    hasPurchaseReturns,
    hasReturnBatches,
    hasVendors,
    hasVendorLedger,
    hasV2Purchases,
    hasV2Sales,
    hasV2SaleLines,
    hasV2SupplierPayments,
    hasV2StockLots,
    hasV2DeliveryInfo,
    hasReturnBatchExt,
    hasReturnLineExt,
    hasWarrantyReplacements,
    hasV2PurchaseExtraCosts,
    hasPurchaseReturnExt,
  ] = await Promise.all([
    hasTable(db, 'products'),
    hasTable(db, 'owner_mvp_product_stock'),
    hasTable(db, 'owner_mvp_stock_lots'),
    hasTable(db, 'owner_supplier_master'),
    hasTable(db, 'owner_mvp_purchase_receipts'),
    hasTable(db, 'owner_mvp_sale_receipts'),
    hasTable(db, 'owner_mvp_sale_fifo_draws'),
    hasTable(db, 'owner_mvp_sale_return_receipts'),
    hasTable(db, 'owner_mvp_cash_sessions'),
    hasTable(db, 'owner_mvp_supplier_cash_payment_receipts'),
    hasTable(db, 'owner_cash_book'),
    hasTable(db, 'owner_bank_accounts'),
    hasTable(db, 'owner_bank_book'),
    hasTable(db, 'owner_bank_transfers'),
    hasTable(db, 'owner_cash_bank_transfers'),
    hasTable(db, 'owner_expenses'),
    hasTable(db, 'owner_finance_persons'),
    hasTable(db, 'owner_finance_transactions'),
    hasTable(db, 'owner_finance_payments'),
    hasTable(db, 'owner_customer_master'),
    hasTable(db, 'owner_customer_ledger'),
    hasTable(db, 'owner_customer_openings'),
    hasTable(db, 'owner_purchase_returns'),
    hasTable(db, 'owner_return_batches'),
    hasTable(db, 'owner_vendors'),
    hasTable(db, 'owner_vendor_ledger'),
    hasTable(db, 'owner_v2_purchases'),
    hasTable(db, 'owner_v2_sales'),
    hasTable(db, 'owner_v2_sale_lines'),
    hasTable(db, 'owner_v2_supplier_payments'),
    hasTable(db, 'owner_v2_stock_lots'),
    hasTable(db, 'owner_v2_sale_delivery_info'),
    hasTable(db, 'owner_return_batch_extensions'),
    hasTable(db, 'owner_return_line_extensions'),
    hasTable(db, 'owner_warranty_replacements'),
    hasTable(db, 'owner_v2_purchase_extra_costs'),
    hasTable(db, 'owner_purchase_return_extensions'),
  ]);

  const [hasCashVarianceCol, hasCashCarryCol] = hasCashSessions
    ? await Promise.all([
        hasCashSessionColumn(db, 'variance_paisa'),
        hasCashSessionColumn(db, 'carried_opening_paisa'),
      ])
    : [false, false];

  const [
    productRows,
    lotRows,
    supplierRows,
    purchaseRows,
    saleRows,
    fifoRows,
    returnRows,
    cashSessionRows,
    supplierPayRows,
    unifiedCashRows,
    bankAccountRows,
    bankBookRows,
    bankTransferRows,
    cashBankTransferRows,
    expenseRows,
    financePersonRows,
    financeTxRows,
    financePaymentRows,
    customerRows,
    customerLedgerDbRows,
    purchaseReturnDbRows,
    returnBatchDbRows,
    vendorDbRows,
    vendorLedgerDbRows,
    financeAggRows,
    cashSumRows,
    v2PurchaseRows,
    v2SaleRows,
    v2SaleLineRows,
    v2SupplierPayRows,
    v2StockLotRows,
    v2DeliveryInfoRows,
    returnBatchExtRows,
    returnLineExtRows,
    warrantyReplacementRows,
    v2PurchaseExtraCostRows,
    purchaseReturnExtRows,
  ] = await Promise.all([
    hasProducts
      ? safeAll(
          db,
          hasStock
            ? `SELECT p.product_id, p.product_name, p.category_name, p.base_unit_name,
                  p.purchase_price_text, p.selling_price_text, p.minimum_stock_text, p.status,
                  COALESCE(s.quantity_micro, 0) AS qty_micro
           FROM products p
           LEFT JOIN owner_mvp_product_stock s ON s.product_id = p.product_id
           WHERE p.is_deleted = 0
           ORDER BY p.product_id LIMIT 2000`
            : `SELECT p.product_id, p.product_name, p.category_name, p.base_unit_name,
                  p.purchase_price_text, p.selling_price_text, p.minimum_stock_text, p.status,
                  0 AS qty_micro
           FROM products p WHERE p.is_deleted = 0 ORDER BY p.product_id LIMIT 2000`,
        )
      : [],
    hasLots
      ? safeAll(
          db,
          `SELECT sequence, purchase_sequence, product_id, received_micro, qty_micro, unit_cost_paisa, purchased_on
                     FROM owner_mvp_stock_lots ORDER BY sequence LIMIT 5000`,
        )
      : [],
    hasSuppliers
      ? safeAll(
          db,
          `SELECT s.supplier_id, p.display_name, s.status, s.current_due_paisa
                     FROM owner_supplier_master s
                     JOIN parties p ON p.party_id = s.party_id
                     ORDER BY s.supplier_id LIMIT 1000`,
        )
      : [],
    hasPurchases
      ? safeAll(
          db,
          `SELECT sequence, supplier_id, purchase_date, subtotal_paisa, created_at_ms
                     FROM owner_mvp_purchase_receipts ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasSales
      ? safeAll(
          db,
          `SELECT sequence, cash_sequence, lot_sequence, product_id, product_name,
                            unit_name, quantity_micro, unit_price_paisa, subtotal_paisa,
                            customer_name, customer_phone, created_at_ms
                     FROM owner_mvp_sale_receipts ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasFifo
      ? safeAll(
          db,
          `SELECT sale_sequence, lot_sequence, quantity_micro, unit_cost_paisa, unit_sell_paisa
                     FROM owner_mvp_sale_fifo_draws ORDER BY sale_sequence DESC LIMIT 5000`,
        ).then((r) => r.reverse())
      : [],
    hasReturns
      ? safeAll(
          db,
          `SELECT sequence, sale_sequence, cash_sequence, lot_sequence, product_id,
                            quantity_micro, unit_refund_paisa, total_paisa, return_date, created_at_ms
                     FROM owner_mvp_sale_return_receipts ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasCashSessions
      ? safeAll(
          db,
          `SELECT sequence, status, opening_paisa,
           ${hasCashCarryCol ? 'carried_opening_paisa' : '0 AS carried_opening_paisa'},
           ${hasCashVarianceCol ? 'variance_paisa' : '0 AS variance_paisa'},
           started_at_ms, closed_at_ms
           FROM owner_mvp_cash_sessions ORDER BY sequence DESC LIMIT 500`,
        ).then((r) => r.reverse())
      : [],
    hasSupPay
      ? safeAll(
          db,
          `SELECT sequence, supplier_id, cash_sequence, paid_paisa, note_text, paid_date, created_at_ms
                     FROM owner_mvp_supplier_cash_payment_receipts ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasUnifiedCash
      ? safeAll(
          db,
          `SELECT sequence, entry_id, cash_sequence, entry_date, source_module, source_id,
                            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
                     FROM owner_cash_book ORDER BY sequence DESC LIMIT 5000`,
        ).then((r) => r.reverse())
      : [],
    hasBankAccounts
      ? safeAll(
          db,
          `SELECT account_id, account_name, bank_name, account_type, opening_paisa,
                            current_balance_paisa, status
                     FROM owner_bank_accounts ORDER BY sequence ASC LIMIT 500`,
        )
      : [],
    hasBankBook
      ? safeAll(
          db,
          `SELECT sequence, entry_id, bank_account_id, entry_date, entry_type,
                            debit_paisa, credit_paisa, reference_text, description_text, notes_text,
                            reversal_of, is_reversed, actor_id, created_at_ms
                     FROM owner_bank_book ORDER BY sequence DESC LIMIT 5000`,
        ).then((r) => r.reverse())
      : [],
    hasBankTransfers
      ? safeAll(
          db,
          `SELECT sequence, transfer_id, from_account_id, to_account_id, amount_paisa,
                            transfer_date, reference_text, notes_text, actor_id, created_at_ms
                     FROM owner_bank_transfers ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasCashBankTransfers
      ? safeAll(
          db,
          `SELECT sequence, transfer_id, direction, from_account_id, to_account_id,
                            bank_account_id, bank_entry_id, charge_entry_id, amount_paisa, charge_paisa,
                            transfer_date, reference_text, notes_text, actor_id, created_at_ms
                     FROM owner_cash_bank_transfers
                     WHERE direction IN ('CashToBank', 'BankToCash') AND is_reversed = 0
                     ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasExpenses
      ? safeAll(
          db,
          `SELECT sequence, expense_id, expense_date, category_id, category_name,
                            payee_id, payee_name, amount_paisa, payment_method, bank_account_id,
                            reference_text, notes_text, status, actor_id, created_at_ms
                     FROM owner_expenses ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasFinancePersons
      ? safeAll(
          db,
          `SELECT person_id, person_name, roles_json, status
                     FROM owner_finance_persons ORDER BY sequence ASC LIMIT 500`,
        )
      : [],
    hasFinanceTx
      ? safeAll(
          db,
          `SELECT sequence, finance_id, tx_date, person_id, role_type, tx_type,
                            amount_paisa, payment_method, bank_account_id, reference_text,
                            notes_text, status, actor_id, created_at_ms
                     FROM owner_finance_transactions ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasFinancePayments
      ? safeAll(
          db,
          `SELECT finance_id, method, amount_paisa
                     FROM owner_finance_payments WHERE status = 'Active' ORDER BY sequence ASC LIMIT 5000`,
        )
      : [],
    hasCustomers
      ? safeAll(
          db,
          (() => {
            const openExpr = hasCustomerOpenings
              ? `COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id = c.customer_id), c.opening_paisa)`
              : `c.opening_paisa`;
            return hasCustomerLedger
              ? `SELECT c.customer_id, p.display_name, c.status, (${openExpr}) AS opening_paisa,
                    (${openExpr}) + COALESCE((
                      SELECT SUM(l.debit_paisa - l.credit_paisa)
                      FROM owner_customer_ledger l
                      WHERE l.customer_id = c.customer_id AND l.status = 'Active'
                    ), 0) AS derived_due_paisa
             FROM owner_customer_master c
             JOIN parties p ON p.party_id = c.party_id
             ORDER BY c.customer_id LIMIT 1000`
              : `SELECT c.customer_id, p.display_name, c.status, (${openExpr}) AS opening_paisa,
                    (${openExpr}) + c.current_due_paisa AS derived_due_paisa
             FROM owner_customer_master c
             JOIN parties p ON p.party_id = c.party_id
             ORDER BY c.customer_id LIMIT 1000`;
          })(),
        )
      : [],
    hasCustomerLedger
      ? safeAll(
          db,
          `SELECT sequence, entry_id, customer_id, entry_date, entry_type,
                            debit_paisa, credit_paisa, discount_paisa, payment_method,
                            bank_account_id, invoice_id, notes_text, status, actor_id, created_at_ms
                     FROM owner_customer_ledger ORDER BY sequence DESC LIMIT 5000`,
        ).then((r) => r.reverse())
      : [],
    hasPurchaseReturns
      ? safeAll(
          db,
          `SELECT sequence, return_id, purchase_sequence, supplier_id, return_date,
                            refund_method, total_paisa, items_json, reason_text, notes_text,
                            status, actor_id, created_at_ms
                     FROM owner_purchase_returns ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasReturnBatches
      ? safeAll(
          db,
          `SELECT sequence, batch_id, invoice_id, return_date, refund_method,
                            total_paisa, items_json, reason_text, status, actor_id, created_at_ms
                     FROM owner_return_batches ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasVendors
      ? safeAll(
          db,
          `SELECT vendor_id, vendor_name, payable_paisa, receivable_paisa, status
                     FROM owner_vendors ORDER BY sequence ASC LIMIT 1000`,
        )
      : [],
    hasVendorLedger
      ? safeAll(
          db,
          `SELECT sequence, entry_id, vendor_id, entry_date, entry_type, amount_paisa,
                            payment_method, bank_account_id, items_json, notes_text, status,
                            actor_id, created_at_ms
                     FROM owner_vendor_ledger ORDER BY sequence DESC LIMIT 5000`,
        ).then((r) => r.reverse())
      : [],
    hasFinanceTx
      ? safeAll(
          db,
          `SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS total_paisa
                     FROM owner_finance_transactions WHERE status='Active'
                     GROUP BY person_id, role_type, tx_type`,
        )
      : [],
    hasCashSessions || hasSales || hasReturns || hasSupPay || hasUnifiedCash
      ? safeAll(
          db,
          `SELECT
          ${hasCashSessions ? `COALESCE((SELECT SUM(opening_paisa) FROM owner_mvp_cash_sessions WHERE opening_paisa > 0), 0)` : `0`}
          + ${hasCashCarryCol ? `COALESCE((SELECT carried_opening_paisa FROM owner_mvp_cash_sessions ORDER BY sequence ASC LIMIT 1), 0)` : `0`}
          + ${hasCashVarianceCol ? `COALESCE((SELECT SUM(variance_paisa) FROM owner_mvp_cash_sessions WHERE status='Closed' AND variance_paisa IS NOT NULL), 0)` : `0`}
          + ${hasSales ? `COALESCE((SELECT SUM(subtotal_paisa) FROM owner_mvp_sale_receipts), 0)` : `0`}
          - ${hasReturns ? `COALESCE((SELECT SUM(total_paisa) FROM owner_mvp_sale_return_receipts), 0)` : `0`}
          - ${hasSupPay ? `COALESCE((SELECT SUM(paid_paisa) FROM owner_mvp_supplier_cash_payment_receipts), 0)` : `0`}
          + ${hasUnifiedCash ? `COALESCE((SELECT SUM(credit_paisa - debit_paisa) FROM owner_cash_book), 0)` : `0`}
          AS cash_net_paisa,
          ${hasCashSessions ? `COALESCE((SELECT MIN(sequence) FROM owner_mvp_cash_sessions), 0)` : `0`} AS first_cash_seq`,
        )
      : [],
    hasV2Purchases
      ? safeAll(
          db,
          `SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name,
                            subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
                            payment_method, notes_text, status, actor_id, created_at_ms
                     FROM owner_v2_purchases ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasV2Sales
      ? safeAll(
          db,
          `SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
                            subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
                            payment_method, status, actor_id, created_at_ms
                     FROM owner_v2_sales ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasV2SaleLines
      ? safeAll(
          db,
          `SELECT l.sale_sequence, l.line_number, s.invoice_id, l.product_id, l.product_name,
                            l.quantity_micro, l.unit_price_paisa, l.unit_cost_paisa, l.line_total_paisa, s.status
                     FROM owner_v2_sale_lines l
                     JOIN owner_v2_sales s ON s.sequence = l.sale_sequence
                     ORDER BY l.sale_sequence DESC, l.line_number ASC LIMIT 5000`,
        ).then((r) => r.reverse())
      : [],
    hasV2SupplierPayments
      ? safeAll(
          db,
          `SELECT sequence, payment_id, supplier_id, supplier_name, paid_date,
                            amount_paisa, discount_paisa, payment_method, bank_account_id,
                            reference_text, notes_text, status, actor_id, created_at_ms
                     FROM owner_v2_supplier_payments WHERE status = 'Posted'
                     ORDER BY sequence DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasV2StockLots
      ? safeAll(
          db,
          `SELECT sequence, purchase_sequence, purchase_id, product_id,
                            received_micro, qty_micro, unit_cost_paisa, purchased_on
                     FROM owner_v2_stock_lots WHERE status = 'Active'
                     ORDER BY sequence ASC LIMIT 5000`,
        )
      : [],
    hasV2DeliveryInfo
      ? safeAll(
          db,
          `SELECT invoice_id, delivery_cost_paisa, delivery_cost_mode
                     FROM owner_v2_sale_delivery_info LIMIT 2000`,
        )
      : [],
    hasReturnBatchExt
      ? safeAll(
          db,
          `SELECT batch_id, settlement_mode, due_reduced_paisa, excess_refund_paisa,
                            delivery_deduction_paisa, skip_delivery_deduction
                     FROM owner_return_batch_extensions LIMIT 2000`,
        )
      : [],
    hasReturnLineExt
      ? safeAll(
          db,
          `SELECT rl.batch_id, rl.line_index, rl.invoice_id, rl.product_id, rl.restock_flag,
                            rl.unit_cost_paisa, rl.qty_micro, rl.status
                     FROM owner_return_line_extensions rl
                     JOIN owner_return_batches rb ON rb.batch_id = rl.batch_id
                     WHERE rl.status = 'Active' AND rb.status = 'Active' LIMIT 5000`,
        )
      : [],
    hasWarrantyReplacements
      ? safeAll(
          db,
          `SELECT replacement_id, case_id, product_id, qty_micro, cogs_paisa, created_at_ms
                     FROM owner_warranty_replacements ORDER BY created_at_ms DESC LIMIT 2000`,
        ).then((r) => r.reverse())
      : [],
    hasV2PurchaseExtraCosts
      ? safeAll(
          db,
          `SELECT purchase_sequence, purchase_id, amount_paisa
                     FROM owner_v2_purchase_extra_costs WHERE status = 'Active' LIMIT 5000`,
        )
      : [],
    hasPurchaseReturnExt
      ? safeAll(
          db,
          `SELECT return_id, purchase_id, due_reduced_paisa, excess_refund_paisa,
                            supplier_invoice_credit_paisa, landed_cost_reversed_paisa, status
                     FROM owner_purchase_return_extensions WHERE status = 'Active' LIMIT 2000`,
        )
      : [],
  ]);

  const supplierNameById = new Map<string, string>(
    supplierRows.map((s) => [String(s.supplier_id), String(s.display_name || s.supplier_id)]),
  );
  const customerNameById = new Map<string, string>(
    customerRows.map((c) => [String(c.customer_id), String(c.display_name || c.customer_id)]),
  );
  const bankNameById = new Map<string, string>(
    bankAccountRows.map((b) => [String(b.account_id), String(b.account_name || b.account_id)]),
  );
  const personNameById = new Map<string, string>(
    financePersonRows.map((p) => [String(p.person_id), String(p.person_name || p.person_id)]),
  );
  const lotProductBySeq = new Map<unknown, string>(
    lotRows.map((l) => [l.sequence, String(l.product_id || '')]),
  );
  const saleCustomerById = new Map<string, string>(
    saleRows.map((s) => [padId('INV', s.sequence), String(s.customer_name || 'Walk-in')]),
  );

  // --- Products & Stock Lots ---
  const activeProducts: Record<string, unknown>[] = productRows.map((r) => ({
    'Product ID': r.product_id,
    'Product Name': r.product_name || '',
    Category: r.category_name || '',
    Unit: r.base_unit_name || '',
    'Purchase Price': Number(r.purchase_price_text) || 0,
    'Selling Price': Number(r.selling_price_text) || 0,
    'Current Stock': toQty(r.qty_micro),
    'Minimum Stock': Number(r.minimum_stock_text) || 0,
    Status: r.status || 'Active',
  }));

  const stockLots: Record<string, unknown>[] = [
    ...lotRows.map((r) => ({
      'Lot ID': padId('LOT', r.sequence),
      'Product ID': r.product_id,
      'Purchase ID': padId('PUR', r.purchase_sequence),
      'Remaining Quantity': toQty(r.qty_micro),
      'Purchase Price': toMoney(r.unit_cost_paisa),
      Date: r.purchased_on || todayStr,
      'Is Deleted': false,
    })),
    ...v2StockLotRows.map((r) => ({
      'Lot ID': padId('LOTV2', r.sequence),
      'Product ID': r.product_id,
      'Purchase ID': r.purchase_id,
      'Remaining Quantity': toQty(r.qty_micro),
      'Purchase Price': toMoney(r.unit_cost_paisa),
      Date: r.purchased_on || todayStr,
      'Is Deleted': false,
    })),
  ];

  // --- Purchases & Settlements ---
  const activePurchases: Record<string, unknown>[] = purchaseRows.map((r) => {
    const total = toMoney(r.subtotal_paisa);
    const supId = String(r.supplier_id || '');
    return {
      'Purchase ID': padId('PUR', r.sequence),
      Date: r.purchase_date || isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      'Supplier ID': supId,
      'Supplier Name': supplierNameById.get(supId) || supId,
      Subtotal: total,
      Discount: 0,
      'Grand Total': total,
      'Paid Amount': 0,
      'Due Amount': total,
      'Payment Method': 'Cash',
      'Payment Status': 'Unpaid',
      Notes: '',
      'Created By': '',
      'Pricing Basis': 'Standard',
      'Is Deleted': false,
    };
  });

  // Allocate Supplier Credit returns + Supplier Cash/V2 Payments FIFO across purchases for projectPurchaseReport.
  const v2ExtraCostByPurId = new Map<string, number>();
  for (const ec of v2PurchaseExtraCostRows) {
    const pid = String(ec.purchase_id || '');
    const amt = Number(ec.amount_paisa || 0);
    if (pid && amt > 0) {
      v2ExtraCostByPurId.set(pid, (v2ExtraCostByPurId.get(pid) || 0) + amt);
    }
  }
  const purchaseReturnExtById = new Map<string, Record<string, unknown>>();
  const v2ReversedExtraCostByPurId = new Map<string, number>();
  for (const e of purchaseReturnExtRows) {
    if (typeof e.return_id === 'string') purchaseReturnExtById.set(e.return_id, e);
    const pid = typeof e.purchase_id === 'string' ? e.purchase_id : '';
    const rev = Number(e.landed_cost_reversed_paisa || 0);
    if (pid && rev > 0) {
      v2ReversedExtraCostByPurId.set(pid, (v2ReversedExtraCostByPurId.get(pid) || 0) + rev);
    }
  }

  const supReturnCreditByPurSeq = new Map<unknown, number>();
  const supReturnCreditByPurId = new Map<string, number>();
  for (const pr of purchaseReturnDbRows) {
    if (pr.status !== 'Active' || pr.refund_method !== 'Supplier Credit') continue;
    const prExt = purchaseReturnExtById.get(String(pr.return_id || ''));
    const alreadyReducedDuePaisa = Number(prExt?.due_reduced_paisa || 0);
    const prItems = parseJsonArray(pr.items_json);
    const v2PurId =
      (typeof prExt?.purchase_id === 'string' && prExt.purchase_id.startsWith('PUR-V2-')
        ? prExt.purchase_id
        : '') ||
      (typeof prItems[0]?.purchaseId === 'string' && prItems[0].purchaseId.startsWith('PUR-V2-')
        ? prItems[0].purchaseId
        : '');
    if (v2PurId) {
      // When 0042 extension exists, owner_v2_purchases.due_paisa ALREADY had due_reduced_paisa deducted;
      // only subtract un-applied pre-0042 Supplier Credit returns to avoid double-deduction.
      const unappliedCredit = Math.max(0, Number(pr.total_paisa || 0) - alreadyReducedDuePaisa);
      if (unappliedCredit > 0) {
        supReturnCreditByPurId.set(
          v2PurId,
          (supReturnCreditByPurId.get(v2PurId) || 0) + unappliedCredit,
        );
      }
    } else {
      supReturnCreditByPurSeq.set(
        pr.purchase_sequence,
        (supReturnCreditByPurSeq.get(pr.purchase_sequence) || 0) + Number(pr.total_paisa || 0),
      );
    }
  }
  const supCashPaidRemainingBySup = new Map<string, number>();
  for (const sp of supplierPayRows) {
    const supId = String(sp.supplier_id || '');
    supCashPaidRemainingBySup.set(
      supId,
      (supCashPaidRemainingBySup.get(supId) || 0) + Number(sp.paid_paisa || 0),
    );
  }
  for (const sp of v2SupplierPayRows) {
    if (!sp.supplier_id) continue;
    const supId = String(sp.supplier_id);
    supCashPaidRemainingBySup.set(
      supId,
      (supCashPaidRemainingBySup.get(supId) || 0) +
        Number(sp.amount_paisa || 0) +
        Number(sp.discount_paisa || 0),
    );
  }
  const settlementsByPurchase: Record<string, { readonly paidLater: number; readonly dueAmount: number }> = {};
  for (const r of purchaseRows) {
    const purId = padId('PUR', r.sequence);
    const supId = String(r.supplier_id || '');
    const grossPaisa = Number(r.subtotal_paisa || 0);
    const creditRetPaisa = Math.min(grossPaisa, supReturnCreditByPurSeq.get(r.sequence) || 0);
    const netAfterReturn = grossPaisa - creditRetPaisa;
    const availCash = supCashPaidRemainingBySup.get(supId) || 0;
    const paidLaterPaisa = Math.min(netAfterReturn, availCash);
    supCashPaidRemainingBySup.set(supId, availCash - paidLaterPaisa);
    settlementsByPurchase[purId] = {
      paidLater: toMoney(paidLaterPaisa),
      dueAmount: toMoney(netAfterReturn - paidLaterPaisa),
    };
  }

  for (const r of v2PurchaseRows) {
    const isDel = r.status === 'Voided' || r.status === 'Deleted';
    const subtotal = toMoney(r.subtotal_paisa);
    const discount = toMoney(r.discount_paisa);
    const total = toMoney(r.total_paisa);
    const paid = toMoney(r.paid_paisa);
    const duePaisa = Number(r.due_paisa || 0);
    const due = toMoney(duePaisa);
    const method = r.payment_method || (paid > 0 ? 'Cash' : 'Credit');
    const purId = String(r.purchase_id);
    const supId = String(r.supplier_id || '');
    const extraCostPaisa = isDel
      ? 0
      : Math.max(0, (v2ExtraCostByPurId.get(purId) || 0) - (v2ReversedExtraCostByPurId.get(purId) || 0));
    activePurchases.push({
      'Purchase ID': purId,
      Date: r.purchase_date || isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      'Supplier ID': supId,
      'Supplier Name': r.supplier_name || supplierNameById.get(supId) || 'Supplier',
      Subtotal: subtotal,
      Discount: discount,
      'Grand Total': total,
      ...(extraCostPaisa > 0 ? { 'Extra Cost': toMoney(extraCostPaisa) } : {}),
      'Paid Amount': paid,
      'Due Amount': due,
      'Payment Method': method,
      'Payment Status': due <= 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid',
      Notes: r.notes_text || '',
      'Created By': r.actor_id || '',
      'Pricing Basis': 'Standard',
      'Is Deleted': isDel,
    });
    if (isDel) {
      settlementsByPurchase[purId] = { paidLater: 0, dueAmount: 0 };
    } else {
      const creditRetPaisa = Math.min(duePaisa, supReturnCreditByPurId.get(purId) || 0);
      const netAfterReturn = duePaisa - creditRetPaisa;
      const availPay = supId ? supCashPaidRemainingBySup.get(supId) || 0 : 0;
      const paidLaterPaisa = Math.min(netAfterReturn, availPay);
      if (supId) supCashPaidRemainingBySup.set(supId, availPay - paidLaterPaisa);
      settlementsByPurchase[purId] = {
        paidLater: toMoney(paidLaterPaisa),
        dueAmount: toMoney(netAfterReturn - paidLaterPaisa),
      };
    }
  }

  // --- Sales, Items & FIFO COGS ---
  const allSales: Record<string, unknown>[] = saleRows.map((r) => {
    const total = toMoney(r.subtotal_paisa);
    return {
      'Invoice ID': padId('INV', r.sequence),
      Date: isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      Time: '',
      'Customer ID': '',
      'Customer Name': r.customer_name || 'Walk-in',
      'Customer Phone': r.customer_phone || '',
      Subtotal: total,
      Discount: 0,
      'Grand Total': total,
      'Paid Amount': total,
      'Due Amount': 0,
      'Payment Type': 'Cash',
      'Payment Method': 'Cash',
      'Payment Status': 'Paid',
      'Created By': '',
      'Pricing Basis': 'Standard',
      'Is Deleted': false,
    };
  });

  const saleItems: Record<string, unknown>[] = saleRows.map((r) => ({
    'Invoice ID': padId('INV', r.sequence),
    'Product ID': r.product_id,
    'Product Name': r.product_name || '',
    Quantity: toQty(r.quantity_micro),
    'Unit Price': toMoney(r.unit_price_paisa),
    'Line Total': toMoney(r.subtotal_paisa),
    'Is Deleted': false,
  }));

  const deliveryAddByInvoice = new Map<string, number>();
  for (const d of v2DeliveryInfoRows) {
    if (d.delivery_cost_mode === 'customer_add' && Number(d.delivery_cost_paisa || 0) > 0) {
      deliveryAddByInvoice.set(String(d.invoice_id || ''), Number(d.delivery_cost_paisa || 0));
    }
  }
  const returnBatchExtById = new Map<string, Record<string, unknown>>();
  for (const e of returnBatchExtRows) {
    if (typeof e.batch_id === 'string') returnBatchExtById.set(e.batch_id, e);
  }
  const restockedQtyMicroByInvProd = new Map<string, number>();
  for (const rl of returnLineExtRows) {
    if (Number(rl.restock_flag ?? 1) !== 1) continue;
    const key = `${String(rl.invoice_id || '')}::${String(rl.product_id || '')}`;
    restockedQtyMicroByInvProd.set(
      key,
      (restockedQtyMicroByInvProd.get(key) || 0) + Math.max(0, Number(rl.qty_micro || 0)),
    );
  }
  const warrantyReplacements: Record<string, unknown>[] = warrantyReplacementRows.map((w) => ({
    'Replacement ID': String(w.replacement_id || ''),
    'Case ID': String(w.case_id || ''),
    'Product ID': String(w.product_id || ''),
    Date: isoDateFromMs(w.created_at_ms),
    Quantity: toQty(w.qty_micro),
    COGS: toMoney(w.cogs_paisa),
    'Is Deleted': false,
  }));

  const settlementsByInvoice: Record<string, { readonly paidLater: number; readonly dueAmount: number }> = {};
  for (const r of v2SaleRows) {
    const isDel = r.status === 'Voided' || r.status === 'Deleted';
    const subtotal = toMoney(r.subtotal_paisa);
    const discount = toMoney(r.discount_paisa);
    const total = toMoney(r.total_paisa);
    const paid = toMoney(r.paid_paisa);
    const due = toMoney(r.due_paisa);
    const method = r.payment_method || (paid > 0 ? 'Cash' : 'Credit');
    const invId = String(r.invoice_id);
    const deliveryChargePaisa = deliveryAddByInvoice.get(invId) || 0;
    saleCustomerById.set(invId, String(r.customer_name || 'Walk-in'));
    allSales.push({
      'Invoice ID': invId,
      Date: r.sale_date || isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      Time: '',
      'Customer ID': r.customer_id || '',
      'Customer Name': r.customer_name || 'Walk-in',
      'Customer Phone': r.customer_phone || '',
      Subtotal: subtotal,
      Discount: discount,
      'Grand Total': total,
      ...(deliveryChargePaisa > 0 ? { 'Delivery Charge': toMoney(deliveryChargePaisa) } : {}),
      'Paid Amount': paid,
      'Due Amount': due,
      'Payment Type': due > 0 ? (paid > 0 ? 'Partial' : 'Credit') : method,
      'Payment Method': method,
      'Payment Status': due <= 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Due',
      'Created By': r.actor_id || '',
      'Pricing Basis': 'Standard',
      'Is Deleted': isDel,
    });
    settlementsByInvoice[invId] = {
      paidLater: 0,
      dueAmount: isDel ? 0 : due,
    };
  }

  for (const l of v2SaleLineRows) {
    const isDel = l.status === 'Voided' || l.status === 'Deleted';
    saleItems.push({
      'Invoice ID': l.invoice_id,
      'Product ID': l.product_id || '',
      'Product Name': l.product_name || '',
      Quantity: toQty(l.quantity_micro),
      'Unit Price': toMoney(l.unit_price_paisa),
      'Line Total': toMoney(l.line_total_paisa),
      'Is Deleted': isDel,
    });
  }

  const remainingRestockToDeduct = new Map(restockedQtyMicroByInvProd);
  const lotConsumptions: Record<string, unknown>[] = [
    ...fifoRows.map((r) => {
      const qty = toQty(r.quantity_micro);
      const unitCost = toMoney(r.unit_cost_paisa);
      const productId = lotProductBySeq.get(r.lot_sequence) || '';
      return {
        'Invoice ID': padId('INV', r.sale_sequence),
        'Lot ID': padId('LOT', r.lot_sequence),
        'Product ID': productId,
        Quantity: qty,
        'Unit Cost': unitCost,
        'Total Cost': roundMoney(qty * unitCost),
        'Is Deleted': false,
      };
    }),
    ...v2SaleLineRows
      .filter((l) => l.status !== 'Voided' && l.status !== 'Deleted')
      .map((l) => {
        const lineMicro = Math.max(0, Number(l.quantity_micro || 0));
        const key = `${String(l.invoice_id || '')}::${String(l.product_id || '')}`;
        const availRestock = remainingRestockToDeduct.get(key) || 0;
        const deductMicro = Math.min(lineMicro, availRestock);
        if (deductMicro > 0) {
          remainingRestockToDeduct.set(key, availRestock - deductMicro);
        }
        const netMicro = Math.max(0, lineMicro - deductMicro);
        const qty = toQty(netMicro);
        const unitCost = toMoney(l.unit_cost_paisa);
        return {
          'Invoice ID': l.invoice_id,
          'Lot ID': 'LOTV2-' + String(l.sale_sequence) + '-' + String(l.line_number || 1),
          'Product ID': l.product_id || '',
          Quantity: qty,
          'Unit Cost': unitCost,
          'Total Cost': roundMoney(qty * unitCost),
          'Is Deleted': false,
        };
      }),
  ];

  // --- Sales Returns (MVP single + Phase 3.5 batches) ---
  const salesReturnItems: Record<string, unknown>[] = [];
  const daybookSalesReturns: Record<string, unknown>[] = [];

  for (const r of returnRows) {
    const total = toMoney(r.total_paisa);
    const retId = padId('RET', r.sequence);
    const invId = padId('INV', r.sale_sequence);
    const date = r.return_date || isoDateFromMs(r.created_at_ms);
    salesReturnItems.push({
      'Return ID': retId,
      'Invoice ID': invId,
      'Product ID': r.product_id,
      Date: date,
      'Return Quantity': toQty(r.quantity_micro),
      'Line Total': total,
      Amount: total,
      'Pricing Basis': 'Standard',
      Status: 'Active',
      'Is Deleted': false,
    });
    daybookSalesReturns.push({
      'Return ID': retId,
      'Invoice ID': invId,
      Date: date,
      'Created At': isoStampFromMs(r.created_at_ms),
      'Total Return Amount': total,
      'Refund Method': 'Cash',
      'Customer Name': saleCustomerById.get(invId) || 'Walk-in',
      Reason: '',
      'Processed By': '',
      'Is Deleted': false,
    });
  }

  for (const rb of returnBatchDbRows) {
    const isDel = rb.status === 'Deleted';
    const total = toMoney(rb.total_paisa);
    const batchExt = returnBatchExtById.get(String(rb.batch_id || ''));
    const dueReducedPaisa = Number(batchExt?.due_reduced_paisa || 0);
    const deliveryDedPaisa = Number(batchExt?.delivery_deduction_paisa || 0);
    const excessRefundPaisa = Number(batchExt?.excess_refund_paisa || 0);
    const hasNetAdjustment = Boolean(batchExt) && (dueReducedPaisa > 0 || deliveryDedPaisa > 0);
    const daybookRefundAmount = hasNetAdjustment ? toMoney(excessRefundPaisa) : total;
    const daybookRefundMethod =
      hasNetAdjustment && excessRefundPaisa <= 0
        ? 'Store Credit'
        : rb.refund_method || 'Cash';
    const items = parseJsonArray(rb.items_json);
    const firstItemInvId = String(
      items.find((it) => typeof it?.invoiceId === 'string' && it.invoiceId)?.invoiceId || '',
    );
    const rbInvId = String(rb.invoice_id || '');
    const resolvedCustomerName =
      saleCustomerById.get(rbInvId) ||
      (firstItemInvId ? saleCustomerById.get(firstItemInvId) : null) ||
      'Walk-in';
    daybookSalesReturns.push({
      'Return ID': rb.batch_id,
      'Invoice ID': rbInvId,
      Date: rb.return_date,
      'Created At': isoStampFromMs(rb.created_at_ms),
      'Total Return Amount': daybookRefundAmount,
      'Refund Method': daybookRefundMethod,
      'Customer Name': resolvedCustomerName,
      Reason: rb.reason_text || '',
      'Processed By': rb.actor_id || '',
      'Is Deleted': isDel,
    });
    if (!isDel) {
      for (const it of items) {
        const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0) || 0;
        const lineTotal =
          Number(it?.lineTotal ?? qty * Number(it?.unitRefund ?? it?.unitPrice ?? 0)) || 0;
        const itemInvoiceId =
          typeof it?.invoiceId === 'string' && it.invoiceId ? it.invoiceId : rbInvId;
        salesReturnItems.push({
          'Return ID': rb.batch_id,
          'Invoice ID': itemInvoiceId,
          'Product ID': String(it?.productId || ''),
          Date: rb.return_date,
          'Return Quantity': qty,
          'Line Total': roundMoney(lineTotal),
          Amount: roundMoney(lineTotal),
          'Pricing Basis': batchExt ? 'NetAfterInvoiceDiscount' : 'Standard',
          Status: 'Active',
          'Is Deleted': false,
        });
      }
    }
  }

  // --- Purchase Returns ---
  const purchaseReturnItems: Record<string, unknown>[] = [];
  const daybookPurchaseReturns: Record<string, unknown>[] = [];
  const purchaseReturnCreditLedgerRows: Record<string, unknown>[] = [];

  for (const pr of purchaseReturnDbRows) {
    const isDel = pr.status === 'Deleted';
    const items = parseJsonArray(pr.items_json);
    const prExt = purchaseReturnExtById.get(String(pr.return_id || ''));
    const v2PurId =
      (typeof prExt?.purchase_id === 'string' && prExt.purchase_id.startsWith('PUR-V2-')
        ? prExt.purchase_id
        : '') ||
      (typeof items[0]?.purchaseId === 'string' && items[0].purchaseId.startsWith('PUR-V2-')
        ? items[0].purchaseId
        : '');
    const purId = v2PurId || padId('PUR', pr.purchase_sequence);
    const total = toMoney(pr.total_paisa);
    const supId = String(pr.supplier_id || '');
    const supName = supplierNameById.get(supId) || supId;
    daybookPurchaseReturns.push({
      'Return ID': pr.return_id,
      'Purchase ID': purId,
      'Supplier Name': supName,
      Date: pr.return_date,
      'Created At': isoStampFromMs(pr.created_at_ms),
      'Total Return Amount': total,
      Reason: pr.reason_text || '',
      'Processed By': pr.actor_id || '',
      'Is Deleted': isDel,
    });
    if (pr.refund_method === 'Supplier Credit') {
      purchaseReturnCreditLedgerRows.push({
        'Ledger ID': 'PRC-' + String(pr.return_id),
        Date: pr.return_date,
        'Created At': isoStampFromMs(pr.created_at_ms),
        'Supplier ID': supId,
        'Supplier Name': supName,
        Type: 'Purchase Return Credit',
        Reference: pr.return_id,
        Debit: 0,
        Credit: total,
        'Payment Method': '',
        Notes: pr.reason_text || '',
        'Created By': pr.actor_id || '',
        'Is Deleted': isDel,
      });
    }
    if (!isDel) {
      const hasExtSplit = Boolean(prExt);
      const rawItemsSum = items.reduce((s, it) => {
        const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0) || 0;
        const lt = Number(it?.lineTotal ?? qty * Number(it?.unitCost ?? it?.unitPrice ?? 0)) || 0;
        return s + lt;
      }, 0);
      const supplierInvCredit = hasExtSplit
        ? toMoney(prExt?.supplier_invoice_credit_paisa)
        : 0;
      for (let idx = 0; idx < items.length; idx += 1) {
        const it = items[idx];
        const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0) || 0;
        const rawLineTotal =
          Number(it?.lineTotal ?? qty * Number(it?.unitCost ?? it?.unitPrice ?? 0)) || 0;
        const lineTotal =
          hasExtSplit && supplierInvCredit > 0 && rawItemsSum > 0 && Math.abs(rawItemsSum - supplierInvCredit) > 0.005
            ? roundMoney((rawLineTotal / rawItemsSum) * supplierInvCredit)
            : roundMoney(rawLineTotal);
        purchaseReturnItems.push({
          'Return ID': pr.return_id,
          'Purchase ID':
            typeof it?.purchaseId === 'string' && it.purchaseId.startsWith('PUR-V2-')
              ? it.purchaseId
              : purId,
          'Product ID': String(it?.productId || ''),
          Date: pr.return_date,
          'Line Total': lineTotal,
          'Pricing Basis': hasExtSplit ? 'NetAfterInvoiceDiscount' : 'Standard',
        });
      }
    }
  }

  // --- Cash Book (MVP 3 books + Phase 3.1 owner_cash_book) ---
  const cashRows: Record<string, unknown>[] = [];
  let cashNetPaisa = 0;

  const firstCashSeq = Number(
    cashSumRows?.[0]?.first_cash_seq || (cashSessionRows[0]?.sequence ?? 0),
  );
  for (const s of cashSessionRows) {
    const seqNum = Number(s.sequence || 0);
    const firstCarry = seqNum === firstCashSeq ? Number(s.carried_opening_paisa || 0) : 0;
    const sessionOpeningPaisa = Number(s.opening_paisa || 0) + firstCarry;
    if (sessionOpeningPaisa > 0) {
      cashNetPaisa += sessionOpeningPaisa;
      cashRows.push({
        'Entry ID': 'CSH-OPEN-' + String(s.sequence),
        Date: isoDateFromMs(s.started_at_ms),
        'Created At': isoStampFromMs(s.started_at_ms),
        Type: 'Opening Cash',
        Reference: 'CS-' + String(s.sequence).padStart(6, '0'),
        Debit: 0,
        Credit: toMoney(sessionOpeningPaisa),
        'Is Deleted': false,
      });
    }
    const variancePaisa = s.variance_paisa;
    if (
      s.status === 'Closed' &&
      typeof variancePaisa === 'number' &&
      Number.isSafeInteger(variancePaisa) &&
      variancePaisa !== 0
    ) {
      const closedMs =
        typeof s.closed_at_ms === 'number' &&
        Number.isSafeInteger(s.closed_at_ms) &&
        s.closed_at_ms > 0
          ? s.closed_at_ms
          : s.started_at_ms;
      cashNetPaisa += variancePaisa;
      cashRows.push({
        'Entry ID': 'CSH-VAR-' + String(s.sequence),
        Date: isoDateFromMs(closedMs),
        'Created At': isoStampFromMs(closedMs),
        Type: 'Cash Close Variance',
        Reference: 'CS-' + String(s.sequence).padStart(6, '0'),
        Debit: variancePaisa < 0 ? toMoney(-variancePaisa) : 0,
        Credit: variancePaisa > 0 ? toMoney(variancePaisa) : 0,
        'Is Deleted': false,
      });
    }
  }
  for (const r of saleRows) {
    cashNetPaisa += Number(r.subtotal_paisa || 0);
    cashRows.push({
      'Entry ID': 'CSH-SALE-' + String(r.sequence),
      Date: isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      Type: 'Sale',
      Reference: padId('INV', r.sequence),
      Debit: 0,
      Credit: toMoney(r.subtotal_paisa),
      'Is Deleted': false,
    });
  }
  for (const r of returnRows) {
    cashNetPaisa -= Number(r.total_paisa || 0);
    cashRows.push({
      'Entry ID': 'CSH-RET-' + String(r.sequence),
      Date: r.return_date || isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      Type: 'Sales Return',
      Reference: padId('RET', r.sequence),
      Debit: toMoney(r.total_paisa),
      Credit: 0,
      'Is Deleted': false,
    });
  }
  for (const r of supplierPayRows) {
    cashNetPaisa -= Number(r.paid_paisa || 0);
    cashRows.push({
      'Entry ID': 'CSH-SPY-' + String(r.sequence),
      Date: r.paid_date || isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      Type: 'Supplier Payment',
      Reference: padId('SPY', r.sequence),
      Debit: toMoney(r.paid_paisa),
      Credit: 0,
      'Is Deleted': false,
    });
  }
  for (const u of unifiedCashRows) {
    cashNetPaisa += Number(u.credit_paisa || 0) - Number(u.debit_paisa || 0);
    cashRows.push({
      'Entry ID': u.entry_id,
      Date: u.entry_date,
      'Created At': isoStampFromMs(u.created_at_ms),
      Type: u.source_module,
      Reference: u.source_id,
      Debit: toMoney(u.debit_paisa),
      Credit: toMoney(u.credit_paisa),
      'Is Deleted': false,
    });
  }
  const sqlCashNetPaisa = cashSumRows?.[0]?.cash_net_paisa;
  const cashBalance = toMoney(
    typeof sqlCashNetPaisa === 'number' && Number.isSafeInteger(sqlCashNetPaisa)
      ? sqlCashNetPaisa
      : cashNetPaisa,
  );

  // --- Bank Accounts, Bank Book & Bank Transfers ---
  const bankAccounts: Record<string, unknown>[] = bankAccountRows.map((r) => ({
    'Bank Account ID': r.account_id,
    'Account Name': r.account_name,
    'Bank Name': r.bank_name || '',
    'Account Type': r.account_type === 'MFS' ? 'Mobile Banking' : r.account_type || 'Bank',
    'Opening Balance': toMoney(r.opening_paisa),
    'Current Balance': toMoney(r.current_balance_paisa),
    Status: r.status || 'Active',
  }));

  const cbtBankEntryToTransferId = new Map<string, string>();
  const cashBankTransfersMapped: Record<string, unknown>[] = cashBankTransferRows.map((r) => {
    const tid = String(r.transfer_id || '');
    const bankEntryId = String(r.bank_entry_id || '');
    if (tid && bankEntryId) cbtBankEntryToTransferId.set(bankEntryId, tid);
    const fromId = String(r.from_account_id || '');
    const toId = String(r.to_account_id || '');
    return {
      'Transfer ID': tid,
      Date: r.transfer_date,
      'Created At': isoStampFromMs(r.created_at_ms),
      'From Account Name': fromId === 'CASH_DRAWER' ? 'Cash Counter' : (bankNameById.get(fromId) || fromId),
      'To Account Name': toId === 'CASH_DRAWER' ? 'Cash Counter' : (bankNameById.get(toId) || toId),
      Amount: toMoney(r.amount_paisa),
      Notes: r.notes_text || '',
      'Created By': r.actor_id || '',
    };
  });

  const bankTransfers: Record<string, unknown>[] = [
    ...bankTransferRows.map((r) => {
      const fromId = String(r.from_account_id || '');
      const toId = String(r.to_account_id || '');
      return {
        'Transfer ID': r.transfer_id,
        Date: r.transfer_date,
        'Created At': isoStampFromMs(r.created_at_ms),
        'From Account Name': bankNameById.get(fromId) || fromId,
        'To Account Name': bankNameById.get(toId) || toId,
        Amount: toMoney(r.amount_paisa),
        Notes: r.notes_text || '',
        'Created By': r.actor_id || '',
      };
    }),
    ...cashBankTransfersMapped,
  ];

  const cancelledFinanceIds = new Set<string>(
    financeTxRows
      .filter((r) => r.status === 'Cancelled' && r.finance_id)
      .map((r) => String(r.finance_id)),
  );
  const FINANCE_BANK_ENTRY_TYPES = new Set(['Finance', 'Finance Edit', 'Finance Reversal']);

  const bankRows: Record<string, unknown>[] = bankBookRows.map((r) => {
    let ref = String(r.reference_text || '');
    const entryIdStr = String(r.entry_id || '');
    if (cbtBankEntryToTransferId.has(entryIdStr)) {
      // Deduplicate the Cash<->Bank contra leg against the bankTransfers header row.
      ref = cbtBankEntryToTransferId.get(entryIdStr) || ref;
    } else if (r.entry_type === 'Bank Charge' && entryIdStr.startsWith('BKE-FEE-')) {
      // Keep fee debit visible in Daybook instead of letting ownedReferences(transfer_id) suppress it.
      ref = entryIdStr;
    } else if (
      r.entry_type === 'Transfer Out' &&
      entryIdStr.startsWith('BKE-OUT-')
    ) {
      ref = 'BTR-' + entryIdStr.slice(8);
    } else if (
      r.entry_type === 'Transfer In' &&
      entryIdStr.startsWith('BKE-IN-')
    ) {
      ref = 'BTR-' + entryIdStr.slice(7);
    }
    const accId = String(r.bank_account_id || '');
    const isVoidedFinanceBankRow =
      FINANCE_BANK_ENTRY_TYPES.has(String(r.entry_type || '')) &&
      ref !== '' &&
      cancelledFinanceIds.has(ref);
    return {
      'Entry ID': r.entry_id,
      'Bank Account ID': accId,
      'Bank Account Name': bankNameById.get(accId) || accId,
      Date: r.entry_date,
      'Created At': isoStampFromMs(r.created_at_ms),
      Type: r.entry_type,
      Reference: ref,
      Description: r.description_text || '',
      Notes: r.notes_text || '',
      Debit: toMoney(r.debit_paisa),
      Credit: toMoney(r.credit_paisa),
      'Reversal Of': r.reversal_of || '',
      Status: r.is_reversed === 1 || isVoidedFinanceBankRow ? 'Reversed' : 'Active',
      'Created By': r.actor_id || '',
    };
  });

  // --- Expenses ---
  const expenses: Record<string, unknown>[] = expenseRows.map((r) => ({
    'Expense ID': r.expense_id,
    Date: r.expense_date,
    'Created At': isoStampFromMs(r.created_at_ms),
    'Category Name': r.category_name || 'Expense',
    'Ledger Name': r.payee_name || '',
    Description: r.notes_text || r.category_name || '',
    'Payment Method': r.payment_method || 'Cash',
    Amount: toMoney(r.amount_paisa),
    Status: r.status || 'Active',
    'Created By': r.actor_id || '',
    'Is Deleted': r.status === 'Cancelled',
  }));
  const activeExpenses = expenses.filter((e) => !e['Is Deleted']);

  // --- Finance (strictly gross non-netting per person & per role — exact SQL GROUP BY totals) ---
  const financeSpecs = FINANCE_TRANSACTION_SPECS as Readonly<
    Record<string, { readonly balanceEffect: number }>
  >;
  const byFinPerson = new Map<string, { Owner: number; Lender: number; Borrower: number }>();
  for (const agg of financeAggRows) {
    const txType = String(agg.tx_type || '');
    const spec = Object.hasOwn(financeSpecs, txType) ? financeSpecs[txType] : null;
    const effect = spec ? spec.balanceEffect : 1;
    const signed = effect * Number(agg.total_paisa || 0);
    const pid = String(agg.person_id || '');
    let pb = byFinPerson.get(pid);
    if (!pb) {
      pb = { Owner: 0, Lender: 0, Borrower: 0 };
      byFinPerson.set(pid, pb);
    }
    const roleType = String(agg.role_type || '');
    if (roleType === 'Owner' || roleType === 'Lender' || roleType === 'Borrower') {
      pb[roleType] += signed;
    }
  }
  const financeLegsByTxId = new Map<string, { cashPaisa: number; bankPaisa: number }>();
  for (const leg of financePaymentRows) {
    const fid = String(leg.finance_id || '');
    if (!fid) continue;
    let bucket = financeLegsByTxId.get(fid);
    if (!bucket) {
      bucket = { cashPaisa: 0, bankPaisa: 0 };
      financeLegsByTxId.set(fid, bucket);
    }
    const amt = Number(leg.amount_paisa || 0);
    if (String(leg.method || '').trim().toLowerCase() === 'cash') {
      bucket.cashPaisa += amt;
    } else {
      bucket.bankPaisa += amt;
    }
  }
  const daybookFinanceTransactions: Record<string, unknown>[] = [];
  for (const r of financeTxRows) {
    const isDel = r.status === 'Cancelled';
    const pid = String(r.person_id || '');
    const fid = String(r.finance_id || '');
    const baseRow = {
      Date: r.tx_date,
      'Created At': isoStampFromMs(r.created_at_ms),
      'Transaction Type': r.tx_type,
      Person: personNameById.get(pid) || pid,
      Notes: r.notes_text || '',
      'Reference No': r.reference_text || '',
      'Created By': r.actor_id || '',
      'Is Deleted': isDel,
    };
    const legs = !isDel ? financeLegsByTxId.get(fid) : undefined;
    if (legs && legs.cashPaisa > 0 && legs.bankPaisa > 0) {
      // Primary row retains exact Finance ID so Daybook bank-dedup suppresses all BKE rows referencing fid
      daybookFinanceTransactions.push({
        'Finance ID': fid,
        ...baseRow,
        'Payment Method': 'Bank',
        Amount: toMoney(legs.bankPaisa),
      });
      daybookFinanceTransactions.push({
        'Finance ID': `${fid}-CASH`,
        ...baseRow,
        'Payment Method': 'Cash',
        Amount: toMoney(legs.cashPaisa),
      });
    } else if (legs && (legs.cashPaisa > 0 || legs.bankPaisa > 0)) {
      daybookFinanceTransactions.push({
        'Finance ID': fid,
        ...baseRow,
        'Payment Method': legs.bankPaisa > 0 ? 'Bank' : 'Cash',
        Amount: toMoney(legs.bankPaisa > 0 ? legs.bankPaisa : legs.cashPaisa),
      });
    } else {
      daybookFinanceTransactions.push({
        'Finance ID': fid,
        ...baseRow,
        'Payment Method': r.payment_method || 'Cash',
        Amount: toMoney(r.amount_paisa),
      });
    }
  }

  let ownerCapitalPaisa = 0;
  let ownerAdvancePaisa = 0;
  let outstandingLoanPaisa = 0;
  let lenderCreditPaisa = 0;
  let borrowerReceivablePaisa = 0;
  let borrowerCreditPaisa = 0;
  for (const pb of byFinPerson.values()) {
    if (pb.Owner >= 0) ownerCapitalPaisa += pb.Owner;
    else ownerAdvancePaisa += -pb.Owner;
    if (pb.Lender >= 0) outstandingLoanPaisa += pb.Lender;
    else lenderCreditPaisa += -pb.Lender;
    if (pb.Borrower >= 0) borrowerReceivablePaisa += pb.Borrower;
    else borrowerCreditPaisa += -pb.Borrower;
  }
  const financeSummary: OwnerOperationalFinanceSummary = {
    ownerCapital: toMoney(ownerCapitalPaisa),
    ownerAdvance: toMoney(ownerAdvancePaisa),
    outstandingLoan: toMoney(outstandingLoanPaisa),
    lenderCredit: toMoney(lenderCreditPaisa),
    borrowerReceivable: toMoney(borrowerReceivablePaisa),
    borrowerCredit: toMoney(borrowerCreditPaisa),
  };

  // --- Customers & Customer Ledger ---
  const customersForDashboard: Record<string, unknown>[] = customerRows
    .filter((c) => c.status !== 'Inactive')
    .map((c) => ({
      'Customer ID': c.customer_id,
      'Customer Name': c.display_name || '',
      'Current Due': toMoney(c.derived_due_paisa),
      Status: c.status || 'Active',
    }));

  let customerDiscountGivenPaisa = 0;
  const customerLedgerRows: Record<string, unknown>[] = customerLedgerDbRows.map((r) => {
    const isDel = r.status === 'Cancelled';
    const creditPaisa = Number(r.credit_paisa || 0);
    const debitPaisa = Number(r.debit_paisa || 0);
    const discountPaisa = Number(r.discount_paisa || 0);
    if (!isDel && r.entry_type === 'Payment') customerDiscountGivenPaisa += discountPaisa;
    const payMoneyPaisa =
      r.entry_type === 'Payment' ? Math.max(0, creditPaisa - discountPaisa) : debitPaisa;
    const cusId = String(r.customer_id || '');
    return {
      'Ledger ID': r.entry_id,
      Date: r.entry_date,
      'Created At': isoStampFromMs(r.created_at_ms),
      'Customer ID': cusId,
      'Customer Name': customerNameById.get(cusId) || cusId,
      Type: r.entry_type,
      'Payment Method': r.payment_method || 'Cash',
      Debit: toMoney(debitPaisa),
      Credit: toMoney(creditPaisa),
      'Payment Amount': toMoney(payMoneyPaisa),
      'Discount Amount': toMoney(discountPaisa),
      Notes: r.notes_text || '',
      'Created By': r.actor_id || '',
      'Is Deleted': isDel,
    };
  });
  const activeCustomerLedger = customerLedgerRows.filter((r) => !r['Is Deleted']);

  // --- Supplier Ledger Rows ---
  let supplierDiscountReceivedPaisa = 0;
  const v2SupplierPayLedgerRows: Record<string, unknown>[] = v2SupplierPayRows.map((r) => {
    const disc = Number(r.discount_paisa || 0);
    supplierDiscountReceivedPaisa += disc;
    const paid = Number(r.amount_paisa || 0);
    const supId = String(r.supplier_id || '');
    return {
      'Ledger ID': r.payment_id,
      Date: r.paid_date || isoDateFromMs(r.created_at_ms),
      'Created At': isoStampFromMs(r.created_at_ms),
      'Supplier ID': supId,
      'Supplier Name': r.supplier_name || supplierNameById.get(supId) || supId,
      Type: 'Payment',
      Reference: r.payment_id,
      'Payment Method': r.payment_method || 'Cash',
      Debit: 0,
      Credit: toMoney(paid + disc),
      'Payment Amount': toMoney(paid),
      'Discount Amount': toMoney(disc),
      Notes: r.notes_text || '',
      'Created By': r.actor_id || '',
      'Is Deleted': false,
    };
  });
  const supplierLedgerRows: Record<string, unknown>[] = [
    ...supplierPayRows.map((r) => {
      const supId = String(r.supplier_id || '');
      return {
        'Ledger ID': padId('SPY', r.sequence),
        Date: r.paid_date || isoDateFromMs(r.created_at_ms),
        'Created At': isoStampFromMs(r.created_at_ms),
        'Supplier ID': supId,
        'Supplier Name': supplierNameById.get(supId) || supId,
        Type: 'Payment',
        Reference: padId('SPY', r.sequence),
        'Payment Method': 'Cash',
        Debit: 0,
        Credit: toMoney(r.paid_paisa),
        'Payment Amount': toMoney(r.paid_paisa),
        'Discount Amount': 0,
        Notes: r.note_text || '',
        'Created By': '',
        'Is Deleted': false,
      };
    }),
    ...v2SupplierPayLedgerRows,
    ...purchaseReturnCreditLedgerRows,
  ];

  const suppliersForDashboard: Record<string, unknown>[] = supplierRows.map((r) => ({
    'Supplier ID': r.supplier_id,
    'Supplier Name': r.display_name || '',
    'Current Due': toMoney(r.current_due_paisa),
    Status: r.status || 'Active',
  }));

  // --- Vendors (gross independent Payable vs Receivable, never netted) ---
  let vendorTotalPayablePaisa = 0;
  let vendorTotalReceivablePaisa = 0;
  const vendors: Record<string, unknown>[] = vendorDbRows.map((v) => {
    if (v.status !== 'Inactive') {
      vendorTotalPayablePaisa += Number(v.payable_paisa || 0);
      vendorTotalReceivablePaisa += Number(v.receivable_paisa || 0);
    }
    return {
      'Vendor ID': v.vendor_id,
      'Vendor Name': v.vendor_name,
      Payable: toMoney(v.payable_paisa),
      Receivable: toMoney(v.receivable_paisa),
      Status: v.status || 'Active',
    };
  });
  const vendorLedger: Record<string, unknown>[] = vendorLedgerDbRows.map((r) => ({
    entryId: r.entry_id,
    vendorId: r.vendor_id,
    date: r.entry_date,
    type: r.entry_type,
    amount: toMoney(r.amount_paisa),
    paymentMethod: r.payment_method || '',
    bankAccountId: r.bank_account_id || '',
    status: r.status || 'Active',
  }));
  const vendorSummary = {
    totalPayable: toMoney(vendorTotalPayablePaisa),
    totalReceivable: toMoney(vendorTotalReceivablePaisa),
  };

  const customerDiscountGiven = toMoney(customerDiscountGivenPaisa);
  const supplierDiscountReceived = toMoney(supplierDiscountReceivedPaisa);
  const settlementDiscount = {
    customerDiscountGiven,
    supplierDiscountReceived,
    netProfitImpact: roundMoney(supplierDiscountReceived - customerDiscountGiven),
  };

  const dashboardStats = projectDashboardStats(
    {
      currencySymbol,
      cashBalance,
      financeSummary,
      sales: allSales,
      salesReturnItems,
      customerLedger: activeCustomerLedger,
      customerLedgerRows: activeCustomerLedger,
      expenses: activeExpenses,
      purchases: activePurchases,
      customers: customersForDashboard,
      suppliers: suppliersForDashboard,
      products: activeProducts,
      stockLots,
    },
    todayStr,
  );

  let expensePayablePaisa = 0;
  if (hasExpenses && (await hasTable(db, 'owner_expense_items'))) {
    const dueRow = await db
      .prepare(`SELECT COALESCE(SUM(due_paisa), 0) AS total_due_paisa FROM owner_expenses WHERE status = 'Active'`)
      .first<{ readonly total_due_paisa?: number | null }>();
    expensePayablePaisa = Math.max(0, Number(dueRow?.total_due_paisa || 0));
  }

  return {
    today: todayStr,
    settings: settingsMap,
    reportsBootstrap: projectReportsBootstrap(settingsMap, todayStr),
    dashboardStats,
    // Exact 12-group DayBook snapshot (projectDayBookCompleteSnapshot rejects extra keys)
    daybookSnapshot: {
      sales: allSales,
      salesReturns: daybookSalesReturns,
      purchases: activePurchases,
      purchaseReturns: daybookPurchaseReturns,
      customerLedgerRows,
      supplierLedgerRows,
      expenses,
      financeTransactions: daybookFinanceTransactions,
      bankTransfers,
      bankEntries: bankRows,
      stockMovements: [],
      cashBookRows: cashRows,
    },
    // Report snapshot fields
    allSales,
    salesReturnItems,
    saleReturnItems: salesReturnItems,
    saleItems,
    saleBundleComponents: [],
    lotConsumptions,
    warrantyReplacements,
    vendorSourcing: [],
    expenses: activeExpenses,
    settlementsByInvoice,
    activePurchases,
    purchaseReturnItems,
    settlementsByPurchase,
    activeProducts,
    stockLots,
    bankAccounts,
    bankRows,
    cashRows,
    activeCashRows: cashRows,
    financeSummary,
    expensePayable: toMoney(expensePayablePaisa),
    settlementDiscount,
    vendors,
    vendorLedger,
    vendorSummary,
  };
}
