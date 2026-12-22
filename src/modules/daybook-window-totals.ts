/**
 * M09 INTERNAL Day Book final window/totals projection.
 * Frozen source: Mohim_ERP DayBook.gs filter/totals block and Utils.gs::roundMoney_.
 *
 * Caller MUST supply source-shaped Day Book rows after authorized M04
 * daybook.view check, bank duplicate suppression and Cash Book running
 * balance computation. This pure function cannot authorize data or create
 * missing financial facts. No D1, network, RPC, cache or posting path.
 */
import { reportDefaultRange } from './report-date-range.js';

export interface DayBookRow {
  ts: string;
  date: string;
  time: string;
  referenceNo: string;
  module: string;
  transactionType: string;
  party: string;
  description: string;
  paymentMethod: string;
  cashIn: number;
  cashOut: number;
  bankIn: number;
  bankOut: number;
  amount: number;
  createdBy: string;
  status: string;
  isDeleted: boolean;
  deletedBy: string;
  deleteReason: string;
  isBackdated: boolean;
  backdatedDays: number;
  backdatedReason: string;
  sourceModule: string;
  sourceId: string;
  openPage: string;
  openId: string;
  deleteModule: string;
  deleteId: string;
  runningCashBalance?: number | null;
}

export interface DayBookWindowTotals {
  cashIn: number;
  cashOut: number;
  bankIn: number;
  bankOut: number;
  netCash: number;
  netBank: number;
}

export interface DayBookWindowResult {
  readonly rows: DayBookRow[];
  readonly totals: DayBookWindowTotals;
  readonly isAdmin: boolean;
  readonly count: number;
}

interface NormalizedDayBookFilters {
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly module: string;
  readonly paymentMethod: string;
  readonly query: string;
  readonly backdatedOnly: boolean;
  readonly includeDeleted: boolean;
}

type MoneyFieldKey = 'cashIn' | 'cashOut' | 'bankIn' | 'bankOut';
type SearchFieldKey = 'referenceNo' | 'party' | 'description' | 'transactionType';

const FILTER_KEYS = new Set([
  'dateFrom',
  'dateTo',
  'module',
  'paymentMethod',
  'query',
  'backdatedOnly',
  'includeDeleted',
]);
const ROW_KEYS = new Set([
  'ts',
  'date',
  'time',
  'referenceNo',
  'module',
  'transactionType',
  'party',
  'description',
  'paymentMethod',
  'cashIn',
  'cashOut',
  'bankIn',
  'bankOut',
  'amount',
  'createdBy',
  'status',
  'isDeleted',
  'deletedBy',
  'deleteReason',
  'isBackdated',
  'backdatedDays',
  'backdatedReason',
  'sourceModule',
  'sourceId',
  'openPage',
  'openId',
  'deleteModule',
  'deleteId',
  'runningCashBalance',
]);
const MONEY_FIELDS: readonly MoneyFieldKey[] = ['cashIn', 'cashOut', 'bankIn', 'bankOut'];
const SEARCH_FIELDS: readonly SearchFieldKey[] = [
  'referenceNo',
  'party',
  'description',
  'transactionType',
];

function ownData(
  value: unknown,
  label: string,
  allowed?: ReadonlySet<string>,
): Record<string, PropertyDescriptor> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError('Invalid trusted Day Book ' + label);
  }
  const descriptors = Object.getOwnPropertyDescriptors(value) as Record<
    string,
    PropertyDescriptor
  >;
  for (const key of Reflect.ownKeys(descriptors)) {
    if (
      typeof key !== 'string' ||
      !Object.hasOwn(descriptors[key], 'value') ||
      (allowed && !allowed.has(key))
    ) {
      throw new TypeError('Invalid trusted Day Book ' + label + ' fields/accessor');
    }
  }
  return descriptors;
}

function canonicalDate(value: unknown, label: string): string {
  if (value === '') return '';
  if (typeof value !== 'string') {
    throw new TypeError('Invalid Day Book ' + label + ' date');
  }
  reportDefaultRange(value); // Validate calendar date, no timezone parsing.
  return value;
}

