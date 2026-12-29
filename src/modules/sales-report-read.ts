/**
 * Internal, read-only M09 Sales Report projection.
 *
 * Reproduces frozen Reports.gs::getSalesReport from trusted source-shaped
 * Sales rows, active Sales Return child rows, and separately reconciled
 * Customer settlement snapshots. Does not authorize, query D1, infer
 * Party identities, collect money, post returns or register an RPC.
 *
 * Caller must have checked reports:view and filtered active Sales Return
 * children by BOTH the return header and child active flags.
 */
import {
  normalizeReportRange,
  dateInReportRange,
  reportDefaultRange,
  type ReportDateRange,
} from './report-date-range.ts';

type SourceRow = Record<string, unknown>;

export interface SalesReportByDayRow {
  label: string;
  invoices: number;
  gross: number;
  returned: number;
  net: number;
}

export interface SalesReportGroupRow {
  label: unknown;
  invoices: number;
  gross: number;
  net: number;
}

export interface SalesReportResult {
  readonly range: ReportDateRange;
  readonly totals: {
    readonly invoices: number;
    readonly grossSales: number;
    readonly discount: number;
    readonly returned: number;
    readonly netSales: number;
    readonly paid: number;
    readonly due: number;
    readonly deliveryCharges?: number;
  };
  readonly byDay: SalesReportByDayRow[];
  readonly byPaymentType: SalesReportGroupRow[];
  readonly topCustomers: SalesReportGroupRow[];
}

function plain(value: unknown): value is SourceRow {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function field(object: SourceRow, key: string): unknown {
  const desc = Object.getOwnPropertyDescriptor(object, key);
  if (desc && !Object.hasOwn(desc, 'value')) {
    throw new TypeError('Untrusted Sales Report accessor for ' + key);
  }
  return desc?.value;
}

function rows(snapshot: SourceRow, key: string): SourceRow[] {
  const value = field(snapshot, key);
  if (!Array.isArray(value)) {
    throw new TypeError('Trusted Sales Report snapshot requires ' + key + ' array');
  }
  for (const row of value) {
    if (
      !plain(row) ||
      Object.values(Object.getOwnPropertyDescriptors(row)).some((d) => !Object.hasOwn(d, 'value'))
    ) {
      throw new TypeError('Untrusted Sales Report row in ' + key);
    }
  }
  return value as SourceRow[];
}

function amount(value: unknown, label: string): number {
  if (
    value !== null &&
    value !== undefined &&
    !['string', 'number', 'boolean'].includes(typeof value)
  ) {
    throw new TypeError('Invalid trusted Sales Report ' + label + ' amount');
  }
  const result = Number(value);
  if (!Number.isFinite(result) && !Number.isNaN(result)) {
    throw new TypeError('Expected finite Sales Report ' + label + ' amount');
  }
  return result || 0;
}

const roundMoney = (value: number): number =>
  Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

function dateOnly(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') {
    throw new TypeError('Sales Report date must be canonical YYYY-MM-DD');
  }
  reportDefaultRange(value);
  return value;
}

function isDeleted(row: SourceRow): boolean {
  const status = field(row, 'Is Deleted');
  return status === true || String(status || '').toUpperCase() === 'TRUE';
}

function sortedByDesc<T extends { readonly net: number }>(
  map: Record<string, T>,
  key: 'net',
): T[] {
  return Object.keys(map)
    .map((label) => map[label])
    .sort((a, b) => (Number(b[key]) || 0) - (Number(a[key]) || 0));
}

function settlement(
  settlements: SourceRow,
  invoice: SourceRow,
): { readonly paidLater: number; readonly dueAmount: number } {
  const id = String(field(invoice, 'Invoice ID') || '');
  const record = field(settlements, id);
  if (!plain(record)) {
    throw new TypeError('Missing trusted customer settlement for Sales Report invoice ' + id);
  }
  // No getters, inherited settlement fields or computed Party net values.
  const paidLater = field(record, 'paidLater');
  const dueAmount = field(record, 'dueAmount');
  if (
    typeof paidLater !== 'number' ||
    !Number.isFinite(paidLater) ||
    typeof dueAmount !== 'number' ||
    !Number.isFinite(dueAmount)
  ) {
    throw new TypeError('Trusted Sales Report settlement requires finite paidLater and dueAmount');
  }
  return { paidLater, dueAmount };
}

/**
 * Project the original getSalesReport response without exposing an endpoint.
 * `settlementsByInvoice` comes from the separately authorized M06/M08
 * Customer settlement read path, not from the HTTP request.
 */
