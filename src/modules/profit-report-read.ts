/**
 * M09 internal Profit Report projection from the frozen SherERP Reports.gs.
 *
 * The future caller MUST authenticate, enforce reports:view, and supply
 * original source-shaped rows with approved M05/M07/M08 provenance.
 * Net-of-return SALE_ITEM_LOTS.Quantity is already final COGS evidence;
 * neither restores nor subtracts returned cost again. Settlement discounts
 * must come from a separately reconciled Customer/Supplier ledger reader.
 *
 * No SQL, D1, RPC registry, mutation, cache or alternate FIFO planner.
 */
import {
  normalizeReportRange,
  dateInReportRange,
  reportDefaultRange,
  type ReportDateRange,
} from './report-date-range.ts';

type SourceRow = Record<string, unknown>;

export interface ProfitReportProductRow {
  readonly productId: unknown;
  label: unknown;
  qtySold: number;
  qtyReturned: number;
  revenue: number;
  cost: number;
  profit: number;
}

export interface ProfitReportExpenseCategoryRow {
  readonly label: unknown;
  entries: number;
  amount: number;
}

export interface ProfitReportMissingSampleRow {
  readonly invoiceId: unknown;
  readonly date: string;
  readonly grandTotal: number;
}

export interface ProfitReportResult {
  readonly range: ReportDateRange;
  readonly totals: {
    readonly invoices: number;
    readonly grossSales: number;
    readonly discount: number;
    readonly returned: number;
    readonly netRevenue: number;
    readonly cogs: number;
    readonly grossProfit: number;
    readonly grossMarginPercent: number;
    readonly expenses: number;
    readonly otherIncome?: number;
    readonly customerSettlementDiscount: number;
    readonly supplierSettlementDiscountReceived: number;
    readonly settlementDiscountNetImpact: number;
    readonly netProfit: number;
    readonly netMarginPercent: number;
    readonly warrantyReplacementCogs?: number;
    readonly deliveryCharges?: number;
  };
  readonly coverage: {
    readonly invoicesInRange: number;
    readonly invoicesWithLotData: number;
    readonly invoicesMissingLotData: number;
    readonly missingSample: ProfitReportMissingSampleRow[];
  };
  readonly byProduct: ProfitReportProductRow[];
  readonly expenseByCategory: ProfitReportExpenseCategoryRow[];
  topProducts: ProfitReportProductRow[];
  lossMakers: ProfitReportProductRow[];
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

function own(row: SourceRow, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(row, key);
  if (property && !Object.hasOwn(property, 'value')) {
    throw new TypeError('Untrusted Profit Report accessor ' + key);
  }
  return property?.value;
}

function loaded(snapshot: SourceRow, key: string): SourceRow[] {
  const value = own(snapshot, key);
  if (!Array.isArray(value)) {
    throw new TypeError('Trusted Profit Report snapshot requires ' + key + ' array');
  }
  for (const row of value) {
    if (
      !plain(row) ||
      Object.values(Object.getOwnPropertyDescriptors(row)).some((d) => !Object.hasOwn(d, 'value'))
    ) {
      throw new TypeError('Invalid trusted Profit Report row in ' + key);
    }
  }
  return value as SourceRow[];
}

function checkedNumber(value: unknown, context: string): number {
  if (
    value !== null &&
    value !== undefined &&
    !['string', 'number', 'boolean'].includes(typeof value)
  ) {
    throw new TypeError('Invalid trusted Profit Report ' + context + ' amount');
  }
  const n = Number(value);
  if (!Number.isFinite(n) && !Number.isNaN(n)) {
    throw new TypeError('Expected finite Profit Report ' + context + ' amount');
  }
  return n || 0;
}

function checkedDate(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value !== 'string') {
    throw new TypeError('Invalid canonical Profit Report date');
  }
  reportDefaultRange(value);
  return value;
}

/** Frozen DeleteEngine.gs::isDeleted_: original source activeRows_ predicate. */
function isDeleted(row: SourceRow): boolean {
  const value = own(row, 'Is Deleted');
  return value === true || String(value || '').toUpperCase() === 'TRUE';
}

function sortedByDesc<T, K extends keyof T>(map: Map<string, T>, field: K): T[] {
  return [...map.values()].sort((a, b) => (Number(b[field]) || 0) - (Number(a[field]) || 0));
}