function filtersFrom(input: unknown): NormalizedDayBookFilters {
  const source = input === undefined ? {} : input;
  const descriptors = ownData(source, 'filters', FILTER_KEYS);
  const string = (key: string): string => {
    const value: unknown = descriptors[key]?.value;
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') {
      throw new TypeError('Invalid Day Book filter ' + key);
    }
    return value.trim();
  };
  const bool = (key: string): boolean => {
    const value: unknown = descriptors[key]?.value;
    if (value === undefined) return false;
    if (typeof value !== 'boolean') {
      throw new TypeError('Invalid Day Book filter ' + key);
    }
    return value;
  };
  return {
    dateFrom: canonicalDate(string('dateFrom'), 'from filter'),
    dateTo: canonicalDate(string('dateTo'), 'to filter'),
    module: string('module'),
    paymentMethod: string('paymentMethod'),
    query: string('query').toLowerCase(),
    backdatedOnly: bool('backdatedOnly'),
    includeDeleted: bool('includeDeleted'),
  };
}

function sourceRow(value: unknown): DayBookRow {
  const fields = ownData(value, 'row', ROW_KEYS);
  for (const key of ['ts', 'date', 'module', 'paymentMethod', ...SEARCH_FIELDS]) {
    const content: unknown = fields[key]?.value;
    if (typeof content !== 'string') {
      throw new TypeError('Invalid trusted Day Book row ' + key);
    }
  }
  canonicalDate(fields.date.value, 'row');
  for (const key of MONEY_FIELDS) {
    const amount: unknown = fields[key]?.value;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      throw new TypeError('Invalid finite Day Book money ' + key);
    }
  }
  for (const key of ['isDeleted', 'isBackdated']) {
    if (typeof fields[key]?.value !== 'boolean') {
      throw new TypeError('Invalid trusted Day Book row ' + key);
    }
  }
  for (const key of ['amount', 'backdatedDays', 'runningCashBalance']) {
    const num: unknown = fields[key]?.value;
    if (num !== undefined && num !== null && (typeof num !== 'number' || !Number.isFinite(num))) {
      throw new TypeError('Invalid trusted Day Book row ' + key);
    }
  }
  return { ...(value as DayBookRow) };
}

// Match the pinned source's per-addition rounding, not a single final round.
const roundMoney = (value: number): number =>
  Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

export function projectDayBookWindow(
  rows: unknown,
  filters: unknown = {},
  isAdmin: unknown = false,
): DayBookWindowResult {
  if (!Array.isArray(rows)) throw new TypeError('Invalid trusted Day Book rows');
  if (typeof isAdmin !== 'boolean') {
    throw new TypeError('Invalid trusted Day Book isAdmin actor flag');
  }
  const f = filtersFrom(filters);
  const normalized = rows.map(sourceRow);
  const visible = normalized.filter((row) => {
    if (row.isDeleted && !(isAdmin && f.includeDeleted)) return false;
    if (f.dateFrom && row.date < f.dateFrom) return false;
    if (f.dateTo && row.date > f.dateTo) return false;
    if (f.module && row.module !== f.module) return false;
    if (f.paymentMethod && row.paymentMethod !== f.paymentMethod) return false;
    if (f.backdatedOnly && !row.isBackdated) return false;
    if (f.query) {
      const hay = SEARCH_FIELDS.map((key) => row[key]).join(' ').toLowerCase();
      if (!hay.includes(f.query)) return false;
    }
    return true;
  });
  visible.sort((a, b) => b.ts.localeCompare(a.ts));
  const totals: DayBookWindowTotals = {
    cashIn: 0,
    cashOut: 0,
    bankIn: 0,
    bankOut: 0,
    netCash: 0,
    netBank: 0,
  };
  for (const row of visible) {
    if (row.isDeleted) continue;
    for (const key of MONEY_FIELDS) {
      totals[key] = roundMoney(totals[key] + row[key]);
    }
  }
  totals.netCash = roundMoney(totals.cashIn - totals.cashOut);
  totals.netBank = roundMoney(totals.bankIn - totals.bankOut);
  return { rows: visible, totals, isAdmin, count: visible.length };
}
