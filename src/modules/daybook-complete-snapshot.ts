/**
 * M09 INTERNAL, READ-ONLY complete Day Book source snapshot composition.
 * Pinned: Mohim_ERP DayBook.gs::getDayBookTransactions source group order.
 *
 * This function DOES NOT load/authorize D1 or expose public RPC. The caller
 * must have enforced M04 daybook.view and supplied all source-equivalent
 * rows for one business, in normalized shop-local dates and timestamps.
 * No financial writes, Cash Session changes, caches or data migrations.
 */
import { projectDayBookSalesPurchases } from './daybook-sales-purchases.ts';
import { projectDayBookReturnRows } from './daybook-returns.ts';
import { projectDayBookPartySettlements } from './daybook-party-settlements.ts';
import { projectDayBookExpenseFinanceRows } from './daybook-expense-finance.ts';
import { projectDayBookBankRows } from './daybook-bank-dedup.ts';
import { projectDayBookTransferStockRows } from './daybook-transfers-stock.ts';
import { projectDayBookRunningCash } from './daybook-running-cash.ts';
import {
  projectDayBookWindow,
  type DayBookRow,
  type DayBookWindowResult,
} from './daybook-window-totals.ts';

type TrustedScalar = string | number | boolean | null | undefined;
type PlainRecord = Record<string, TrustedScalar>;

const GROUPS = [
  'sales',
  'salesReturns',
  'purchases',
  'purchaseReturns',
  'customerLedgerRows',
  'supplierLedgerRows',
  'expenses',
  'financeTransactions',
  'bankTransfers',
  'bankEntries',
  'stockMovements',
  'cashBookRows',
] as const;

type CompleteSnapshotGroupKey = (typeof GROUPS)[number];
type CompleteDayBookSnapshot = Record<CompleteSnapshotGroupKey, PlainRecord[]>;

function plainRecord(value: unknown, label: string): PlainRecord {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError('Invalid trusted Day Book ' + label + ' record');
  }
  const fields = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  const copy: PlainRecord = Object.create(null);
  for (const key of Reflect.ownKeys(fields)) {
    if (typeof key !== 'string' || !Object.hasOwn(fields[key], 'value')) {
      throw new TypeError('Invalid trusted Day Book ' + label + ' accessor');
    }
    const part: unknown = fields[key].value;
    if (
      part !== undefined &&
      part !== null &&
      !['string', 'number', 'boolean'].includes(typeof part)
    ) {
      throw new TypeError('Invalid trusted Day Book ' + label + ' field');
    }
    if (typeof part === 'number' && !Number.isFinite(part)) {
      throw new TypeError('Invalid finite Day Book ' + label + ' scalar');
    }
    copy[key] = part as TrustedScalar;
  }
  return copy;
}

function fullSnapshot(value: unknown): CompleteDayBookSnapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError('Invalid trusted Day Book complete snapshot');
  }
  const fields = Object.getOwnPropertyDescriptors(value) as Record<string, PropertyDescriptor>;
  if (
    Reflect.ownKeys(fields).length !== GROUPS.length ||
    Reflect.ownKeys(fields).some(
      (key) =>
        typeof key !== 'string' ||
        !(GROUPS as readonly string[]).includes(key) ||
        !Object.hasOwn(fields[key], 'value'),
    )
  ) {
    throw new TypeError('Invalid trusted Day Book complete snapshot groups');
  }
  const result = Object.create(null) as CompleteDayBookSnapshot;
  for (const group of GROUPS) {
    const records: unknown = fields[group].value;
    if (!Array.isArray(records)) {
      throw new TypeError('Invalid trusted Day Book ' + group + ' array');
    }
    const elements = Object.getOwnPropertyDescriptors(records) as Record<
      string,
      PropertyDescriptor
    >;
    if (
      Reflect.ownKeys(elements).length !== records.length + 1 ||
      Reflect.ownKeys(elements).some(
        (key) =>
          key !== 'length' &&
          (typeof key !== 'string' ||
            !/^(?:0|[1-9]\d*)$/.test(key) ||
            !Object.hasOwn(elements[key], 'value')),
      )
    ) {
      throw new TypeError('Invalid incomplete Day Book ' + group + ' array');
    }
    result[group] = Array.from(records, (record) => plainRecord(record, group));
  }
  return result;
}

