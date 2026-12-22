/**
 * M06 MVP — SOURCE-SHAPED POS V2 -> nonposting, one-SKU M06 test intent.
 *
 * No privileged identity may come from this payload. Context MUST be built
 * from the current server-side Owner auth/Shop binding and a stable, trusted
 * checkout operation and invoice ID. This pure converter does NOT guarantee
 * stock, FIFO, unit revision, price authority, Cash Session or idempotency.
 * Do NOT import from any public/production Worker until the M03 single-writer
 * posting and M04 authorization gates are independently approved.
 */
import { normalizeSalePayments_, salePaymentPaisa_ } from './sale-payments.js';

export interface NormalizedMvpPosPayment {
  readonly id: string;
  readonly method: string;
  readonly amount: string;
  readonly accountId: string;
}

export interface NormalizedMvpPosSaleIntent {
  readonly tenantId: string;
  readonly actorId: string;
  readonly invoiceId: string;
  readonly operationId: string;
  readonly sku: string;
  readonly units: number;
  readonly unitPrice: string;
  readonly discount: string;
  readonly customerId: string;
  readonly payments: readonly NormalizedMvpPosPayment[];
}

type PlainObject = Record<string, unknown>;

const CONTEXT_FIELDS = ['tenantId', 'actorId', 'operationId', 'invoiceId'] as const;
const SOURCE_FIELDS = [
  'customerId',
  'customerName',
  'customerPhone',
  'customerFatherName',
  'customerRelationType',
  'customerAddress',
  'items',
  'discount',
] as const;
const SINGLE_FIELDS = [
  ...SOURCE_FIELDS,
  'paymentType',
  'paidAmount',
  'paymentMethod',
  'bankAccountId',
] as const;
const SPLIT_FIELDS = [...SOURCE_FIELDS, 'payments'] as const;
const ITEM_FIELDS = [
  'productId',
  'name',
  'qty',
  'unitPrice',
  'priceMode',
  'shortageResolution',
  'productType',
  'bundleRevision',
] as const;
const PAYMENT_FIELDS = ['id', 'method', 'amount', 'accountId'] as const;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const OP_ID = /^[A-Za-z0-9_-]{12,100}$/;
const MONEY = /^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,2})?$/;
const MAX_PAISA = 1_000_000_000;
const METHODS = new Set(['Cash', 'Bank', 'Mobile Banking']);

function plain(
  input: unknown,
  allowed: readonly string[],
  { required = allowed }: { readonly required?: readonly string[] } = {},
): asserts input is PlainObject {
  if (
    input === null ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  ) {
    throw new TypeError('Expected plain source record');
  }
  const seen = new Set<string>();
  for (const key of Reflect.ownKeys(input)) {
    const desc = Object.getOwnPropertyDescriptor(input, key);
    if (
      typeof key !== 'string' ||
      !allowed.includes(key) ||
      !desc?.enumerable ||
      !Object.hasOwn(desc, 'value')
    ) {
      throw new TypeError('Unexpected source field or accessor');
    }
    seen.add(key);
  }
  if (required.some((key) => !seen.has(key))) {
    throw new TypeError('Missing required source field');
  }
}

function money(value: unknown, label: string): number {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new TypeError('Canonical ' + label + ' money required');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError('Canonical ' + label + ' money required');
  }
  const raw = String(value);
  if (!MONEY.test(raw)) {
    throw new TypeError('Canonical ' + label + ' money requires at most two decimals');
  }
  const cents = salePaymentPaisa_(raw, label, false);
  if (cents > MAX_PAISA) throw new RangeError(label + ' money exceeds MVP limit');
  return cents;
}

const fixed = (cents: number): string =>
  String(Math.floor(cents / 100)) + '.' + String(cents % 100).padStart(2, '0');

function trustedContext(context: unknown): {
  readonly tenantId: string;
  readonly actorId: string;
  readonly invoiceId: string;
  readonly operationId: string;
} {
  plain(context, CONTEXT_FIELDS);
  const { tenantId, actorId, invoiceId, operationId } = context;
  if (
    typeof tenantId !== 'string' ||
    !ID.test(tenantId) ||
    typeof actorId !== 'string' ||
    !ID.test(actorId) ||
    typeof invoiceId !== 'string' ||
    !ID.test(invoiceId) ||
    typeof operationId !== 'string' ||
    !OP_ID.test(operationId)
  ) {
    throw new TypeError('Invalid trusted Shop/actor/operation context');
  }
  return { tenantId, actorId, invoiceId, operationId };
}