export function projectSalesReport(
  snapshot: unknown,
  filters: unknown,
  today: unknown,
): SalesReportResult {
  if (!plain(snapshot)) {
    throw new TypeError('Missing trusted Sales Report snapshot');
  }
  const allSales = rows(snapshot, 'allSales');
  const returnItems = rows(snapshot, 'salesReturnItems');
  const settlements = field(snapshot, 'settlementsByInvoice');
  if (
    !plain(settlements) ||
    Object.values(Object.getOwnPropertyDescriptors(settlements)).some(
      (d) => !Object.hasOwn(d, 'value'),
    )
  ) {
    throw new TypeError('Trusted Sales Report settlement map is required');
  }

  const range = normalizeReportRange(filters, today);
  const counts = new Map<string, number>();
  const selected: SourceRow[] = [];
  for (const sale of allSales) {
    const invoiceId = String(field(sale, 'Invoice ID') || '').trim();
    if (invoiceId) counts.set(invoiceId, (counts.get(invoiceId) || 0) + 1);
    const day = dateOnly(field(sale, 'Date'));
    if (!isDeleted(sale) && dateInReportRange(day, range)) {
      selected.push(sale);
    }
  }
  const selectedIds = new Set(
    selected.map((s) => String(field(s, 'Invoice ID') || '').trim()).filter(Boolean),
  );
  const duplicates = [...counts]
    .filter(([id, n]) => selectedIds.has(id) && n > 1)
    .map(([id]) => id)
    .sort();
  if (duplicates.length) {
    throw new Error('Sales report: Duplicate invoice ID detected: ' + duplicates.join(', '));
  }

  const invoiceById = new Map<string, SourceRow>();
  for (const sale of selected) {
    invoiceById.set(String(field(sale, 'Invoice ID')), sale);
  }
  const returnedByInvoice = new Map<string, number>();
  for (const item of returnItems) {
    const id = String(field(item, 'Invoice ID'));
    const parent = invoiceById.get(id);
    if (!parent) continue;
    const raw = amount(field(item, 'Line Total'), 'return line');
    let economic = raw;
    if (field(item, 'Pricing Basis') !== 'NetAfterInvoiceDiscount') {
      const subtotal = amount(field(parent, 'Subtotal'), 'subtotal');
      const deliveryCharge = amount(field(parent, 'Delivery Charge'), 'delivery charge');
      const total = Math.max(0, amount(field(parent, 'Grand Total'), 'grand total') - deliveryCharge);
      economic = raw * (subtotal > 0 ? total / subtotal : 1);
    }
    returnedByInvoice.set(id, roundMoney((returnedByInvoice.get(id) || 0) + economic));
  }

  let grossSales = 0;
  let discount = 0;
  let returned = 0;
  let paid = 0;
  let due = 0;
  let deliveryCharges = 0;
  const byDay: Record<string, SalesReportByDayRow> = Object.create(null);
  const byPaymentType: Record<string, SalesReportGroupRow> = Object.create(null);
  const byCustomer: Record<string, SalesReportGroupRow> = Object.create(null);
  for (const sale of selected) {
    const id = String(field(sale, 'Invoice ID'));
    const day = dateOnly(field(sale, 'Date'));
    const deliveryCharge = amount(field(sale, 'Delivery Charge'), 'delivery charge');
    const gross = Math.max(0, amount(field(sale, 'Grand Total'), 'grand total') - deliveryCharge);
    const ret = returnedByInvoice.get(id) || 0;
    const net = gross - ret;

    grossSales = roundMoney(grossSales + gross);
    deliveryCharges = roundMoney(deliveryCharges + deliveryCharge);
    discount = roundMoney(discount + amount(field(sale, 'Discount'), 'discount'));
    returned = roundMoney(returned + ret);

    let paidAmount = amount(field(sale, 'Paid Amount'), 'paid');
    let dueAmount = amount(field(sale, 'Due Amount'), 'due');
    const customerId = String(field(sale, 'Customer ID') || '');
    if (customerId && dueAmount > 0.004) {
      const settled = settlement(settlements, sale);
      // Actual later Payment money only: exclude non-cash returns / credits.
      paidAmount = roundMoney(paidAmount + settled.paidLater);
      dueAmount = settled.dueAmount;
    }
    paid = roundMoney(paid + paidAmount);
    due = roundMoney(due + dueAmount);

    if (!byDay[day]) byDay[day] = { label: day, invoices: 0, gross: 0, returned: 0, net: 0 };
    byDay[day].invoices++;
    byDay[day].gross = roundMoney(byDay[day].gross + gross);
    byDay[day].returned = roundMoney(byDay[day].returned + ret);
    byDay[day].net = roundMoney(byDay[day].net + net);

    const paymentType = field(sale, 'Payment Type') || 'Unknown';
    const paymentTypeKey = String(paymentType);
    if (!byPaymentType[paymentTypeKey]) {
      byPaymentType[paymentTypeKey] = { label: paymentType, invoices: 0, gross: 0, net: 0 };
    }
    byPaymentType[paymentTypeKey].invoices++;
    byPaymentType[paymentTypeKey].gross = roundMoney(byPaymentType[paymentTypeKey].gross + gross);
    byPaymentType[paymentTypeKey].net = roundMoney(byPaymentType[paymentTypeKey].net + net);

    const customerName = field(sale, 'Customer Name') || 'Walk-in Customer';
    const customerNameKey = String(customerName);
    if (!byCustomer[customerNameKey]) {
      byCustomer[customerNameKey] = { label: customerName, invoices: 0, gross: 0, net: 0 };
    }
    byCustomer[customerNameKey].invoices++;
    byCustomer[customerNameKey].gross = roundMoney(byCustomer[customerNameKey].gross + gross);
    byCustomer[customerNameKey].net = roundMoney(byCustomer[customerNameKey].net + net);
  }
  return {
    range,
    totals: {
      invoices: selected.length,
      grossSales,
      discount,
      returned,
      netSales: roundMoney(grossSales - returned),
      paid,
      due,
      ...(deliveryCharges > 0 ? { deliveryCharges } : {}),
    },
    byDay: Object.keys(byDay)
      .sort()
      .map((label) => byDay[label]),
    byPaymentType: sortedByDesc(byPaymentType, 'net'),
    topCustomers: sortedByDesc(byCustomer, 'net').slice(0, 15),
  };
}
