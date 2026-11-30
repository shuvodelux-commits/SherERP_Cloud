import { ApiError } from './errors.ts';
import { requestJson, type ApiRequest } from './http.ts';
import type {
  ServerMoneyAccount,
  ServerMoneyAccountStatus,
  ServerMoneyAccountType,
} from './accounts.ts';
import type { PostedMoneyTransfer } from './money-transfer.ts';

export type ServerPaymentStatus = 'POSTED' | 'VOIDED';

export interface CreateMoneyAccountInput {
  readonly name: string;
  readonly type: ServerMoneyAccountType;
  readonly holderName?: string | null;
  readonly reference?: string | null;
  readonly isDrawer?: boolean;
  readonly openingAmountMinor?: number;
  readonly openingDate?: string | null;
}

export interface UpdateMoneyAccountInput {
  readonly expectedVersion: number;
  readonly name?: string;
  readonly holderName?: string | null;
  readonly reference?: string | null;
  readonly isDrawer?: boolean;
  readonly status?: ServerMoneyAccountStatus;
}

export interface DatedListQuery {
  readonly fromDate?: string;
  readonly toDate?: string;
  readonly search?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface ServerMoneyMovementList {
  readonly data: PostedMoneyTransfer[];
  readonly page: { readonly nextCursor: string | null; readonly hasMore: boolean };
}

export interface ServerCustomerPaymentAllocation {
  readonly saleId: string;
  readonly saleNumber: string;
  readonly amountMinor: number;
}

export interface ServerSupplierPaymentAllocation {
  readonly purchaseId: string;
  readonly purchaseNumber: string;
  readonly amountMinor: number;
}

export interface ServerCustomerPayment {
  readonly id: string;
  readonly number: string;
  readonly customerPartyId: string;
  readonly customerName: string;
  readonly accountCode: string;
  readonly accountName: string;
  readonly amountMinor: number;
  readonly settledMinor: number;
  readonly advanceMinor: number;
  readonly businessDate: string;
  readonly note: string | null;
  readonly allocations: ServerCustomerPaymentAllocation[];
  readonly status: ServerPaymentStatus;
  readonly entryMode: string;
  readonly voidReason: string | null;
  readonly version: number;
}

export interface ServerCustomerPaymentList {
  readonly data: ServerCustomerPayment[];
  readonly page: { readonly nextCursor: string | null; readonly hasMore: boolean };
}

export interface ServerSupplierPayment {
  readonly id: string;
  readonly number: string;
  readonly supplierPartyId: string;
  readonly supplierName: string;
  readonly accountCode: string;
  readonly accountName: string;
  readonly amountMinor: number;
  readonly businessDate: string;
  readonly note: string | null;
  readonly allocations: ServerSupplierPaymentAllocation[];
  readonly outstandingAfterMinor: number;
  readonly createdAt: string;
  readonly status: ServerPaymentStatus;
  readonly entryMode: string;
  readonly voidReason: string | null;
  readonly version: number;
}

export interface ServerSupplierPaymentList {
  readonly data: ServerSupplierPayment[];
  readonly page: { readonly nextCursor: string | null; readonly hasMore: boolean };
}

export interface VoidPaymentInput {
  readonly expectedVersion: number;
  readonly reason: string;
}

// --- Permission helpers (aligned with worker/src/domain/permissions.ts & moneyStore.ts) ---

export function canManageMoneyAccounts(permissions: readonly string[]): boolean {
  return permissions.includes('money.account.manage');
}

export function canViewCashAccounts(permissions: readonly string[]): boolean {
  return permissions.includes('cash.account.view') || permissions.includes('money.account.manage');
}

export function canViewBankAccounts(permissions: readonly string[]): boolean {
  return permissions.includes('bank.account.view') || permissions.includes('money.account.manage');
}

export function canViewAnyMoneyAccount(permissions: readonly string[]): boolean {
  return canViewCashAccounts(permissions) || canViewBankAccounts(permissions);
}

export function canViewCashDay(permissions: readonly string[]): boolean {
  return permissions.includes('cash.daily.view');
}

export function canStartCashSession(permissions: readonly string[]): boolean {
  return permissions.includes('cash.session.start');
}

export function canCloseCashSession(permissions: readonly string[]): boolean {
  return permissions.includes('cash.session.close');
}

export function canCreateMoneyMovement(permissions: readonly string[]): boolean {
  return permissions.includes('money.movement.create') && canViewAnyMoneyAccount(permissions);
}

export function canRecordCustomerPayment(permissions: readonly string[]): boolean {
  return (
    permissions.includes('sale.payment.record') &&
    permissions.includes('party.customer.view') &&
    canViewAnyMoneyAccount(permissions)
  );
}

export function canRecordSupplierPayment(permissions: readonly string[]): boolean {
  return (
    permissions.includes('purchase.payment.record') &&
    permissions.includes('party.supplier.view') &&
    canViewAnyMoneyAccount(permissions)
  );
}

export function canViewCustomerPayments(permissions: readonly string[]): boolean {
  return (
    (permissions.includes('sale.payment.record') || permissions.includes('sale.invoice.view')) &&
    canViewAnyMoneyAccount(permissions)
  );
}

export function canViewSupplierPayments(permissions: readonly string[]): boolean {
  return (
    (permissions.includes('purchase.payment.record') || permissions.includes('purchase.bill.view')) &&
    canViewAnyMoneyAccount(permissions)
  );
}

export function hasAnyMoneyAccess(permissions: readonly string[]): boolean {
  return (
    canViewAnyMoneyAccount(permissions) ||
    canViewCashDay(permissions) ||
    canCreateMoneyMovement(permissions) ||
    canRecordCustomerPayment(permissions) ||
    canRecordSupplierPayment(permissions)
  );
}

/** Exact integer poisha formatter using BigInt (no floating-point rounding drift). */
export function formatMinorBdt(minor: number): string {
  if (!Number.isSafeInteger(minor)) return '৳0';
  const negative = minor < 0;
  const magnitude = BigInt(negative ? -minor : minor);
  const whole = magnitude / 100n;
  const frac = (magnitude % 100n).toString().padStart(2, '0');
  const wholeStr = formatSouthAsianInteger(whole.toString());
  return `${negative ? '−' : ''}৳${wholeStr}${frac === '00' ? '' : `.${frac}`}`;
}

function formatSouthAsianInteger(digits: string): string {
  if (digits.length <= 3) return digits;
  const lastThree = digits.slice(-3);
  const rest = digits.slice(0, -3);
  const grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${grouped},${lastThree}`;
}

// --- Strict runtime validators & decoders ---

type Path = ApiRequest['path'];
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT_TYPES: readonly string[] = ['CASH', 'BANK', 'MFS', 'LOAN'];
const ACCOUNT_STATUSES: readonly string[] = ['ACTIVE', 'INACTIVE'];
const PAYMENT_STATUSES: readonly string[] = ['POSTED', 'VOIDED'];

const ACCOUNT_KEYS = [
  'id',
  'name',
  'type',
  'holderName',
  'reference',
  'isDrawer',
  'status',
  'balanceMinor',
  'openingAmountMinor',
  'openingDate',
  'version',
] as const;

const MOVEMENT_KEYS = [
  'id',
  'number',
  'kind',
  'fromAccountCode',
  'fromAccountName',
  'toAccountCode',
  'toAccountName',
  'amountMinor',
  'businessDate',
  'reference',
  'note',
  'createdAt',
] as const;

const CUSTOMER_PAYMENT_KEYS = [
  'id',
  'number',
  'customerPartyId',
  'customerName',
  'accountCode',
  'accountName',
  'amountMinor',
  'settledMinor',
  'advanceMinor',
  'businessDate',
  'note',
  'allocations',
  'status',
  'entryMode',
  'voidReason',
  'version',
] as const;

const SUPPLIER_PAYMENT_KEYS = [
  'id',
  'number',
  'supplierPartyId',
  'supplierName',
  'accountCode',
  'accountName',
  'amountMinor',
  'businessDate',
  'note',
  'allocations',
  'outstandingAfterMinor',
  'createdAt',
  'status',
  'entryMode',
  'voidReason',
  'version',
] as const;

function invalid(message = 'Money response could not be verified'): never {
  throw new ApiError('protocol', message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasExactKeys(v: Record<string, unknown>, required: readonly string[]): boolean {
  return (
    Object.keys(v).length === required.length &&
    required.every((k) => Object.prototype.hasOwnProperty.call(v, k))
  );
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

function isUlid(v: unknown): v is string {
  return typeof v === 'string' && ULID_RE.test(v);
}

function isCalendarDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const parsed = new Date(`${v}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === v;
}

function isNullableString(v: unknown): v is string | null {
  return v === null || typeof v === 'string';
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isPage(v: unknown): v is { nextCursor: string | null; hasMore: boolean } {
  if (!isRecord(v) || !hasExactKeys(v, ['nextCursor', 'hasMore'])) return false;
  if (typeof v.hasMore !== 'boolean') return false;
  if (v.nextCursor !== null && !isUlid(v.nextCursor)) return false;
  if (v.hasMore && v.nextCursor === null) return false;
  if (!v.hasMore && v.nextCursor !== null) return false;
  return true;
}

export function decodeMoneyAccountEnvelope(raw: unknown): ServerMoneyAccount {
  if (!isRecord(raw) || !hasExactKeys(raw, ['data']) || !isRecord(raw.data)) {
    return invalid();
  }
  const d = raw.data;
  if (
    !hasExactKeys(d, ACCOUNT_KEYS) ||
    !isUlid(d.id) ||
    !isNonEmptyString(d.name) ||
    !ACCOUNT_TYPES.includes(String(d.type)) ||
    !isNullableString(d.holderName) ||
    !isNullableString(d.reference) ||
    typeof d.isDrawer !== 'boolean' ||
    !ACCOUNT_STATUSES.includes(String(d.status)) ||
    !isInt(d.balanceMinor) ||
    (d.openingAmountMinor !== null && (!isInt(d.openingAmountMinor) || d.openingAmountMinor < 0)) ||
    (d.openingDate !== null && !isCalendarDate(d.openingDate)) ||
    !isInt(d.version) ||
    d.version < 1
  ) {
    return invalid();
  }
  return d as unknown as ServerMoneyAccount;
}

function isMovement(v: unknown): v is PostedMoneyTransfer {
  if (!isRecord(v) || !hasExactKeys(v, MOVEMENT_KEYS)) return false;
  return (
    isUlid(v.id) &&
    isNonEmptyString(v.number) &&
    v.kind === 'TRANSFER' &&
    isNonEmptyString(v.fromAccountCode) &&
    isNonEmptyString(v.fromAccountName) &&
    isNonEmptyString(v.toAccountCode) &&
    isNonEmptyString(v.toAccountName) &&
    isInt(v.amountMinor) &&
    v.amountMinor > 0 &&
    isCalendarDate(v.businessDate) &&
    isNullableString(v.reference) &&
    isNullableString(v.note) &&
    typeof v.createdAt === 'string' &&
    Number.isFinite(Date.parse(v.createdAt))
  );
}

export function decodeMoneyMovementList(raw: unknown): ServerMoneyMovementList {
  if (!isRecord(raw) || !hasExactKeys(raw, ['data', 'page'])) return invalid();
  if (!Array.isArray(raw.data) || !raw.data.every(isMovement) || !isPage(raw.page)) {
    return invalid();
  }
  return raw as unknown as ServerMoneyMovementList;
}

function isCustomerAllocation(v: unknown): v is ServerCustomerPaymentAllocation {
  if (!isRecord(v) || !hasExactKeys(v, ['saleId', 'saleNumber', 'amountMinor'])) return false;
  return isUlid(v.saleId) && isNonEmptyString(v.saleNumber) && isInt(v.amountMinor) && v.amountMinor > 0;
}

function isSupplierAllocation(v: unknown): v is ServerSupplierPaymentAllocation {
  if (!isRecord(v) || !hasExactKeys(v, ['purchaseId', 'purchaseNumber', 'amountMinor'])) return false;
  return isUlid(v.purchaseId) && isNonEmptyString(v.purchaseNumber) && isInt(v.amountMinor) && v.amountMinor > 0;
}

function isCustomerPayment(v: unknown): v is ServerCustomerPayment {
  if (!isRecord(v) || !hasExactKeys(v, CUSTOMER_PAYMENT_KEYS)) return false;
  return (
    isUlid(v.id) &&
    isNonEmptyString(v.number) &&
    isUlid(v.customerPartyId) &&
    isNonEmptyString(v.customerName) &&
    isNonEmptyString(v.accountCode) &&
    isNonEmptyString(v.accountName) &&
    isInt(v.amountMinor) &&
    v.amountMinor > 0 &&
    isInt(v.settledMinor) &&
    v.settledMinor >= 0 &&
    isInt(v.advanceMinor) &&
    v.advanceMinor >= 0 &&
    v.settledMinor + v.advanceMinor === v.amountMinor &&
    isCalendarDate(v.businessDate) &&
    isNullableString(v.note) &&
    Array.isArray(v.allocations) &&
    v.allocations.every(isCustomerAllocation) &&
    PAYMENT_STATUSES.includes(String(v.status)) &&
    isNonEmptyString(v.entryMode) &&
    isNullableString(v.voidReason) &&
    isInt(v.version) &&
    v.version >= 1
  );
}

export function decodeCustomerPaymentEnvelope(raw: unknown): ServerCustomerPayment {
  if (!isRecord(raw) || !hasExactKeys(raw, ['data']) || !isCustomerPayment(raw.data)) {
    return invalid();
  }
  return raw.data;
}

export function decodeCustomerPaymentList(raw: unknown): ServerCustomerPaymentList {
  if (!isRecord(raw) || !hasExactKeys(raw, ['data', 'page'])) return invalid();
  if (!Array.isArray(raw.data) || !raw.data.every(isCustomerPayment) || !isPage(raw.page)) {
    return invalid();
  }
  return raw as unknown as ServerCustomerPaymentList;
}

function isSupplierPayment(v: unknown): v is ServerSupplierPayment {
  if (!isRecord(v) || !hasExactKeys(v, SUPPLIER_PAYMENT_KEYS)) return false;
  return (
    isUlid(v.id) &&
    isNonEmptyString(v.number) &&
    isUlid(v.supplierPartyId) &&
    isNonEmptyString(v.supplierName) &&
    isNonEmptyString(v.accountCode) &&
    isNonEmptyString(v.accountName) &&
    isInt(v.amountMinor) &&
    v.amountMinor > 0 &&
    isCalendarDate(v.businessDate) &&
    isNullableString(v.note) &&
    Array.isArray(v.allocations) &&
    v.allocations.every(isSupplierAllocation) &&
    isInt(v.outstandingAfterMinor) &&
    typeof v.createdAt === 'string' &&
    Number.isFinite(Date.parse(v.createdAt)) &&
    PAYMENT_STATUSES.includes(String(v.status)) &&
    isNonEmptyString(v.entryMode) &&
    isNullableString(v.voidReason) &&
    isInt(v.version) &&
    v.version >= 1
  );
}

export function decodeSupplierPaymentEnvelope(raw: unknown): ServerSupplierPayment {
  if (!isRecord(raw) || !hasExactKeys(raw, ['data']) || !isSupplierPayment(raw.data)) {
    return invalid();
  }
  return raw.data;
}

export function decodeSupplierPaymentList(raw: unknown): ServerSupplierPaymentList {
  if (!isRecord(raw) || !hasExactKeys(raw, ['data', 'page'])) return invalid();
  if (!Array.isArray(raw.data) || !raw.data.every(isSupplierPayment) || !isPage(raw.page)) {
    return invalid();
  }
  return raw as unknown as ServerSupplierPaymentList;
}

function buildDatedQueryPath(base: '/api/v1/money/movements' | '/api/v1/customer-payments' | '/api/v1/suppliers/payments', query: DatedListQuery): Path {
  if (!isRecord(query)) return invalid();
  const params = new URLSearchParams();
  if (query.fromDate !== undefined) {
    if (!isCalendarDate(query.fromDate)) return invalid();
    params.set('fromDate', query.fromDate);
  }
  if (query.toDate !== undefined) {
    if (!isCalendarDate(query.toDate)) return invalid();
    params.set('toDate', query.toDate);
  }
  if (query.fromDate && query.toDate && query.fromDate > query.toDate) return invalid();
  if (query.search !== undefined) {
    if (typeof query.search !== 'string') return invalid();
    const trimmed = query.search.trim();
    if (trimmed.length > 80) return invalid();
    if (trimmed) params.set('search', trimmed);
  }
  if (query.cursor !== undefined) {
    if (!isUlid(query.cursor)) return invalid();
    params.set('cursor', query.cursor);
  }
  if (query.limit !== undefined) {
    if (!isInt(query.limit) || query.limit < 1 || query.limit > 200) return invalid();
    params.set('limit', String(query.limit));
  }
  return (params.size ? `${base}?${params.toString()}` : base) as Path;
}

async function runTimed<T>(
  request: Omit<ApiRequest, 'signal'>,
  decode: (raw: unknown) => T,
  signal?: AbortSignal,
  timeoutMs = 12_000,
): Promise<T> {
  if (!isInt(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) return invalid();
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = globalThis.setTimeout(onAbort, timeoutMs);
  try {
    return await requestJson({ ...request, signal: controller.signal }, decode);
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function createMoneyAccount(
  accessToken: string,
  input: CreateMoneyAccountInput,
  operationId: string,
  signal?: AbortSignal,
): Promise<ServerMoneyAccount> {
  if (!isUlid(operationId)) return invalid('Invalid operation ID');
  const name = input.name.trim();
  if (!name || name.length > 100 || !ACCOUNT_TYPES.includes(input.type)) {
    return invalid('Invalid money account input');
  }
  const openingAmountMinor = input.openingAmountMinor ?? 0;
  if (!isInt(openingAmountMinor) || openingAmountMinor < 0) {
    return invalid('Invalid opening balance amount');
  }
  if (input.openingDate !== undefined && input.openingDate !== null && !isCalendarDate(input.openingDate)) {
    return invalid('Invalid opening date');
  }
  const body: Record<string, unknown> = {
    name,
    type: input.type,
    holderName: input.holderName?.trim() || null,
    reference: input.reference?.trim() || null,
    isDrawer: input.type === 'CASH' ? Boolean(input.isDrawer) : false,
    openingAmountMinor,
    ...(openingAmountMinor > 0 && input.openingDate ? { openingDate: input.openingDate } : {}),
  };
  return runTimed(
    {
      method: 'POST',
      path: '/api/v1/money/accounts',
      accessToken,
      operationId,
      body,
    },
    decodeMoneyAccountEnvelope,
    signal,
  );
}

export async function updateMoneyAccount(
  accessToken: string,
  accountId: string,
  input: UpdateMoneyAccountInput,
  signal?: AbortSignal,
): Promise<ServerMoneyAccount> {
  if (!isUlid(accountId) || !isInt(input.expectedVersion) || input.expectedVersion < 1) {
    return invalid('Invalid money account update request');
  }
  const body: Record<string, unknown> = { expectedVersion: input.expectedVersion };
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed || trimmed.length > 100) return invalid('Invalid money account name');
    body.name = trimmed;
  }
  if (input.holderName !== undefined) {
    body.holderName = input.holderName?.trim() || null;
  }
  if (input.reference !== undefined) {
    body.reference = input.reference?.trim() || null;
  }
  if (input.isDrawer !== undefined) {
    body.isDrawer = input.isDrawer;
  }
  if (input.status !== undefined) {
    if (!ACCOUNT_STATUSES.includes(input.status)) return invalid('Invalid money account status');
    body.status = input.status;
  }
  return runTimed(
    {
      method: 'PATCH',
      path: `/api/v1/money/accounts/${accountId}` as Path,
      accessToken,
      body,
    },
    decodeMoneyAccountEnvelope,
    signal,
  );
}

export async function readMoneyMovements(
  accessToken: string,
  query: DatedListQuery = {},
  signal?: AbortSignal,
): Promise<ServerMoneyMovementList> {
  return runTimed(
    {
      method: 'GET',
      path: buildDatedQueryPath('/api/v1/money/movements', query),
      accessToken,
    },
    decodeMoneyMovementList,
    signal,
  );
}

export async function readCustomerPayments(
  accessToken: string,
  query: DatedListQuery = {},
  signal?: AbortSignal,
): Promise<ServerCustomerPaymentList> {
  return runTimed(
    {
      method: 'GET',
      path: buildDatedQueryPath('/api/v1/customer-payments', query),
      accessToken,
    },
    decodeCustomerPaymentList,
    signal,
  );
}

export async function voidCustomerPayment(
  accessToken: string,
  paymentId: string,
  input: VoidPaymentInput,
  signal?: AbortSignal,
): Promise<ServerCustomerPayment> {
  const reason = input.reason.trim();
  if (!isUlid(paymentId) || !isInt(input.expectedVersion) || input.expectedVersion < 1 || !reason || reason.length > 500) {
    return invalid('Invalid void request');
  }
  return runTimed(
    {
      method: 'POST',
      path: `/api/v1/customer-payments/${paymentId}/void` as Path,
      accessToken,
      body: { expectedVersion: input.expectedVersion, reason },
    },
    decodeCustomerPaymentEnvelope,
    signal,
  );
}

export async function readSupplierPayments(
  accessToken: string,
  query: DatedListQuery = {},
  signal?: AbortSignal,
): Promise<ServerSupplierPaymentList> {
  return runTimed(
    {
      method: 'GET',
      path: buildDatedQueryPath('/api/v1/suppliers/payments', query),
      accessToken,
    },
    decodeSupplierPaymentList,
    signal,
  );
}

export async function voidSupplierPayment(
  accessToken: string,
  paymentId: string,
  input: VoidPaymentInput,
  signal?: AbortSignal,
): Promise<ServerSupplierPayment> {
  const reason = input.reason.trim();
  if (!isUlid(paymentId) || !isInt(input.expectedVersion) || input.expectedVersion < 1 || !reason || reason.length > 500) {
    return invalid('Invalid void request');
  }
  return runTimed(
    {
      method: 'POST',
      path: `/api/v1/suppliers/payments/${paymentId}/void` as Path,
      accessToken,
      body: { expectedVersion: input.expectedVersion, reason },
    },
    decodeSupplierPaymentEnvelope,
    signal,
  );
}