function trustedAccounts(accountRows: unknown): PlainObject[] {
  if (!Array.isArray(accountRows) || accountRows.length > 100) {
    throw new TypeError('Current trusted payment account list required');
  }
  const ids = new Set<string>();
  for (const row of accountRows) {
    plain(row, ['Bank Account ID', 'Account Name', 'Account Type', 'Status', 'Is Deleted'], {
      required: ['Bank Account ID', 'Account Type', 'Status'],
    });
    const id = row['Bank Account ID'];
    const accountType = row['Account Type'];
    const status = row.Status;
    const isDeleted = row['Is Deleted'];
    if (
      typeof id !== 'string' ||
      !ID.test(id) ||
      ids.has(id) ||
      typeof accountType !== 'string' ||
      !METHODS.has(accountType) ||
      accountType === 'Cash' ||
      typeof status !== 'string' ||
      !['Active', 'Inactive'].includes(status) ||
      (isDeleted !== undefined && (typeof isDeleted !== 'string' || !['TRUE', 'FALSE'].includes(isDeleted)))
    ) {
      throw new TypeError('Invalid or duplicate trusted payment account');
    }
    ids.add(id);
  }
  return accountRows as PlainObject[];
}

/**
 * The original POS default is auto price + 'negative' shortage even for a
 * completely in-stock product. Never interpret that label as permission to
 * oversell. A trusted tuple must come from CURRENT server-side Product/FIFO
 * revision and owned-stock evidence, not from the client checkout payload.
 * The final D1 posting write must recheck both stock and pricing atomically.
 */
function checkTrustedSaleLine(
  trustedProduct: unknown,
  line: { readonly productId: string; readonly qty: number; readonly priceMode: string },
  unitPrice: number,
  subtotal: number,
): void {
  if (trustedProduct === undefined || trustedProduct === null) {
    throw new TypeError('Trusted current product price/stock required');
  }
  plain(trustedProduct, [
    'productId',
    'effectiveUnitPrice',
    'effectiveLineTotal',
    'availableUnits',
  ]);
  if (
    typeof trustedProduct.productId !== 'string' ||
    trustedProduct.productId !== line.productId ||
    typeof trustedProduct.availableUnits !== 'number' ||
    !Number.isSafeInteger(trustedProduct.availableUnits) ||
    trustedProduct.availableUnits < 0 ||
    trustedProduct.availableUnits < line.qty
  ) {
    throw new TypeError('Trusted current product stock is unavailable or insufficient');
  }
  if (
    typeof trustedProduct.effectiveUnitPrice !== 'string' ||
    typeof trustedProduct.effectiveLineTotal !== 'string'
  ) {
    throw new TypeError('Trusted current product price and FIFO total required');
  }
  const serverPrice = money(trustedProduct.effectiveUnitPrice, 'trusted price');
  const serverTotal = money(trustedProduct.effectiveLineTotal, 'trusted FIFO line total');
  if (line.priceMode === 'auto' && (unitPrice !== serverPrice || subtotal !== serverTotal)) {
    throw new TypeError('Trusted current FIFO price or line total mismatch');
  }
}

function sourceLine(
  items: unknown,
  trustedProduct: unknown,
): { readonly sku: string; readonly units: number; readonly unitPrice: number; readonly subtotal: number } {
  if (!Array.isArray(items) || items.length !== 1) {
    throw new TypeError('Unsupported MVP sale: single standard product only');
  }
  const line: unknown = items[0];
  plain(line, ITEM_FIELDS);
  if (
    line.productType !== 'Standard' ||
    line.bundleRevision !== 0 ||
    (line.priceMode !== 'manual' && line.priceMode !== 'auto') ||
    (line.shortageResolution !== 'own' && line.shortageResolution !== 'negative')
  ) {
    throw new TypeError('Unsupported product type, price mode or source shortage mode');
  }
  if (
    typeof line.productId !== 'string' ||
    !ID.test(line.productId) ||
    typeof line.name !== 'string' ||
    line.name.length > 180 ||
    typeof line.qty !== 'number' ||
    !Number.isSafeInteger(line.qty) ||
    line.qty < 1 ||
    line.qty > 1_000_000
  ) {
    throw new TypeError('Invalid standard product identity or quantity');
  }
  const unitPrice = money(line.unitPrice, 'unit price');
  const subtotal = unitPrice * line.qty;
  if (!Number.isSafeInteger(subtotal) || subtotal > MAX_PAISA) {
    throw new RangeError('MVP sale subtotal exceeds supported money limit');
  }
  if (
    line.priceMode === 'auto' ||
    line.shortageResolution === 'negative' ||
    trustedProduct !== undefined
  ) {
    checkTrustedSaleLine(
      trustedProduct,
      { productId: line.productId, qty: line.qty, priceMode: line.priceMode },
      unitPrice,
      subtotal,
    );
  }
  return { sku: line.productId, units: line.qty, unitPrice, subtotal };
}

function checkSourceIdentity(payload: PlainObject): string {
  for (const key of [
    'customerId',
    'customerName',
    'customerPhone',
    'customerFatherName',
    'customerRelationType',
    'customerAddress',
  ]) {
    const val = payload[key];
    if (typeof val !== 'string' || val.length > 250 || /[\u0000-\u001f\u007f]/.test(val)) {
      throw new TypeError('Invalid source customer field');
    }
  }
  const customerId = payload.customerId as string;
  if (customerId && !ID.test(customerId)) {
    throw new TypeError('Invalid source Customer ID');
  }
  return customerId;
}