const round = (value: number): number =>
  Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

function moneyFields(rows: readonly SourceRow[], fields: readonly string[]): void {
  for (const row of rows) {
    for (const name of fields) checkedNumber(own(row, name), name);
  }
}

function settlement(snapshot: SourceRow): {
  readonly customerDiscountGiven: number;
  readonly supplierDiscountReceived: number;
  readonly netProfitImpact: number;
} {
  const s = own(snapshot, 'settlementDiscount');
  if (!plain(s)) {
    throw new TypeError('Missing trusted Profit Report settlement discount summary');
  }
  const customer = own(s, 'customerDiscountGiven');
  const supplier = own(s, 'supplierDiscountReceived');
  const impact = own(s, 'netProfitImpact');
  if (
    typeof customer !== 'number' ||
    !Number.isFinite(customer) ||
    typeof supplier !== 'number' ||
    !Number.isFinite(supplier) ||
    typeof impact !== 'number' ||
    !Number.isFinite(impact)
  ) {
    throw new TypeError('Trusted Profit Report settlement discount amounts must be finite');
  }
  if (round(supplier - customer) !== impact) {
    throw new TypeError('Unreconciled Profit Report settlement discount net impact');
  }
  return {
    customerDiscountGiven: customer,
    supplierDiscountReceived: supplier,
    netProfitImpact: impact,
  };
}

function mapIncrement(
  root: Map<string, Map<string, number>>,
  invoiceId: unknown,
  productId: unknown,
  quantity: unknown,
): void {
  const id = String(invoiceId);
  const product = String(productId);
  let row = root.get(id);
  if (!row) {
    row = new Map<string, number>();
    root.set(id, row);
  }
  row.set(product, (row.get(product) || 0) + checkedNumber(quantity, 'quantity'));
}

