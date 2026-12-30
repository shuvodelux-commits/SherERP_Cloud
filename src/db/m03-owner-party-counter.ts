/**
 * M03/M08 Owner Customers, Suppliers, Counter & Party Ledgers D1 adapter
 * (M13-DB3 TypeScript).
 * Preserves strictly gross non-netting Customer and Supplier balances, exact
 * integer paisa arithmetic, and SQL-time shop_identity + shop_owner_write_grant checks.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
  type ResolvedOwnerOrStaffAuthContext,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import { isUnifiedPartyId, resolvePartyRoleSourceId } from './m03-owner-party-id-resolver.ts';

export interface OwnerCustomerSummaryRecord {
  readonly 'Customer ID': string;
  readonly 'Customer Name': string;
  readonly Phone: string;
  readonly Address: string;
  readonly 'Father Name': string;
  readonly 'Relation Type': string;
  readonly Notes: string;
  readonly 'Opening Balance': number;
  readonly 'Current Due': number;
  readonly 'Due Receivable': number;
  readonly 'Customer Credit': number;
  readonly Status: string;
}

export interface OwnerCustomerLedgerItem {
  readonly EntryId: string;
  readonly Date: string;
  readonly Type: string;
  readonly Debit: number;
  readonly Credit: number;
  readonly Discount: number;
  readonly PaymentMethod: string;
  readonly Reference: string;
  readonly Notes: string;
}

export interface OwnerCustomerDetailResult {
  readonly customer: OwnerCustomerSummaryRecord;
  readonly ledger: OwnerCustomerLedgerItem[];
}

export interface OwnerPartyCounterWriteOutcome {
  readonly status:
    | 'updated'
    | 'deleted'
    | 'created'
    | 'invalid'
    | 'denied'
    | 'not-found'
    | 'conflict'
    | 'session-required'
    | 'insufficient-drawer';
  readonly message?: string;
  readonly customerId?: string;
  readonly supplierId?: string;
  readonly entryId?: string;
  readonly amount?: number;
  readonly itemStatus?: string;
}

export interface ReceiveCustomerPaymentOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly customerId?: unknown;
  readonly amount?: unknown;
  readonly method?: unknown;
  readonly bankAccountId?: unknown;
  readonly note?: unknown;
  readonly payDate?: unknown;
  readonly discountAmount?: unknown;
  readonly allocatedInvoiceId?: unknown;
}

export interface RefundCustomerAdvanceOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly customerId?: unknown;
  readonly amount?: unknown;
  readonly method?: unknown;
  readonly bankAccountId?: unknown;
  readonly payments?: unknown;
  readonly note?: unknown;
  readonly payDate?: unknown;
}

export interface OwnerCounterBankAccount {
  readonly id: string;
  readonly name: string;
  readonly bankName: string;
  readonly type: string;
  readonly currentBalance: number;
}

export interface OwnerCounterCustomerItem {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly due: number;
  readonly currentDue: number;
  readonly dueReceivable: number;
  readonly customerCredit: number;
}

export interface OwnerCounterSupplierItem {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly payable: number;
  readonly currentDue: number;
}

export interface OwnerCounterBootstrapResult {
  readonly capabilities: {
    readonly customerReceive: true;
    readonly customerAdd: true;
    readonly supplierPay: true;
    readonly supplierAdd: true;
    readonly expenseAdd: true;
    readonly bankTransfer: true;
    readonly settlementDiscount: true;
  };
  readonly customers: OwnerCounterCustomerItem[];
  readonly suppliers: OwnerCounterSupplierItem[];
  readonly currencySymbol: '৳';
  readonly businessDate: string;
  readonly bankAccounts: OwnerCounterBankAccount[];
  readonly paymentAccounts: OwnerCounterBankAccount[];
  readonly transferAccounts: OwnerCounterBankAccount[];
  readonly expenseCategories: { readonly id: string; readonly name: string }[];
  readonly expensePayees: { readonly id: string; readonly name: string }[];
  readonly expensePaymentMethods: string[];
}

interface TableExistsRow {
  readonly ok?: number;
}

interface SettingValueRow {
  readonly value?: unknown;
}

interface AllowedGateRow {
  readonly allowed?: number;
  readonly customer_ok?: number;
  readonly session_ok?: number;
  readonly bank_ok?: number;
}

interface CustomerDetailDbRow {
  readonly customer_id: string;
  readonly display_name: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly father_name?: string | null;
  readonly relation_type?: string | null;
  readonly notes?: string | null;
  readonly status: string;
  readonly opening_paisa?: number | null;
  readonly effective_opening_paisa?: number | null;
  readonly derived_due_paisa?: number | null;
  readonly current_due_paisa?: number | null;
}

interface CustomerLedgerDbRow {
  readonly entry_id: string;
  readonly entry_date: string;
  readonly entry_type: string;
  readonly debit_paisa: number;
  readonly credit_paisa: number;
  readonly discount_paisa: number;
  readonly payment_method: string;
  readonly invoice_id: string;
  readonly notes_text: string;
}

interface InvoiceSaleReceiptRow {
  readonly sequence: number;
  readonly subtotal_paisa: number;
  readonly customer_name?: string | null;
  readonly customer_phone?: string | null;
}

interface BankAccountCounterDbRow {
  readonly account_id: string;
  readonly account_name: string;
  readonly bank_name?: string | null;
  readonly account_type?: string | null;
  readonly current_balance_paisa?: number | null;
}

interface CounterCustomerDbRow {
  readonly customer_id: string;
  readonly display_name: string;
  readonly phone?: string | null;
  readonly derived_due_paisa?: number | null;
  readonly current_due_paisa?: number | null;
}

interface CounterSupplierDbRow {
  readonly supplier_id: string;
  readonly display_name: string;
  readonly phone?: string | null;
  readonly current_due_paisa: number;
}

interface SupplierPageDbRow {
  readonly supplier_id: string;
  readonly display_name: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly current_due_paisa: number;
  readonly status: string;
}

interface SupplierLedgerRow {
  readonly Date: string;
  readonly Type: string;
  readonly Reference: string;
  readonly Debit: number;
  readonly Credit: number;
  readonly Notes?: string;
}

const CUS_ID = /^CUS-[0-9]{6,}$/;
const SUP_ID = /^SUP-[0-9]{6,}$/;
const INV_ID = /^INV-[0-9]{6,}$/;
const BANK_ID = /^BNK-[A-Za-z0-9_-]{4,28}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONEY_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;

function normalizePaymentMethod(raw: unknown): 'Bank' | 'Cash' {
  return raw === 'Bank' || raw === 'Mobile Banking' ? 'Bank' : 'Cash';
}

function customerOpeningSql(hasOpenings: boolean, alias = 'c'): string {
  return hasOpenings
    ? `COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=${alias}.customer_id), ${alias}.opening_paisa)`
    : `${alias}.opening_paisa`;
}

function derivedCustomerDueSql({
  hasLedger,
  hasOpenings,
  alias = 'c',
}: {
  readonly hasLedger: boolean;
  readonly hasOpenings: boolean;
  readonly alias?: string;
}): string {
  if (!hasLedger) {
    return hasOpenings
      ? `COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=${alias}.customer_id), ${alias}.current_due_paisa)`
      : `${alias}.current_due_paisa`;
  }
  return `${customerOpeningSql(hasOpenings, alias)} + COALESCE((
  SELECT SUM(l.debit_paisa - l.credit_paisa)
  FROM owner_customer_ledger l
  WHERE l.customer_id=${alias}.customer_id AND l.status='Active'
), 0)`;
}

function cleanText(value: unknown, max = 180): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    return null;
  }
  return value.trim();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parsePaisa(
  value: unknown,
  { allowZero = false }: { readonly allowZero?: boolean } = {},
): number | null {
  const s = String(value ?? '0').trim();
  if (!MONEY_RE.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const p = Number(w) * 100 + Number(f.padEnd(2, '0'));
  if (!Number.isSafeInteger(p)) return null;
  if (!allowZero && p <= 0) return null;
  return p;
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
): Promise<ResolvedOwnerOrStaffAuthContext | null> {
  return resolveOwnerOrStaffAuthContext(scope, token);
}

// --- Customers ---

export async function readOwnerCustomerDetail(
  db: D1DatabaseLike | null | undefined,
  customerId: unknown,
): Promise<OwnerCustomerDetailResult | null> {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) {
    throw new TypeError('Invalid Customer ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_customer_master'))) return null;
  const [hasLedger, hasOpenings] = await Promise.all([
    hasTable(db, 'owner_customer_ledger'),
    hasTable(db, 'owner_customer_openings'),
  ]);
  const openExpr = customerOpeningSql(hasOpenings, 'c');
  const dueExpr = derivedCustomerDueSql({ hasLedger, hasOpenings, alias: 'c' });
  const row = await db
    .prepare(`
    SELECT c.customer_id, p.display_name, p.phone, p.address, c.father_name,
           c.relation_type, c.notes, c.status, c.opening_paisa,
           (${openExpr}) AS effective_opening_paisa,
           (${dueExpr}) AS derived_due_paisa, c.current_due_paisa
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.customer_id=? LIMIT 1
  `)
    .bind(customerId)
    .first<CustomerDetailDbRow>();
  if (!row) return null;

  const ledger = hasLedger
    ? (
        await db
          .prepare(`
        SELECT entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
               discount_paisa, payment_method, invoice_id, notes_text
        FROM owner_customer_ledger
        WHERE customer_id=? AND status='Active'
        ORDER BY sequence DESC LIMIT 100
      `)
          .bind(customerId)
          .all<CustomerLedgerDbRow>()
      )?.results || []
    : [];

  const effectiveOpeningPaisa =
    typeof row.effective_opening_paisa === 'number' && Number.isSafeInteger(row.effective_opening_paisa)
      ? row.effective_opening_paisa
      : typeof row.opening_paisa === 'number' && Number.isSafeInteger(row.opening_paisa)
        ? row.opening_paisa
        : 0;
  const netDuePaisa =
    typeof row.derived_due_paisa === 'number' && Number.isSafeInteger(row.derived_due_paisa)
      ? row.derived_due_paisa
      : typeof row.current_due_paisa === 'number' && Number.isSafeInteger(row.current_due_paisa)
        ? row.current_due_paisa
        : 0;
  const dueReceivablePaisa = netDuePaisa > 0 ? netDuePaisa : 0;
  const customerCreditPaisa = netDuePaisa < 0 ? -netDuePaisa : 0;

  return {
    customer: {
      'Customer ID': row.customer_id,
      'Customer Name': row.display_name,
      Phone: row.phone || '',
      Address: row.address || '',
      'Father Name': row.father_name || '',
      'Relation Type': row.relation_type || 'Father',
      Notes: row.notes || '',
      'Opening Balance': effectiveOpeningPaisa / 100,
      'Current Due': netDuePaisa / 100,
      'Due Receivable': dueReceivablePaisa / 100,
      'Customer Credit': customerCreditPaisa / 100,
      Status: row.status,
    },
    ledger: ledger.map((e) => ({
      EntryId: e.entry_id,
      Date: e.entry_date,
      Type: e.entry_type,
      Debit: e.debit_paisa / 100,
      Credit: e.credit_paisa / 100,
      Discount: e.discount_paisa / 100,
      PaymentMethod: e.payment_method,
      Reference: e.invoice_id,
      Notes: e.notes_text,
    })),
  };
}

export async function updateOwnerCustomer(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    customerId,
    payload,
  }: { readonly token?: unknown; readonly customerId?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerPartyCounterWriteOutcome> {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) {
    return { status: 'invalid', message: 'Invalid Customer ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec['Customer Name'], 120);
  const phone = cleanText(rec.phone ?? rec.Phone ?? '', 40);
  const address = cleanText(rec.address ?? rec.Address ?? '', 250);
  const fatherName = cleanText(rec.fatherName ?? rec['Father Name'] ?? '', 180);
  const relationType =
    rec.relationType === 'Father' || rec.relationType === 'Husband' ? rec.relationType : 'Father';
  const notes = cleanText(rec.notes ?? rec.Notes ?? '', 500);
  if (!name || phone === null || address === null || fatherName === null || notes === null) {
    return { status: 'invalid', message: 'Valid Customer name and fields are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [updP, updC, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE parties SET display_name=?, phone=?, address=?
      WHERE party_id=(SELECT party_id FROM owner_customer_master WHERE customer_id=?) AND ${auth.sql}
      RETURNING party_id
    `)
      .bind(name, phone, address, customerId, ...auth.bindings),
    auth.db
      .prepare(`
      UPDATE owner_customer_master SET father_name=?, relation_type=?, notes=?
      WHERE customer_id=? AND ${auth.sql}
      RETURNING customer_id
    `)
      .bind(fatherName, relationType, notes, customerId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!updP?.success || !updC?.success || !gate?.success) {
    throw new Error('Customer update unavailable');
  }
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!updC.results?.length) return { status: 'not-found' };
  return { status: 'updated', customerId };
}

export async function deleteOwnerCustomer(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, customerId }: { readonly token?: unknown; readonly customerId?: unknown } = {},
): Promise<OwnerPartyCounterWriteOutcome> {
  if (typeof customerId !== 'string' || !CUS_ID.test(customerId)) {
    return { status: 'invalid', message: 'Invalid Customer ID.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [hasLedger, hasOpenings] = await Promise.all([
    hasTable(auth.db, 'owner_customer_ledger'),
    hasTable(auth.db, 'owner_customer_openings'),
  ]);
  const zeroBalanceClause = `(${derivedCustomerDueSql({ hasLedger, hasOpenings, alias: 'owner_customer_master' })}) = 0`;

  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE owner_customer_master SET status='Inactive'
      WHERE customer_id=? AND status='Active' AND ${zeroBalanceClause} AND ${auth.sql}
      RETURNING customer_id
    `)
      .bind(customerId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Customer delete unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) {
    return {
      status: 'conflict',
      message: 'Customer not found, already inactive, or has non-zero balance.',
    };
  }
  return { status: 'deleted', customerId };
}

export async function receiveOwnerCustomerPayment(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    customerId: rawCustomerId,
    amount,
    method = 'Cash',
    bankAccountId = '',
    note = '',
    payDate = '',
    discountAmount = 0,
    allocatedInvoiceId = '',
  }: ReceiveCustomerPaymentOptions = {},
): Promise<OwnerPartyCounterWriteOutcome> {
  if (
    typeof rawCustomerId !== 'string' ||
    (!CUS_ID.test(rawCustomerId) && !isUnifiedPartyId(rawCustomerId))
  ) {
    return { status: 'invalid', message: 'Invalid Customer ID.' };
  }
  const amountPaisa = parsePaisa(amount, { allowZero: false });
  const discountPaisa = parsePaisa(discountAmount ?? 0, { allowZero: true });
  const cleanNote = cleanText(note ?? '', 250);
  const normalizedMethod = normalizePaymentMethod(method);
  const cleanBank = normalizedMethod === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
  const cleanInv = cleanText(allocatedInvoiceId ?? '', 40);
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : dhakaTodayIso();
  if (
    amountPaisa === null ||
    discountPaisa === null ||
    cleanNote === null ||
    cleanBank === null ||
    cleanInv === null
  ) {
    return { status: 'invalid', message: 'Valid positive payment amount is required.' };
  }
  if (normalizedMethod === 'Bank' && !BANK_ID.test(cleanBank)) {
    return {
      status: 'invalid',
      message: 'Valid active bank account is required for Bank customer payment.',
    };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  let customerId = rawCustomerId;
  if (isUnifiedPartyId(rawCustomerId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawCustomerId, role: 'Customer' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, message: resolved.message };
    }
    customerId = resolved.sourceId;
  }
  const now = Date.now();
  const entryId = nextOwnerRecordId('CPY-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');
  const totalCreditPaisa = amountPaisa + discountPaisa;

  const hasOpenings = await hasTable(auth.db, 'owner_customer_openings');
  const requireCashSession =
    normalizedMethod === 'Cash' ? await isCashSessionRequired(auth.db) : false;
  const dueSql = derivedCustomerDueSql({ hasLedger: true, hasOpenings, alias: 'c' });
  const discountGuard = `(? = 0 OR (${dueSql}) >= ?)`;
  const stmts: D1PreparedStatementLike[] = [];
  if (normalizedMethod === 'Cash') {
    const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
    const sessionCond = requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, c.customer_id, ?, 'Payment', 0, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?
        FROM owner_customer_master c
        WHERE c.customer_id=? AND c.status='Active'
          AND ${discountGuard}
          ${sessionCond}
          AND ${auth.sql}
        RETURNING entry_id
      `)
        .bind(
          entryId,
          date,
          totalCreditPaisa,
          discountPaisa,
          cleanInv,
          cleanNote,
          actorId,
          now,
          customerId,
          discountPaisa,
          totalCreditPaisa,
          ...auth.bindings,
        ),
    );
    if (hasCashBook) {
      const cashEntryId = nextOwnerRecordId('CSH-', now);
      stmts.push(
        auth.db
          .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, NULL, s.sequence, ?, 'Customer Payment', ?, 0, ?, ?, ?, ?, ?
          FROM owner_mvp_cash_sessions s
          WHERE s.status='Open' AND ${auth.sql}
            AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
          ORDER BY s.sequence DESC LIMIT 1
        `)
          .bind(
            cashEntryId,
            date,
            entryId,
            amountPaisa,
            'Customer payment ' + customerId,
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
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, c.customer_id, ?, 'Payment', 0, ?, ?, 'Bank', ?, ?, ?, 'Active', ?, ?
        FROM owner_customer_master c
        WHERE c.customer_id=? AND c.status='Active'
          AND ${discountGuard}
          AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')
          AND ${auth.sql}
        RETURNING entry_id
      `)
        .bind(
          entryId,
          date,
          totalCreditPaisa,
          discountPaisa,
          cleanBank,
          cleanInv,
          cleanNote,
          actorId,
          now,
          customerId,
          discountPaisa,
          totalCreditPaisa,
          cleanBank,
          ...auth.bindings,
        ),
      auth.db
        .prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Customer Payment', 0, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
      `)
        .bind(
          bankEntryId,
          cleanBank,
          date,
          amountPaisa,
          entryId,
          'Customer payment ' + customerId,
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
        .bind(amountPaisa, cleanBank, ...auth.bindings, bankEntryId),
    );
  }
  stmts.push(
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active') AS customer_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active') AS bank_ok
    `)
      .bind(...auth.bindings, customerId, cleanBank),
  );

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return {
        status: 'session-required',
        message: 'Start Day before receiving a Cash customer payment.',
      };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) throw new Error('Customer payment unavailable');
  const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.customer_ok === 0) return { status: 'not-found' };
    if (normalizedMethod === 'Cash' && requireCashSession && gateRow.session_ok === 0) {
      return {
        status: 'session-required',
        message: 'Start Day before receiving a Cash customer payment.',
      };
    }
    if (normalizedMethod === 'Bank' && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Discount cannot exceed remaining customer due.' };
  }
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}

export async function refundOwnerCustomerAdvance(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    customerId: rawCustomerId,
    amount,
    method = 'Cash',
    bankAccountId = '',
    payments = undefined,
    note = '',
    payDate = '',
  }: RefundCustomerAdvanceOptions = {},
): Promise<OwnerPartyCounterWriteOutcome> {
  if (
    typeof rawCustomerId !== 'string' ||
    (!CUS_ID.test(rawCustomerId) && !isUnifiedPartyId(rawCustomerId))
  ) {
    return { status: 'invalid', message: 'Invalid Customer ID.' };
  }
  const cleanNote = cleanText(note ?? '', 250);
  const date = typeof payDate === 'string' && DATE_RE.test(payDate) ? payDate : dhakaTodayIso();
  if (cleanNote === null) {
    return { status: 'invalid', message: 'Invalid refund note.' };
  }

  // Parse either flexible multi-leg `payments` or legacy single-leg `{ amount, method, bankAccountId }`
  interface RefundLeg {
    readonly method: 'Cash' | 'Bank';
    readonly bankAccountId: string;
    readonly amountPaisa: number;
  }
  const legs: RefundLeg[] = [];
  if (Array.isArray(payments)) {
    if (payments.length === 0 || payments.length > 10) {
      return { status: 'invalid', message: 'Provide 1 to 10 refund payment legs.' };
    }
    for (const rawLeg of payments) {
      if (!rawLeg || typeof rawLeg !== 'object' || Array.isArray(rawLeg)) {
        return { status: 'invalid', message: 'Invalid refund leg.' };
      }
      const legRec = rawLeg as Record<string, unknown>;
      const legMethod = normalizePaymentMethod(legRec.method ?? 'Cash');
      const legAmount = parsePaisa(legRec.amount, { allowZero: false });
      const legBank = legMethod === 'Bank' ? cleanText(legRec.bankAccountId ?? '', 40) : '';
      if (legAmount === null || legBank === null) {
        return { status: 'invalid', message: 'Each refund leg must have a positive amount.' };
      }
      if (legMethod === 'Bank' && !BANK_ID.test(legBank)) {
        return {
          status: 'invalid',
          message: 'Valid active bank account is required for Bank/MFS customer refund leg.',
        };
      }
      legs.push({ method: legMethod, bankAccountId: legBank, amountPaisa: legAmount });
    }
  } else {
    const amountPaisaSingle = parsePaisa(amount, { allowZero: false });
    const normalizedMethod = normalizePaymentMethod(method);
    const cleanBankSingle = normalizedMethod === 'Bank' ? cleanText(bankAccountId ?? '', 40) : '';
    if (amountPaisaSingle === null || cleanBankSingle === null) {
      return { status: 'invalid', message: 'Valid positive refund amount is required.' };
    }
    if (normalizedMethod === 'Bank' && !BANK_ID.test(cleanBankSingle)) {
      return {
        status: 'invalid',
        message: 'Valid active bank account is required for Bank customer refund.',
      };
    }
    legs.push({
      method: normalizedMethod,
      bankAccountId: cleanBankSingle,
      amountPaisa: amountPaisaSingle,
    });
  }

  const amountPaisa = legs.reduce((sum, l) => sum + l.amountPaisa, 0);
  if (!Number.isSafeInteger(amountPaisa) || amountPaisa <= 0 || amountPaisa > 1_000_000_000_000) {
    return { status: 'invalid', message: 'Valid positive refund amount is required.' };
  }
  const cashPaisa = legs.filter((l) => l.method === 'Cash').reduce((s, l) => s + l.amountPaisa, 0);
  const bankLegs = legs.filter((l) => l.method === 'Bank');
  // owner_customer_ledger.payment_method CHECK allows ('Cash','Bank','Store Credit','').
  // Split refunds with Bank/MFS legs record 'Bank' on the customer ledger row while posting
  // exact Cash leg to owner_cash_book and exact Bank/MFS leg(s) to owner_bank_book.
  const ledgerMethod = bankLegs.length > 0 ? 'Bank' : 'Cash';
  const primaryBank = bankLegs[0]?.bankAccountId || '';

  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  let customerId = rawCustomerId;
  if (isUnifiedPartyId(rawCustomerId)) {
    const resolved = await resolvePartyRoleSourceId(auth.db, { id: rawCustomerId, role: 'Customer' });
    if (resolved.status !== 'ok') {
      return { status: resolved.status, message: resolved.message };
    }
    customerId = resolved.sourceId;
  }

  const now = Date.now();
  const entryId = nextOwnerRecordId('CRF-', now);
  const actorId = 'google:' + String(ownerSubject || 'owner');

  const hasOpenings = await hasTable(auth.db, 'owner_customer_openings');
  const requireCashSession =
    cashPaisa > 0 ? await isCashSessionRequired(auth.db) : false;
  const dueSql = derivedCustomerDueSql({ hasLedger: true, hasOpenings, alias: 'c' });
  const creditGuard = `-(${dueSql}) >= ?`;
  const sessionCond =
    cashPaisa > 0 && requireCashSession
      ? `AND EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open')`
      : '';
  const uniqueBankIds = Array.from(new Set(bankLegs.map((l) => l.bankAccountId)));
  const bankExistsConds = uniqueBankIds
    .map(() => `AND EXISTS(SELECT 1 FROM owner_bank_accounts WHERE account_id=? AND status='Active')`)
    .join(' ');

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_customer_ledger(
        entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
        discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
        status, actor_id, created_at_ms
      )
      SELECT ?, c.customer_id, ?, 'Advance Refund', ?, 0, 0, ?, ?, '', ?, 'Active', ?, ?
      FROM owner_customer_master c
      WHERE c.customer_id=? AND c.status='Active'
        AND ${creditGuard}
        ${sessionCond}
        ${bankExistsConds}
        AND ${auth.sql}
      RETURNING entry_id
    `)
      .bind(
        entryId,
        date,
        amountPaisa,
        ledgerMethod,
        primaryBank,
        cleanNote,
        actorId,
        now,
        customerId,
        amountPaisa,
        ...uniqueBankIds,
        ...auth.bindings,
      ),
  ];

  if (cashPaisa > 0 && (await hasTable(auth.db, 'owner_cash_book'))) {
    const cashEntryId = nextOwnerRecordId('CSH-', now);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, NULL, s.sequence, ?, 'Customer Advance Refund', ?, ?, 0, ?, ?, ?, ?
        FROM owner_mvp_cash_sessions s
        WHERE s.status='Open' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
        ORDER BY s.sequence DESC LIMIT 1
      `)
        .bind(
          cashEntryId,
          date,
          entryId,
          cashPaisa,
          'Customer advance refund ' + customerId,
          cleanNote,
          actorId,
          now,
          ...auth.bindings,
          entryId,
        ),
    );
  }

  for (let i = 0; i < bankLegs.length; i += 1) {
    const leg = bankLegs[i];
    const bankEntryId = nextOwnerRecordId('BKE-', now + i);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_bank_book(
          entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
          reference_text, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Customer Advance Refund', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_customer_ledger WHERE entry_id=?)
      `)
        .bind(
          bankEntryId,
          leg.bankAccountId,
          date,
          leg.amountPaisa,
          entryId,
          'Customer advance refund ' + customerId,
          cleanNote,
          actorId,
          now,
          ...auth.bindings,
          entryId,
        ),
      auth.db
        .prepare(`
        UPDATE owner_bank_accounts
        SET current_balance_paisa = current_balance_paisa - ?
        WHERE account_id=? AND status='Active' AND ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id=?)
      `)
        .bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, bankEntryId),
    );
  }

  stmts.push(
    auth.db
      .prepare(`
      SELECT ${auth.sql} AS allowed,
        EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id=? AND status='Active') AS customer_ok,
        EXISTS(SELECT 1 FROM owner_mvp_cash_sessions WHERE status='Open') AS session_ok,
        ${
          uniqueBankIds.length > 0
            ? `CASE WHEN (SELECT COUNT(*) FROM owner_bank_accounts WHERE account_id IN (${uniqueBankIds.map(() => '?').join(',')}) AND status='Active') = ${uniqueBankIds.length} THEN 1 ELSE 0 END`
            : '1'
        } AS bank_ok
    `)
      .bind(...auth.bindings, customerId, ...uniqueBankIds),
  );

  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/.test(msg)) {
      return {
        status: 'insufficient-drawer',
        message: 'Insufficient cash in active Cash Session drawer for advance refund.',
      };
    }
    if (/OWNER_CASH_SESSION_REQUIRED/.test(msg)) {
      return {
        status: 'session-required',
        message: 'Start Day before refunding a Cash customer advance.',
      };
    }
    throw err;
  }
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Customer advance refund unavailable');
  }
  const gateRow = results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined;
  if (gateRow?.allowed !== 1) return { status: 'denied' };
  if (!results[0]?.results?.length) {
    if (gateRow.customer_ok === 0) return { status: 'not-found' };
    if (cashPaisa > 0 && requireCashSession && gateRow.session_ok === 0) {
      return {
        status: 'session-required',
        message: 'Start Day before refunding a Cash customer advance.',
      };
    }
    if (bankLegs.length > 0 && gateRow.bank_ok === 0) {
      return { status: 'conflict', message: 'Selected bank account is inactive or missing.' };
    }
    return { status: 'conflict', message: 'Refund exceeds available Customer Credit.' };
  }
  return { status: 'created', entryId, amount: amountPaisa / 100 };
}

export async function readOwnerCustomerPaymentContext(
  db: D1DatabaseLike | null | undefined,
  customerId: unknown,
): Promise<{
  readonly customerId: string;
  readonly customerName: string;
  readonly currentDue: number;
  readonly dueReceivable: number;
  readonly customerCredit: number;
  readonly unpaidInvoices: readonly never[];
} | null> {
  const detail = await readOwnerCustomerDetail(db, customerId);
  if (!detail) return null;
  return {
    customerId: String(customerId),
    customerName: detail.customer['Customer Name'],
    currentDue: detail.customer['Current Due'],
    dueReceivable: detail.customer['Due Receivable'],
    customerCredit: detail.customer['Customer Credit'],
    unpaidInvoices: [],
  };
}

export async function readOwnerInvoicePaymentContext(
  db: D1DatabaseLike | null | undefined,
  invoiceId: unknown,
): Promise<{
  readonly invoiceId: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly grandTotal: number;
  readonly paidAmount: number;
  readonly dueAmount: 0;
} | null> {
  if (typeof invoiceId !== 'string' || !INV_ID.test(invoiceId)) {
    throw new TypeError('Invalid Invoice ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  const seq = Number(invoiceId.slice(4));
  if (!(await hasTable(db, 'owner_mvp_sale_receipts'))) return null;
  const row = await db
    .prepare(`
    SELECT sequence, subtotal_paisa, customer_name, customer_phone
    FROM owner_mvp_sale_receipts WHERE sequence=? LIMIT 1
  `)
    .bind(seq)
    .first<InvoiceSaleReceiptRow>();
  if (!row) return null;
  return {
    invoiceId,
    customerName: row.customer_name || 'Walk-in',
    customerPhone: row.customer_phone || '',
    grandTotal: row.subtotal_paisa / 100,
    paidAmount: row.subtotal_paisa / 100,
    dueAmount: 0,
  };
}

// --- Suppliers (remaining 2 master edits) ---

export async function updateOwnerSupplier(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    supplierId,
    payload,
  }: { readonly token?: unknown; readonly supplierId?: unknown; readonly payload?: unknown } = {},
): Promise<OwnerPartyCounterWriteOutcome> {
  if (typeof supplierId !== 'string' || !SUP_ID.test(supplierId)) {
    return { status: 'invalid', message: 'Invalid Supplier ID.' };
  }
  const rec = asRecord(payload);
  const name = cleanText(rec.name ?? rec['Supplier Name'], 120);
  const phone = cleanText(rec.phone ?? rec.Phone ?? '', 40);
  const address = cleanText(rec.address ?? rec.Address ?? '', 250);
  const notes = cleanText(rec.notes ?? rec.Notes ?? '', 500);
  if (!name || phone === null || address === null || notes === null) {
    return { status: 'invalid', message: 'Valid Supplier name and fields are required.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };

  const [updP, updS, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(`
      UPDATE parties SET display_name=?, phone=?, address=?
      WHERE party_id=(SELECT party_id FROM owner_supplier_master WHERE supplier_id=?) AND ${auth.sql}
      RETURNING party_id
    `)
      .bind(name, phone, address, supplierId, ...auth.bindings),
    auth.db
      .prepare(`
      UPDATE owner_supplier_master SET name_key=?, notes=?
      WHERE supplier_id=? AND ${auth.sql}
      RETURNING supplier_id
    `)
      .bind(name.toLowerCase(), notes, supplierId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!updP?.success || !updS?.success || !gate?.success) {
    throw new Error('Supplier update unavailable');
  }
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!updS.results?.length) return { status: 'not-found' };
  return { status: 'updated', supplierId };
}

export async function setOwnerSupplierStatus(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    supplierId,
    status,
  }: { readonly token?: unknown; readonly supplierId?: unknown; readonly status?: unknown } = {},
): Promise<OwnerPartyCounterWriteOutcome> {
  if (
    typeof supplierId !== 'string' ||
    !SUP_ID.test(supplierId) ||
    (status !== 'Active' && status !== 'Inactive')
  ) {
    return { status: 'invalid', message: 'Invalid Supplier ID or status.' };
  }
  const auth = await authContext(scope, token);
  if (!auth) return { status: 'denied' };
  const [upd, gate] = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `UPDATE owner_supplier_master SET status=? WHERE supplier_id=? AND ${auth.sql} RETURNING supplier_id`,
      )
      .bind(status, supplierId, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!upd?.success || !gate?.success) throw new Error('Supplier status unavailable');
  if ((gate.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) return { status: 'denied' };
  if (!upd.results?.length) return { status: 'not-found' };
  return { status: 'updated', supplierId, itemStatus: status };
}

// --- Counter ---

const COUNTER_EXPENSE_PAYMENT_METHODS = Object.freeze(['Cash', 'Bank', 'Mobile Banking'] as const);

export async function readOwnerCounterBootstrap(
  db: D1DatabaseLike,
): Promise<OwnerCounterBootstrapResult> {
  const [bankAccounts, expenseCategories, expensePayees, customers, suppliers] = await Promise.all([
    (async (): Promise<OwnerCounterBankAccount[]> =>
      (await hasTable(db, 'owner_bank_accounts'))
        ? (
            (
              await db
                .prepare(
                  `SELECT account_id, account_name, bank_name, account_type, current_balance_paisa FROM owner_bank_accounts WHERE status='Active' ORDER BY sequence ASC LIMIT 200`,
                )
                .all<BankAccountCounterDbRow>()
            )?.results || []
          ).map((b) => ({
            id: b.account_id,
            name: b.account_name,
            bankName: b.bank_name || '',
            type: b.account_type === 'MFS' ? 'Mobile Banking' : b.account_type || 'Bank',
            currentBalance:
              typeof b.current_balance_paisa === 'number' &&
              Number.isSafeInteger(b.current_balance_paisa)
                ? b.current_balance_paisa / 100
                : 0,
          }))
        : [])(),
    (async (): Promise<{ readonly id: string; readonly name: string }[]> =>
      (await hasTable(db, 'expense_categories'))
        ? (
            (
              await db
                .prepare(
                  `SELECT category_id, category_name FROM expense_categories WHERE status='Active' ORDER BY row_id ASC LIMIT 200`,
                )
                .all<{ readonly category_id: string; readonly category_name: string }>()
            )?.results || []
          ).map((c) => ({ id: c.category_id, name: c.category_name }))
        : [])(),
    (async (): Promise<{ readonly id: string; readonly name: string }[]> =>
      (await hasTable(db, 'owner_expense_payees'))
        ? (
            (
              await db
                .prepare(
                  `SELECT payee_id, payee_name FROM owner_expense_payees WHERE status='Active' ORDER BY sequence ASC LIMIT 200`,
                )
                .all<{ readonly payee_id: string; readonly payee_name: string }>()
            )?.results || []
          ).map((p) => ({ id: p.payee_id, name: p.payee_name }))
        : [])(),
    readOwnerCounterCustomers(db),
    readOwnerCounterSuppliers(db),
  ]);
  return {
    capabilities: {
      customerReceive: true,
      customerAdd: true,
      supplierPay: true,
      supplierAdd: true,
      expenseAdd: true,
      bankTransfer: true,
      settlementDiscount: true,
    },
    customers,
    suppliers,
    currencySymbol: '৳',
    businessDate: dhakaTodayIso(),
    bankAccounts,
    paymentAccounts: bankAccounts,
    transferAccounts: bankAccounts,
    expenseCategories,
    expensePayees,
    expensePaymentMethods: [...COUNTER_EXPENSE_PAYMENT_METHODS],
  };
}

export async function readOwnerCounterCustomers(
  db: D1DatabaseLike,
): Promise<OwnerCounterCustomerItem[]> {
  if (!(await hasTable(db, 'owner_customer_master'))) return [];
  const [hasLedger, hasOpenings] = await Promise.all([
    hasTable(db, 'owner_customer_ledger'),
    hasTable(db, 'owner_customer_openings'),
  ]);
  const dueExpr = derivedCustomerDueSql({ hasLedger, hasOpenings, alias: 'c' });
  const res = await db
    .prepare(`
    SELECT c.customer_id, p.display_name, p.phone,
           (${dueExpr}) AS derived_due_paisa, c.current_due_paisa
    FROM owner_customer_master c
    JOIN parties p ON p.party_id=c.party_id
    WHERE c.status='Active' ORDER BY c.customer_id LIMIT 1000
  `)
    .all<CounterCustomerDbRow>();
  return (res?.results || []).map((r) => {
    const netDuePaisa =
      typeof r.derived_due_paisa === 'number' && Number.isSafeInteger(r.derived_due_paisa)
        ? r.derived_due_paisa
        : typeof r.current_due_paisa === 'number' && Number.isSafeInteger(r.current_due_paisa)
          ? r.current_due_paisa
          : 0;
    return {
      id: r.customer_id,
      name: r.display_name,
      phone: r.phone || '',
      due: netDuePaisa / 100,
      currentDue: netDuePaisa / 100,
      dueReceivable: (netDuePaisa > 0 ? netDuePaisa : 0) / 100,
      customerCredit: (netDuePaisa < 0 ? -netDuePaisa : 0) / 100,
    };
  });
}

export async function readOwnerCounterSuppliers(
  db: D1DatabaseLike,
): Promise<OwnerCounterSupplierItem[]> {
  if (!(await hasTable(db, 'owner_supplier_master'))) return [];
  const res = await db
    .prepare(`
    SELECT s.supplier_id, p.display_name, p.phone, s.current_due_paisa
    FROM owner_supplier_master s
    JOIN parties p ON p.party_id=s.party_id
    WHERE s.status='Active' ORDER BY s.supplier_id LIMIT 1000
  `)
    .all<CounterSupplierDbRow>();
  return (res?.results || []).map((r) => ({
    id: r.supplier_id,
    name: r.display_name,
    phone: r.phone || '',
    payable: r.current_due_paisa / 100,
    currentDue: r.current_due_paisa / 100,
  }));
}

// --- Party Ledgers (Customer & Supplier Workspace / Page / Statement) ---

export async function readOwnerCustomerLedgerPage(
  db: D1DatabaseLike,
  { partyId, pageSize = 50 }: { readonly partyId?: unknown; readonly pageSize?: number } = {},
): Promise<{
  readonly party: OwnerCustomerSummaryRecord;
  readonly rows: OwnerCustomerLedgerItem[];
  readonly nextCursor: null;
  readonly hasMore: boolean;
} | null> {
  const detail = await readOwnerCustomerDetail(db, partyId);
  if (!detail) return null;
  const limit = Math.min(Math.max(1, Number(pageSize) || 50), 200);
  const rows = detail.ledger.slice(0, limit);
  return { party: detail.customer, rows, nextCursor: null, hasMore: detail.ledger.length > limit };
}

export async function readOwnerCustomerLedgerStatement(
  db: D1DatabaseLike,
  {
    partyId,
    from = null,
    to = null,
  }: { readonly partyId?: unknown; readonly from?: string | null; readonly to?: string | null } = {},
): Promise<{
  readonly party: OwnerCustomerSummaryRecord;
  readonly from: string;
  readonly to: string;
  readonly rows: OwnerCustomerLedgerItem[];
  readonly closingBalance: number;
} | null> {
  const detail = await readOwnerCustomerDetail(db, partyId);
  if (!detail) return null;
  const rows = detail.ledger.filter((r) => (!from || r.Date >= from) && (!to || r.Date <= to));
  return {
    party: detail.customer,
    from: from || '',
    to: to || '',
    rows,
    closingBalance: detail.customer['Current Due'],
  };
}

export async function readOwnerSupplierLedgerPage(
  db: D1DatabaseLike,
  { partyId, pageSize = 50 }: { readonly partyId?: unknown; readonly pageSize?: number } = {},
): Promise<{
  readonly party: {
    readonly 'Supplier ID': string;
    readonly 'Supplier Name': string;
    readonly Phone: string;
    readonly Address: string;
    readonly 'Current Due': number;
    readonly Status: string;
  };
  readonly rows: SupplierLedgerRow[];
  readonly nextCursor: null;
  readonly hasMore: boolean;
} | null> {
  if (typeof partyId !== 'string' || !SUP_ID.test(partyId)) {
    throw new TypeError('Invalid Supplier ID');
  }
  if (!(await hasTable(db, 'owner_supplier_master'))) return null;
  const sup = await db
    .prepare(`
    SELECT s.supplier_id, p.display_name, p.phone, p.address, s.current_due_paisa, s.status
    FROM owner_supplier_master s
    JOIN parties p ON p.party_id=s.party_id
    WHERE s.supplier_id=? LIMIT 1
  `)
    .bind(partyId)
    .first<SupplierPageDbRow>();
  if (!sup) return null;
  const limit = Math.min(Math.max(1, Number(pageSize) || 50), 200);
  const [hasMvpLedger, hasMvpPay, hasPRet, hasV2Pur, hasV2Pay] = await Promise.all([
    hasTable(db, 'owner_mvp_supplier_ledger'),
    hasTable(db, 'owner_mvp_supplier_cash_payment_receipts'),
    hasTable(db, 'owner_purchase_returns'),
    hasTable(db, 'owner_v2_purchases'),
    hasTable(db, 'owner_v2_supplier_payments'),
  ]);
  const [purRows, mvpPayRows, pRetRows, v2PurRows, v2PayRows] = await Promise.all([
    hasMvpLedger
      ? (
          await db
            .prepare(`
          SELECT l.purchase_sequence, l.debit_paisa, l.credit_paisa, l.entry_type, r.purchase_date, r.created_at_ms
          FROM owner_mvp_supplier_ledger l
          JOIN owner_mvp_purchase_receipts r ON r.sequence=l.purchase_sequence
          WHERE l.supplier_id=? ORDER BY l.purchase_sequence DESC LIMIT ?
        `)
            .bind(partyId, limit)
            .all<{
              readonly purchase_sequence: number;
              readonly debit_paisa: number;
              readonly credit_paisa: number;
              readonly entry_type?: string | null;
              readonly purchase_date: string;
              readonly created_at_ms?: number | null;
            }>()
        )?.results || []
      : [],
    hasMvpPay
      ? (
          await db
            .prepare(`
          SELECT sequence, paid_date, paid_paisa, note_text, created_at_ms
          FROM owner_mvp_supplier_cash_payment_receipts
          WHERE supplier_id=? ORDER BY sequence DESC LIMIT ?
        `)
            .bind(partyId, limit)
            .all<{
              readonly sequence: number;
              readonly paid_date: string;
              readonly paid_paisa?: number | null;
              readonly note_text?: string | null;
              readonly created_at_ms?: number | null;
            }>()
        )?.results || []
      : [],
    hasPRet
      ? (
          await db
            .prepare(`
          SELECT return_id, return_date, total_paisa, reason_text, created_at_ms
          FROM owner_purchase_returns
          WHERE supplier_id=? AND status='Active' AND refund_method='Supplier Credit'
          ORDER BY sequence DESC LIMIT ?
        `)
            .bind(partyId, limit)
            .all<{
              readonly return_id: string;
              readonly return_date: string;
              readonly total_paisa?: number | null;
              readonly reason_text?: string | null;
              readonly created_at_ms?: number | null;
            }>()
        )?.results || []
      : [],
    hasV2Pur
      ? (
          await db
            .prepare(`
          SELECT purchase_id, purchase_date, total_paisa, paid_paisa, payment_method, notes_text, created_at_ms
          FROM owner_v2_purchases
          WHERE supplier_id=? AND status='Posted'
          ORDER BY sequence DESC LIMIT ?
        `)
            .bind(partyId, limit)
            .all<{
              readonly purchase_id: string;
              readonly purchase_date: string;
              readonly total_paisa?: number | null;
              readonly paid_paisa?: number | null;
              readonly payment_method?: string | null;
              readonly notes_text?: string | null;
              readonly created_at_ms?: number | null;
            }>()
        )?.results || []
      : [],
    hasV2Pay
      ? (
          await db
            .prepare(`
          SELECT payment_id, paid_date, amount_paisa, discount_paisa, payment_method, notes_text, created_at_ms
          FROM owner_v2_supplier_payments
          WHERE supplier_id=? AND status='Posted'
          ORDER BY sequence DESC LIMIT ?
        `)
            .bind(partyId, limit)
            .all<{
              readonly payment_id: string;
              readonly paid_date: string;
              readonly amount_paisa?: number | null;
              readonly discount_paisa?: number | null;
              readonly payment_method?: string | null;
              readonly notes_text?: string | null;
              readonly created_at_ms?: number | null;
            }>()
        )?.results || []
      : [],
  ]);
  const combined: (SupplierLedgerRow & { readonly _sortMs: number })[] = [
    ...purRows.map((r) => ({
      Date: r.purchase_date,
      Type: r.entry_type || 'Purchase',
      Reference: 'PUR-' + String(r.purchase_sequence).padStart(6, '0'),
      Debit: r.debit_paisa / 100,
      Credit: r.credit_paisa / 100,
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...mvpPayRows.map((r) => ({
      Date: r.paid_date,
      Type: 'Supplier Payment',
      Reference: 'SPY-' + String(r.sequence).padStart(6, '0'),
      Debit: 0,
      Credit: Number(r.paid_paisa || 0) / 100,
      Notes: r.note_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...pRetRows.map((r) => ({
      Date: r.return_date,
      Type: 'Purchase Return',
      Reference: r.return_id,
      Debit: 0,
      Credit: Number(r.total_paisa || 0) / 100,
      Notes: r.reason_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...v2PurRows.map((r) => ({
      Date: r.purchase_date,
      Type: 'Purchase',
      Reference: r.purchase_id,
      Debit: Number(r.total_paisa || 0) / 100,
      Credit: Number(r.paid_paisa || 0) / 100,
      Notes: r.notes_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
    ...v2PayRows.map((r) => ({
      Date: r.paid_date,
      Type: 'Supplier Payment',
      Reference: r.payment_id,
      Debit: 0,
      Credit: (Number(r.amount_paisa || 0) + Number(r.discount_paisa || 0)) / 100,
      Notes: r.notes_text || '',
      _sortMs: Number(r.created_at_ms || 0),
    })),
  ];
  combined.sort((a, b) =>
    b.Date === a.Date
      ? b._sortMs - a._sortMs
      : String(b.Date || '').localeCompare(String(a.Date || '')),
  );
  const hasMore = combined.length > limit;
  const rows: SupplierLedgerRow[] = combined.slice(0, limit).map(({ _sortMs: _ignored, ...rest }) => rest);
  return {
    party: {
      'Supplier ID': sup.supplier_id,
      'Supplier Name': sup.display_name,
      Phone: sup.phone || '',
      Address: sup.address || '',
      'Current Due': sup.current_due_paisa / 100,
      Status: sup.status,
    },
    rows,
    nextCursor: null,
    hasMore,
  };
}

export async function readOwnerSupplierLedgerStatement(
  db: D1DatabaseLike,
  {
    partyId,
    from = null,
    to = null,
  }: { readonly partyId?: unknown; readonly from?: string | null; readonly to?: string | null } = {},
): Promise<{
  readonly party: {
    readonly 'Supplier ID': string;
    readonly 'Supplier Name': string;
    readonly Phone: string;
    readonly Address: string;
    readonly 'Current Due': number;
    readonly Status: string;
  };
  readonly from: string;
  readonly to: string;
  readonly rows: SupplierLedgerRow[];
  readonly closingBalance: number;
} | null> {
  const page = await readOwnerSupplierLedgerPage(db, { partyId, pageSize: 200 });
  if (!page) return null;
  const rows = page.rows.filter((r) => (!from || r.Date >= from) && (!to || r.Date <= to));
  return {
    party: page.party,
    from: from || '',
    to: to || '',
    rows,
    closingBalance: page.party['Current Due'],
  };
}