function splitRows(rows: unknown): NormalizedMvpPosPayment[] {
  if (!Array.isArray(rows) || rows.length > 20) {
    throw new TypeError('Unsupported split-payment row count');
  }
  return rows.map((row) => {
    plain(row, PAYMENT_FIELDS);
    if (
      typeof row.id !== 'string' ||
      !ID.test(row.id) ||
      typeof row.method !== 'string' ||
      !METHODS.has(row.method) ||
      typeof row.accountId !== 'string'
    ) {
      throw new TypeError('Invalid split-payment row identity or method');
    }
    return {
      id: row.id,
      method: row.method,
      amount: fixed(money(row.amount, 'payment')),
      accountId: row.accountId,
    };
  });
}

function singleRows(payload: PlainObject, grand: number): NormalizedMvpPosPayment[] {
  if (
    typeof payload.paymentType !== 'string' ||
    !['Cash', 'Due', 'Partial'].includes(payload.paymentType) ||
    typeof payload.paymentMethod !== 'string' ||
    !METHODS.has(payload.paymentMethod) ||
    typeof payload.bankAccountId !== 'string'
  ) {
    throw new TypeError('Invalid source payment type or method');
  }
  const paid = money(payload.paidAmount, 'paid');
  if (
    (payload.paymentType === 'Cash' && paid !== grand) ||
    (payload.paymentType === 'Due' && paid !== 0) ||
    (payload.paymentType === 'Partial' && (paid <= 0 || paid >= grand))
  ) {
    throw new TypeError('Source payment total and payment type mismatch');
  }
  if (paid === 0) {
    if (payload.bankAccountId) {
      throw new TypeError('Unpaid invoice cannot select a payment account');
    }
    return [];
  }
  const method = payload.paymentMethod;
  if ((method === 'Cash' && payload.bankAccountId) || (method !== 'Cash' && !payload.bankAccountId)) {
    throw new TypeError('Payment account does not match chosen method');
  }
  return [
    {
      id: 'single-payment',
      method,
      amount: fixed(paid),
      accountId: payload.bankAccountId,
    },
  ];
}

/**
 * Translate exactly the one-SKU subset of original POS V2. No DB writes.
 * Fail closed for multiple product lines, draft/update, offers, sourcing and
 * noncanonical money rather than silently changing posted accounting.
 *
 * The existing M06 isolated posting proof also enforces live stock, bank,
 * customer due, Cash Session, replay/hash and child-transaction invariants.
 */
export function normalizeMvpPosV2SaleIntent(
  {
    context,
    payload,
    accountRows,
    trustedProduct,
  }: {
    readonly context?: unknown;
    readonly payload?: unknown;
    readonly accountRows?: unknown;
    readonly trustedProduct?: unknown;
  } = {},
): Readonly<NormalizedMvpPosSaleIntent> {
  const scope = trustedContext(context);
  plain(payload, [...new Set([...SINGLE_FIELDS, ...SPLIT_FIELDS, 'operationId'])], {
    required: SOURCE_FIELDS,
  });
  const hasSplit = Object.hasOwn(payload, 'payments');
  const required = hasSplit ? SPLIT_FIELDS : SINGLE_FIELDS;
  plain(payload, hasSplit ? [...SPLIT_FIELDS, 'operationId'] : [...SINGLE_FIELDS, 'operationId'], {
    required,
  });
  if (Object.hasOwn(payload, 'operationId') && payload.operationId !== scope.operationId) {
    throw new TypeError('Browser operation ID does not match trusted context');
  }
  const { sku, units, unitPrice, subtotal } = sourceLine(payload.items, trustedProduct);
  const discount = money(payload.discount, 'discount');
  if (discount > subtotal) throw new TypeError('Discount exceeds original sale subtotal');
  const grand = subtotal - discount;
  if (grand < 1) throw new TypeError('Zero-value sale needs a separately reviewed contract');
  const customerId = checkSourceIdentity(payload);
  const validAccounts = trustedAccounts(accountRows);
  const rows = hasSplit ? splitRows(payload.payments) : singleRows(payload, grand);
  const allocation = normalizeSalePayments_(fixed(grand), rows, validAccounts);
  const paid = salePaymentPaisa_(allocation.paidAmount, 'Paid amount', false);
  const due = salePaymentPaisa_(allocation.dueAmount, 'Due amount', false);
  if (paid + due !== grand) throw new Error('Nonconserving POS payment');
  if (due > 0 && !customerId) {
    throw new TypeError('Customer is required for an unpaid or partially due sale');
  }
  return Object.freeze({
    ...scope,
    sku,
    units,
    unitPrice: fixed(unitPrice),
    discount: fixed(discount),
    customerId,
    payments: Object.freeze(rows.map((row) => Object.freeze(row))),
  });
}