function duplicateInvoiceIds(
  allSales: readonly SourceRow[],
  selected: readonly SourceRow[],
): string[] {
  const counts = new Map<string, number>();
  const chosen = new Set<string>();
  for (const sale of allSales) {
    const id = String(own(sale, 'Invoice ID') || '').trim();
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  for (const sale of selected) {
    const id = String(own(sale, 'Invoice ID') || '').trim();
    if (id) chosen.add(id);
  }
  return [...counts]
    .filter(([id, n]) => n > 1 && chosen.has(id))
    .map(([id]) => id)
    .sort();
}

/**
 * Exact getProfitReport response, including legacy coverage field names.
 * Inputs are data from already-authorized source-shaped readers, not HTTP.
 */
export function projectProfitReport(
  snapshot: unknown,
  filters: unknown,
  today: unknown,
): ProfitReportResult {
  if (!plain(snapshot)) {
    throw new TypeError('Missing trusted Profit Report snapshot');
  }
  const allSales = loaded(snapshot, 'allSales');
  const saleItems = loaded(snapshot, 'saleItems');
  const saleReturnItems = loaded(snapshot, 'saleReturnItems');
  const lotConsumptions = loaded(snapshot, 'lotConsumptions');
  const vendorSourcing = loaded(snapshot, 'vendorSourcing');
  const expensesRows = loaded(snapshot, 'expenses');
  const saleBundleComponents = loaded(snapshot, 'saleBundleComponents');
  const rawWarrantyReplacements = own(snapshot, 'warrantyReplacements');
  const warrantyReplacements =
    rawWarrantyReplacements === undefined || rawWarrantyReplacements === null
      ? []
      : loaded(snapshot, 'warrantyReplacements');
  const rawBankBook = own(snapshot, 'bankBook');
  const bankBookRows =
    rawBankBook === undefined || rawBankBook === null
      ? []
      : loaded(snapshot, 'bankBook');
  const discount = settlement(snapshot);
  const range = normalizeReportRange(filters, today);

  // All supplied source rows must be loaded, canonical and finite even if
  // some lie outside this period. No Proxy/getter/Promise is consulted.
  moneyFields(allSales, ['Subtotal', 'Grand Total', 'Discount', 'Delivery Charge']);
  moneyFields(saleItems, ['Quantity', 'Unit Price', 'Line Total']);
  moneyFields(saleReturnItems, ['Return Quantity', 'Line Total']);
  moneyFields(lotConsumptions, ['Quantity', 'Unit Cost']);
  moneyFields(vendorSourcing, ['Quantity', 'Unit Cost', 'Total Cost']);
  moneyFields(expensesRows, ['Amount']);
  moneyFields(saleBundleComponents, ['Quantity Per Set']);
  if (warrantyReplacements.length > 0) {
    moneyFields(warrantyReplacements, ['COGS']);
    for (const w of warrantyReplacements) checkedDate(own(w, 'Date'));
  }
  if (bankBookRows.length > 0) {
    moneyFields(bankBookRows, ['Debit', 'Credit']);
    for (const b of bankBookRows) checkedDate(own(b, 'Date'));
  }
  for (const sale of allSales) checkedDate(own(sale, 'Date'));
  for (const expense of expensesRows) checkedDate(own(expense, 'Date'));

  const sales = allSales.filter(
    (sale) => !isDeleted(sale) && dateInReportRange(checkedDate(own(sale, 'Date')), range),
  );
  const duplicates = duplicateInvoiceIds(allSales, sales);
  if (duplicates.length) {
    throw new Error(
      'Profit report: Duplicate invoice ID detected: ' +
        duplicates.join(', ') +
        '. Repair duplicate Sales invoice IDs before using invoice-linked accounting reports.',
    );
  }

  const factorByInvoice = new Map<string, number>();
  const saleByInvoice = new Map<string, SourceRow>();
  const inScope = new Set<string>();
  let grossSales = 0;
  let discountTotal = 0;
  let deliveryChargesTotal = 0;
  for (const sale of sales) {
    const id = String(own(sale, 'Invoice ID'));
    const subtotal = checkedNumber(own(sale, 'Subtotal'), 'subtotal');
    const deliveryCharge = checkedNumber(own(sale, 'Delivery Charge'), 'delivery charge');
    const grand = Math.max(0, checkedNumber(own(sale, 'Grand Total'), 'grand total') - deliveryCharge);
    factorByInvoice.set(id, subtotal > 0 ? grand / subtotal : 1);
    saleByInvoice.set(id, sale);
    inScope.add(id);
    grossSales += grand;
    deliveryChargesTotal += deliveryCharge;
    discountTotal += checkedNumber(own(sale, 'Discount'), 'discount');
  }
  const byProduct = new Map<string, ProfitReportProductRow>();
  const netQtyByInvoiceProduct = new Map<string, Map<string, number>>();
  const costQtyByInvoiceProduct = new Map<string, Map<string, number>>();
  function bucket(pid: unknown, name: unknown): ProfitReportProductRow {
    const key = String(pid);
    let b = byProduct.get(key);
    if (!b) {
      b = {
        productId: pid,
        label: name || pid,
        qtySold: 0,
        qtyReturned: 0,
        revenue: 0,
        cost: 0,
        profit: 0,
      };
      byProduct.set(key, b);
    }
    if (name && b.label === pid) b.label = name;
    return b;
  }
  for (const item of saleItems) {
    const id = String(own(item, 'Invoice ID'));
    if (!inScope.has(id)) continue;
    const productId = own(item, 'Product ID');
    const b = bucket(productId, own(item, 'Product Name'));
    const qty = checkedNumber(own(item, 'Quantity'), 'sale item quantity');
    b.qtySold += qty;
    mapIncrement(netQtyByInvoiceProduct, id, productId, qty);
    const raw = own(item, 'Line Total');
    const rawNum = checkedNumber(raw, 'sale line total');
    const usable =
      raw !== '' &&
      raw !== null &&
      raw !== undefined &&
      !Number.isNaN(Number(raw)) &&
      Number.isFinite(Number(raw)) &&
      Number(raw) >= 0;
    const grossLine = usable ? rawNum : qty * checkedNumber(own(item, 'Unit Price'), 'unit price');
    b.revenue += grossLine * (factorByInvoice.get(id) ?? 1);
  }

  let returnedTotal = 0;
  for (const item of saleReturnItems) {
    const id = String(own(item, 'Invoice ID'));
    if (!inScope.has(id)) continue;
    const productId = own(item, 'Product ID');
    const b = bucket(productId, own(item, 'Product Name'));
    const parent = saleByInvoice.get(id)!;
    const raw = checkedNumber(own(item, 'Line Total'), 'return line total');
    const subtotal = checkedNumber(own(parent, 'Subtotal'), 'parent subtotal');
    const parentDelivery = checkedNumber(own(parent, 'Delivery Charge'), 'parent delivery charge');
    const grand = Math.max(0, checkedNumber(own(parent, 'Grand Total'), 'parent total') - parentDelivery);
    const scaled =
      own(item, 'Pricing Basis') === 'NetAfterInvoiceDiscount'
        ? raw
        : raw * (subtotal > 0 ? grand / subtotal : 1);
    const quantity = checkedNumber(own(item, 'Return Quantity'), 'returned quantity');
    b.qtyReturned += quantity;
    mapIncrement(netQtyByInvoiceProduct, id, productId, -quantity);
    b.revenue -= scaled;
    returnedTotal += scaled;
  }

  let cogs = 0;
  for (const lot of lotConsumptions) {
    const id = String(own(lot, 'Invoice ID'));
    if (!inScope.has(id)) continue;
    const quantity = checkedNumber(own(lot, 'Quantity'), 'net consumed lot quantity');
    const lineCost = quantity * checkedNumber(own(lot, 'Unit Cost'), 'lot unit cost');
    cogs += lineCost;
    bucket(own(lot, 'Source Sale Product ID') || own(lot, 'Product ID'), '').cost += lineCost;
    mapIncrement(costQtyByInvoiceProduct, id, own(lot, 'Product ID'), quantity);
  }
  for (const vendor of vendorSourcing) {
    if (isDeleted(vendor)) continue;
    const id = String(own(vendor, 'Invoice ID'));
    if (!inScope.has(id)) continue;
    const qty = checkedNumber(own(vendor, 'Quantity'), 'vendor quantity');
    const raw = own(vendor, 'Total Cost');
    const usable =
      raw !== '' &&
      raw !== null &&
      raw !== undefined &&
      !Number.isNaN(Number(raw)) &&
      Number.isFinite(Number(raw)) &&
      Number(raw) >= 0;
    const lineCost = usable
      ? checkedNumber(raw, 'vendor total cost')
      : qty * checkedNumber(own(vendor, 'Unit Cost'), 'vendor unit cost');
    cogs += lineCost;
    bucket(own(vendor, 'Product ID'), own(vendor, 'Product Name')).cost += lineCost;
    mapIncrement(costQtyByInvoiceProduct, id, own(vendor, 'Product ID'), qty);
  }
  let warrantyReplacementCogs = 0;
  for (const w of warrantyReplacements) {
    if (isDeleted(w)) continue;
    if (!dateInReportRange(checkedDate(own(w, 'Date')), range)) continue;
    const wCogs = checkedNumber(own(w, 'COGS'), 'warranty replacement cogs');
    if (wCogs <= 0) continue;
    warrantyReplacementCogs += wCogs;
    cogs += wCogs;
    const pid = own(w, 'Product ID');
    if (pid) bucket(pid, own(w, 'Product Name') || '').cost += wCogs;
  }
  for (const b of byProduct.values()) b.profit = b.revenue - b.cost;

  let expenses = 0;
  const expenseByCategory = new Map<string, ProfitReportExpenseCategoryRow>();
  for (const e of expensesRows) {
    if (isDeleted(e)) continue;
    if (own(e, 'Status') === 'Cancelled') continue;
    if (!dateInReportRange(checkedDate(own(e, 'Date')), range)) continue;
    const amount = checkedNumber(own(e, 'Amount'), 'expense');
    expenses += amount;
    const category = own(e, 'Category Name') || 'Uncategorized';
    const key = String(category);
    if (!expenseByCategory.has(key)) {
      expenseByCategory.set(key, { label: category, entries: 0, amount: 0 });
    }
    const b = expenseByCategory.get(key)!;
    b.entries++;
    b.amount += amount;
  }

  // Wave 1 P&L Bank Book Parity:
  // - Non-reversed 'Bank Charge' counts as Expense (category 'Bank Charges').
  // - Non-reversed 'Interest Received' counts as Other Income.
  // - Cash Deposit, Cash Withdrawal, Transfers, Opening Balance / Adjustment & reversed entries have 0 P&L impact.
  let otherIncome = 0;
  for (const bRow of bankBookRows) {
    if (isDeleted(bRow)) continue;
    const rev = own(bRow, 'Reversed');
    if (rev === true || rev === 1 || rev === 'true') continue;
    if (!dateInReportRange(checkedDate(own(bRow, 'Date')), range)) continue;
    const entryType = String(own(bRow, 'Type') ?? '').trim();
    if (entryType === 'Bank Charge') {
      const charge = checkedNumber(own(bRow, 'Debit'), 'bank charge');
      if (charge > 0) {
        expenses += charge;
        const key = 'Bank Charges';
        if (!expenseByCategory.has(key)) {
          expenseByCategory.set(key, { label: key, entries: 0, amount: 0 });
        }
        const bucketRow = expenseByCategory.get(key)!;
        bucketRow.entries++;
        bucketRow.amount += charge;
      }
    } else if (entryType === 'Interest Received') {
      const income = checkedNumber(own(bRow, 'Credit'), 'bank interest received');
      if (income > 0) otherIncome += income;
    }
  }

  const netRevenue = grossSales - returnedTotal;
  const grossProfit = netRevenue - cogs;
  const netProfit = round(grossProfit - expenses + otherIncome + discount.netProfitImpact);

  // Source-saved bundle recipes replace only the coverage quantities.
  // Physical components are NOT an alternate revenue or cost journal.
  for (const component of saleBundleComponents) {
    const id = String(own(component, 'Invoice ID'));
    if (!inScope.has(id)) continue;
    const net = netQtyByInvoiceProduct.get(id);
    const bundleId = String(own(component, 'Bundle Product ID'));
    if (!net || !net.has(bundleId)) continue;
    const sets = checkedNumber(net.get(bundleId), 'net bundle sets');
    const demand = sets * checkedNumber(own(component, 'Quantity Per Set'), 'bundle quantity per set');
    mapIncrement(netQtyByInvoiceProduct, id, own(component, 'Component Product ID'), demand);
  }
  for (const component of saleBundleComponents) {
    const id = String(own(component, 'Invoice ID'));
    const net = netQtyByInvoiceProduct.get(id);
    if (net) net.delete(String(own(component, 'Bundle Product ID')));
  }

  const missing = sales.filter((sale) => {
    const id = String(own(sale, 'Invoice ID'));
    const required = netQtyByInvoiceProduct.get(id);
    if (!required || !required.size) return true;
    return [...required].some(([pid, quantity]) => {
      const netQty = Math.max(0, checkedNumber(quantity, 'required net quantity'));
      const coveredQty = checkedNumber(
        costQtyByInvoiceProduct.get(id)?.get(pid),
        'covered net quantity',
      );
      return coveredQty + 0.0000001 < netQty;
    });
  });
  const products = sortedByDesc(byProduct, 'profit');
  const result: ProfitReportResult = {
    range,
    totals: {
      invoices: sales.length,
      grossSales,
      discount: discountTotal,
      returned: returnedTotal,
      netRevenue,
      cogs,
      grossProfit,
      grossMarginPercent: netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0,
      expenses,
      ...(otherIncome > 0 ? { otherIncome: round(otherIncome) } : {}),
      customerSettlementDiscount: discount.customerDiscountGiven,
      supplierSettlementDiscountReceived: discount.supplierDiscountReceived,
      settlementDiscountNetImpact: discount.netProfitImpact,
      netProfit,
      netMarginPercent: netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0,
      ...(warrantyReplacementCogs > 0 ? { warrantyReplacementCogs: round(warrantyReplacementCogs) } : {}),
      ...(deliveryChargesTotal > 0 ? { deliveryCharges: round(deliveryChargesTotal) } : {}),
    },
    coverage: {
      invoicesInRange: sales.length,
      invoicesWithLotData: sales.length - missing.length,
      invoicesMissingLotData: missing.length,
      missingSample: missing.slice(0, 10).map((sale) => ({
        invoiceId: own(sale, 'Invoice ID'),
        date: checkedDate(own(sale, 'Date')),
        grandTotal: checkedNumber(own(sale, 'Grand Total'), 'grand total'),
      })),
    },
    byProduct: products,
    expenseByCategory: sortedByDesc(expenseByCategory, 'amount'),
    topProducts: [],
    lossMakers: [],
  };
  result.topProducts = result.byProduct.slice(0, 15);
  result.lossMakers = result.byProduct.filter((p) => p.profit < 0).slice(0, 10);
  return result;
}