function sourceDeleted(row: PlainRecord): boolean {
  const value = row['Is Deleted'];
  if (value === undefined || value === null || value === '' || value === false || value === 'FALSE') {
    return false;
  }
  if (value === true || value === 'TRUE') return true;
  throw new TypeError('Invalid trusted Day Book deleted flag');
}

function visibleSources(rows: PlainRecord[], includeDeleted: boolean): PlainRecord[] {
  return rows.filter((row) => includeDeleted || !sourceDeleted(row));
}

/**
 * Compose the frozen Day Book group order, then real Cash Book chronology,
 * then the original descending display filters and totals.
 */
export function projectDayBookCompleteSnapshot(
  snapshot: unknown,
  filters: unknown = {},
  isAdmin: unknown = false,
): DayBookWindowResult {
  if (typeof isAdmin !== 'boolean') {
    throw new TypeError('Invalid trusted Day Book Administrator boolean');
  }
  // Source inputs must be complete and plain *before* filtering out records.
  const data = fullSnapshot(snapshot);
  // A zero-row call validates all original filters, even when no rows match.
  projectDayBookWindow([], filters, isAdmin);
  const sourceFilters =
    filters && typeof filters === 'object'
      ? Object.getOwnPropertyDescriptor(filters, 'includeDeleted')
      : undefined;
  const showDeleted = isAdmin && sourceFilters?.value === true;

  const salesPurchases = projectDayBookSalesPurchases(
    { sales: data.sales, purchases: data.purchases },
    isAdmin,
    showDeleted,
  );
  const returns = projectDayBookReturnRows(
    {
      salesReturns: data.salesReturns,
      purchaseReturns: data.purchaseReturns,
      supplierLedgerRows: data.supplierLedgerRows,
    },
    isAdmin,
    showDeleted,
  );
  const settlements = projectDayBookPartySettlements(
    {
      customerLedgerRows: data.customerLedgerRows,
      supplierLedgerRows: data.supplierLedgerRows,
    },
    isAdmin,
    showDeleted,
  );
  const expenseFinance = projectDayBookExpenseFinanceRows(
    {
      expenses: data.expenses,
      financeTransactions: data.financeTransactions,
    },
    isAdmin,
    showDeleted,
  );
  const keep = (rows: PlainRecord[]): PlainRecord[] => visibleSources(rows, showDeleted);
  const customerRows = keep(data.customerLedgerRows);
  const supplierRows = keep(data.supplierLedgerRows);
  const bank = projectDayBookBankRows(
    {
      sales: keep(data.sales),
      purchases: keep(data.purchases),
      expenses: keep(data.expenses),
      customerPayments: customerRows.filter((row) => row.Type === 'Payment'),
      customerAdvanceRefunds: customerRows.filter((row) => row.Type === 'Advance Refund'),
      supplierPayments: supplierRows.filter((row) => row.Type === 'Payment'),
      financeTransactions: keep(data.financeTransactions),
      bankTransfers: data.bankTransfers,
      bankEntries: data.bankEntries,
    },
    isAdmin,
    showDeleted,
  );
  const transferStock = projectDayBookTransferStockRows({
    bankTransfers: data.bankTransfers,
    stockMovements: data.stockMovements,
  });
  const section = (rows: DayBookRow[], module: string): DayBookRow[] =>
    rows.filter((row) => row.module === module);
  const ordered: DayBookRow[] = [
    ...section(salesPurchases, 'Sales'),
    ...section(returns, 'Sales Return'),
    ...section(salesPurchases, 'Purchase'),
    ...section(returns, 'Purchase Return'),
    ...section(settlements, 'Customer Payment'),
    ...section(settlements, 'Customer Advance Refund'),
    ...section(settlements, 'Supplier Payment'),
    ...section(expenseFinance, 'Expense'),
    ...section(expenseFinance, 'Finance'),
    ...bank,
    ...section(transferStock, 'Bank Transfer'),
    ...section(transferStock, 'Stock Adjustment'),
  ];
  const timed = projectDayBookRunningCash(ordered, data.cashBookRows);
  return projectDayBookWindow(timed, filters, isAdmin);
}
