/**
 * M06/M07 Owner POS Sales Rules — Atomic V2 Sale Edit, Customer Auto-Creation &
 * Duplicate-Phone Linking, Overpayment Advance, Explicit Customer Credit & Cash-Only Session.
 *
 * Enforces SQL-time shop_identity + Owner/Staff write authority, exact integer paisa /
 * micro-unit math, and Run 2 D1 static await safety (all D1 calls directly awaited).
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type BatchCapableShopD1Database,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import {
  formatLotId,
  parseLotId,
  type LotIdentifier,
  type LotOrigin,
} from './m05-lot-pricing-and-draws.ts';

export const AUTO_SAVE_CUSTOMERS_SETTING_KEY = 'Auto-Save Customers From All Sales';

const V2_INV_RE = /^INV-V2-[A-Za-z0-9_-]{3,40}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAISA = 1_000_000_000_000;
const MAX_MICRO = 1_000_000_000_000;
const MICRO = 1_000_000;

interface RuleDbRow {
  readonly [key: string]: unknown;
  readonly allowed?: number;
  readonly ok?: number;
  readonly mx?: number | null;
  readonly value?: unknown;
  readonly sequence?: number;
  readonly party_id?: string;
  readonly customer_id?: string;
  readonly display_name?: string;
  readonly phone?: string;
  readonly address?: string;
  readonly role?: string;
  readonly status?: string;
  readonly invoice_id?: string;
  readonly sale_date?: string;
  readonly customer_name?: string;
  readonly customer_phone?: string;
  readonly customer_address?: string;
  readonly subtotal_paisa?: number;
  readonly discount_paisa?: number;
  readonly total_paisa?: number;
  readonly paid_paisa?: number;
  readonly due_paisa?: number;
  readonly cogs_paisa?: number;
  readonly payment_method?: string;
  readonly payments_json?: string;
  readonly notes_text?: string;
  readonly backdate_reason?: string;
  readonly created_at_ms?: number;
  readonly line_number?: number;
  readonly product_id?: string;
  readonly product_name?: string;
  readonly unit_name?: string;
  readonly quantity_micro?: number;
  readonly unit_price_paisa?: number;
  readonly unit_cost_paisa?: number;
  readonly line_total_paisa?: number;
  readonly serial_number?: string;
  readonly lot_origin?: string;
  readonly lot_sequence?: number;
  readonly qty_micro?: number;
  readonly received_micro?: number;
  readonly returned_micro?: number;
  readonly purchased_on?: string;
  readonly purchase_price_text?: string;
  readonly batch_id?: string;
  readonly items_json?: string;
  readonly account_id?: string;
  readonly cash_sequence?: number;
  readonly opening_paisa?: number;
  readonly signed_opening_paisa?: number;
  readonly net_ledger_paisa?: number;
}

export interface DuplicatePhonePartyMatch {
  readonly partyId: string;
  readonly customerId: string;
  readonly displayName: string;
  readonly phone: string;
  readonly address: string;
  readonly roles: readonly string[];
  readonly willAddCustomerRole: boolean;
}

export interface SaleCustomerAuthLike {
  readonly db: BatchCapableShopD1Database;
  readonly sql: string;
  readonly bindings: readonly unknown[];
}

export type SaleCustomerResolutionResult =
  | {
      readonly status: 'ok';
      readonly customerId: string;
      readonly partyId: string;
      readonly customerName: string;
      readonly customerPhone: string;
      readonly customerAddress: string;
      readonly createdCustomer: boolean;
      readonly addedCustomerRole: boolean;
      readonly buildStmts: (guardSql: string, guardBinds: readonly unknown[]) => D1PreparedStatementLike[];
    }
  | {
      readonly status: 'customer-required';
      readonly message: string;
    }
  | {
      readonly status: 'duplicate-phone';
      readonly message: string;
      readonly match: DuplicatePhonePartyMatch;
    }
  | {
      readonly status: 'denied';
    }
  | {
      readonly status: 'invalid';
      readonly message: string;
    };

export interface ParsedSalePaymentLeg {
  readonly method: string;
  readonly bankAccountId: string;
  readonly accountLabel: string;
  readonly amountPaisa: number;
}

function clean(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (s.length > maxLen || /[\u0000-\u001f\u007f]/.test(s)) return null;
  return s;
}

function toPaisa(value: unknown, { allowZero = true }: { readonly allowZero?: boolean } = {}): number | null {
  if (value === undefined || value === null || value === '') return allowZero ? 0 : null;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  const paisa = Math.round(n * 100);
  if (!Number.isSafeInteger(paisa) || paisa > MAX_PAISA) return null;
  if (!allowZero && paisa <= 0) return null;
  return paisa;
}

function toMicro(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  const micro = Math.round(n * MICRO);
  if (!Number.isSafeInteger(micro) || micro <= 0 || micro > MAX_MICRO) return null;
  return micro;
}

function paisaToTk(paisa: unknown): number {
  return Math.round(Number(paisa || 0)) / 100;
}

function formatPaisaText(paisa: unknown): string {
  const p = Math.max(0, Math.round(Number(paisa || 0)));
  return `${Math.floor(p / 100)}.${String(p % 100).padStart(2, '0')}`;
}

export function isCashPaymentMethod(method: unknown): boolean {
  const m = String(method || '').trim().toLowerCase();
  return !m || m === 'cash';
}

export function isCustomerCreditMethod(method: unknown): boolean {
  const m = String(method || '').trim().toLowerCase();
  return m === 'customer credit' || m === 'store credit' || m === 'advance' || m === 'customer advance';
}

export function normalizePhoneDigits(phone: unknown): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('8801')) return '0' + digits.slice(3);
  return digits;
}

function isWalkInName(name: string): boolean {
  const low = name.trim().toLowerCase();
  return !low || low === 'walk-in' || low === 'walk-in customer' || low === 'walkin';
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(name)
      .first<RuleDbRow>();
    return row?.ok === 1;
  } catch {
    return false;
  }
}

export async function isAutoSaveCustomersEnabled(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind(AUTO_SAVE_CUSTOMERS_SETTING_KEY)
      .first<RuleDbRow>();
    const raw = String(row?.value ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
  } catch {
    return false;
  }
}

async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT value FROM settings WHERE key = 'Require Cash Session' LIMIT 1")
      .first<RuleDbRow>();
    const raw = String(row?.value ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
  } catch {
    return false;
  }
}

async function getOpenCashSessionSeq(db: D1DatabaseLike): Promise<number | null> {
  if (!(await hasTable(db, 'owner_mvp_cash_sessions'))) return null;
  const row = await db
    .prepare("SELECT sequence FROM owner_mvp_cash_sessions WHERE status = 'Open' ORDER BY sequence DESC LIMIT 1")
    .first<RuleDbRow>();
  return typeof row?.sequence === 'number' && Number.isSafeInteger(row.sequence) ? row.sequence : null;
}

async function resolveBankAccountInfo(
  db: D1DatabaseLike,
  candidateId: string,
  accountLabel: string,
  { allowInactive = false }: { readonly allowInactive?: boolean } = {},
): Promise<{ readonly id: string; readonly status: string }> {
  if (!(await hasTable(db, 'owner_bank_accounts'))) return { id: '', status: '' };
  if (candidateId) {
    const byId = allowInactive
      ? await db
          .prepare('SELECT account_id, status FROM owner_bank_accounts WHERE account_id = ? LIMIT 1')
          .bind(candidateId)
          .first<RuleDbRow>()
      : await db
          .prepare("SELECT account_id, status FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active' LIMIT 1")
          .bind(candidateId)
          .first<RuleDbRow>();
    if (byId?.account_id) {
      return { id: String(byId.account_id), status: String(byId.status || 'Active') };
    }
    return { id: '', status: '' };
  }
  if (accountLabel) {
    const byName = allowInactive
      ? await db
          .prepare('SELECT account_id, status FROM owner_bank_accounts WHERE lower(account_name) = lower(?) LIMIT 1')
          .bind(accountLabel)
          .first<RuleDbRow>()
      : await db
          .prepare("SELECT account_id, status FROM owner_bank_accounts WHERE lower(account_name) = lower(?) AND status = 'Active' LIMIT 1")
          .bind(accountLabel)
          .first<RuleDbRow>();
    if (byName?.account_id) {
      return { id: String(byName.account_id), status: String(byName.status || 'Active') };
    }
  }
  return { id: '', status: '' };
}

const rangeHighWater = new WeakMap<object, { party: number; customer: number }>();

async function nextPartyAndCustomerIds(
  db: D1DatabaseLike,
  needParty: boolean,
  needCustomer: boolean,
): Promise<{ readonly partyId: string; readonly customerId: string }> {
  let hw = rangeHighWater.get(db);
  if (!hw) {
    hw = { party: 500000, customer: 500000 };
    rangeHighWater.set(db, hw);
  }
  let partyId = '';
  if (needParty) {
    const row = await db
      .prepare("SELECT MAX(CAST(substr(party_id, 5) AS INTEGER)) AS mx FROM parties WHERE party_id GLOB 'PTY-5[0-9][0-9][0-9][0-9][0-9]'")
      .first<RuleDbRow>();
    const dbMax = typeof row?.mx === 'number' && Number.isSafeInteger(row.mx) && row.mx >= 500000 ? row.mx : 500000;
    const next = Math.max(dbMax, hw.party) + 1;
    hw.party = next;
    partyId = 'PTY-' + String(next).padStart(6, '0');
  }
  let customerId = '';
  if (needCustomer) {
    const row = await db
      .prepare("SELECT MAX(CAST(substr(customer_id, 5) AS INTEGER)) AS mx FROM owner_customer_master WHERE customer_id GLOB 'CUS-5[0-9][0-9][0-9][0-9][0-9]'")
      .first<RuleDbRow>();
    const dbMax = typeof row?.mx === 'number' && Number.isSafeInteger(row.mx) && row.mx >= 500000 ? row.mx : 500000;
    const next = Math.max(dbMax, hw.customer) + 1;
    hw.customer = next;
    customerId = 'CUS-' + String(next).padStart(6, '0');
  }
  return { partyId, customerId };
}

/**
 * Finds an existing ACTIVE party matching normalized phone digits (`>= 6` digits).
 * Includes current roles and linked `customer_id` (empty if party is only Supplier/Vendor).
 */
export async function findExistingPartyByPhone(
  db: D1DatabaseLike,
  phone: string,
): Promise<DuplicatePhonePartyMatch | null> {
  const target = normalizePhoneDigits(phone);
  if (target.length < 6) return null;
  if (!(await hasTable(db, 'parties'))) return null;

  const hasCustomerMaster = await hasTable(db, 'owner_customer_master');
  const hasRoles = await hasTable(db, 'party_roles');
  const rows =
    (
      await db
        .prepare("SELECT party_id, display_name, phone, address FROM parties WHERE status = 'ACTIVE' AND length(trim(phone)) >= 6 LIMIT 1000")
        .all<RuleDbRow>()
    )?.results || [];

  const matched = rows.find((r) => normalizePhoneDigits(r.phone) === target);
  if (!matched?.party_id) return null;

  const partyId = String(matched.party_id);
  const roles: string[] = [];
  if (hasRoles) {
    const roleRows =
      (
        await db
          .prepare("SELECT role FROM party_roles WHERE party_id = ? AND status = 'ACTIVE'")
          .bind(partyId)
          .all<RuleDbRow>()
      )?.results || [];
    for (const rr of roleRows) {
      if (rr.role) roles.push(String(rr.role));
    }
  }
  let customerId = '';
  if (hasCustomerMaster) {
    const cusRow = await db
      .prepare('SELECT customer_id FROM owner_customer_master WHERE party_id = ? LIMIT 1')
      .bind(partyId)
      .first<RuleDbRow>();
    if (cusRow?.customer_id) customerId = String(cusRow.customer_id);
  }
  return {
    partyId,
    customerId,
    displayName: String(matched.display_name || ''),
    phone: String(matched.phone || ''),
    address: String(matched.address || ''),
    roles,
    willAddCustomerRole: !customerId,
  };
}

/**
 * Reads customer's current available advance / store credit balance in paisa
 * (positive when `netDue < 0`, matching `m03-owner-party-counter.ts`).
 */
export async function readCustomerAdvanceBalancePaisa(
  db: D1DatabaseLike,
  customerId: string,
  { excludeSaleInvoiceId = '' }: { readonly excludeSaleInvoiceId?: string } = {},
): Promise<number> {
  if (!customerId || !(await hasTable(db, 'owner_customer_master'))) return 0;
  const cus = await db
    .prepare('SELECT opening_paisa, current_due_paisa FROM owner_customer_master WHERE customer_id = ? LIMIT 1')
    .bind(customerId)
    .first<RuleDbRow>();
  if (!cus) return 0;

  let openingPaisa = Number(cus.opening_paisa || 0);
  if (await hasTable(db, 'owner_customer_openings')) {
    const op = await db
      .prepare('SELECT signed_opening_paisa FROM owner_customer_openings WHERE customer_id = ? LIMIT 1')
      .bind(customerId)
      .first<RuleDbRow>();
    if (op && typeof op.signed_opening_paisa === 'number') {
      openingPaisa = op.signed_opening_paisa;
    }
  }

  let ledgerNet = 0;
  if (await hasTable(db, 'owner_customer_ledger')) {
    const row = excludeSaleInvoiceId
      ? await db
          .prepare(`
            SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS net_ledger_paisa
            FROM owner_customer_ledger
            WHERE customer_id = ? AND status = 'Active'
              AND NOT (invoice_id = ? AND (entry_type = 'Sale' OR entry_id LIKE 'CLD-SA-%'))
          `)
          .bind(customerId, excludeSaleInvoiceId)
          .first<RuleDbRow>()
      : await db
          .prepare(`
            SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS net_ledger_paisa
            FROM owner_customer_ledger
            WHERE customer_id = ? AND status = 'Active'
          `)
          .bind(customerId)
          .first<RuleDbRow>();
    ledgerNet = Number(row?.net_ledger_paisa || 0);
  }

  const netDuePaisa = openingPaisa + ledgerNet;
  return netDuePaisa < 0 ? Math.abs(netDuePaisa) : 0;
}

/**
 * Resolves, links, or prepares atomic Customer Party creation for POS sales & edits
 * per Rules 1, 2A, 3A, 4A, 5bB, and 12A.
 */
export async function prepareSaleCustomerResolution(
  auth: SaleCustomerAuthLike,
  {
    rawCustomerId = '',
    linkExistingPartyId = '',
    customerName = 'Walk-in Customer',
    customerPhone = '',
    customerAddress = '',
    autoCreateWhenNamed = false,
    requireCustomerAccount = false,
    allowDuplicatePhone = false,
    nowMs = Date.now(),
  }: {
    readonly rawCustomerId?: string;
    readonly linkExistingPartyId?: string;
    readonly customerName?: string;
    readonly customerPhone?: string;
    readonly customerAddress?: string;
    readonly autoCreateWhenNamed?: boolean;
    readonly requireCustomerAccount?: boolean;
    readonly allowDuplicatePhone?: boolean;
    readonly nowMs?: number;
  },
): Promise<SaleCustomerResolutionResult> {
  const db = auth.db;
  const hasParties = await hasTable(db, 'parties');
  const hasRoles = await hasTable(db, 'party_roles');
  const hasCustomerMaster = await hasTable(db, 'owner_customer_master');
  const hasProfiles = await hasTable(db, 'owner_party_profiles');
  const nowIso = new Date(nowMs).toISOString();

  // 1. Explicit customerId / partyId or explicit 1-click linkExistingPartyId
  const targetId = linkExistingPartyId || rawCustomerId;
  if (targetId && hasCustomerMaster) {
    const existingCus = await db
      .prepare('SELECT customer_id, party_id FROM owner_customer_master WHERE customer_id = ? OR party_id = ? LIMIT 1')
      .bind(targetId, targetId)
      .first<RuleDbRow>();
    if (existingCus?.customer_id) {
      const cid = String(existingCus.customer_id);
      const pid = String(existingCus.party_id || '');
      let finalName = customerName;
      let finalPhone = customerPhone;
      let finalAddr = customerAddress;
      if (hasParties && pid) {
        const pRow = await db
          .prepare('SELECT display_name, phone, address FROM parties WHERE party_id = ? LIMIT 1')
          .bind(pid)
          .first<RuleDbRow>();
        if (pRow?.display_name && isWalkInName(finalName)) finalName = String(pRow.display_name);
        if (pRow?.phone && !finalPhone) finalPhone = String(pRow.phone);
        if (pRow?.address && !finalAddr) finalAddr = String(pRow.address);
      }
      return {
        status: 'ok',
        customerId: cid,
        partyId: pid,
        customerName: finalName || 'Walk-in Customer',
        customerPhone: finalPhone,
        customerAddress: finalAddr,
        createdCustomer: false,
        addedCustomerRole: false,
        buildStmts: () => [],
      };
    }

    // Target is an existing Party (e.g. Supplier/Vendor) without Customer role yet -> Rule 3A upgrade
    if (hasParties) {
      const partyRow = await db
        .prepare("SELECT party_id, display_name, phone, address FROM parties WHERE party_id = ? AND status = 'ACTIVE' LIMIT 1")
        .bind(targetId)
        .first<RuleDbRow>();
      if (partyRow?.party_id) {
        const pid = String(partyRow.party_id);
        const { customerId: newCusId } = await nextPartyAndCustomerIds(db, false, true);
        return {
          status: 'ok',
          customerId: newCusId,
          partyId: pid,
          customerName: !isWalkInName(customerName) ? customerName : String(partyRow.display_name || 'Customer'),
          customerPhone: customerPhone || String(partyRow.phone || ''),
          customerAddress: customerAddress || String(partyRow.address || ''),
          createdCustomer: false,
          addedCustomerRole: true,
          buildStmts: (guardSql, guardBinds) => {
            const stmts: D1PreparedStatementLike[] = [];
            if (hasRoles) {
              stmts.push(
                db
                  .prepare(`
                    INSERT INTO party_roles(party_id, role, status, created_at)
                    SELECT ?, 'Customer', 'ACTIVE', ?
                    WHERE ${auth.sql} AND ${guardSql}
                      AND NOT EXISTS(SELECT 1 FROM party_roles WHERE party_id = ? AND role = 'Customer')
                  `)
                  .bind(pid, nowIso, ...auth.bindings, ...guardBinds, pid),
              );
            }
            stmts.push(
              db
                .prepare(`
                  INSERT INTO owner_customer_master(
                    customer_id, party_id, father_name, relation_type, notes,
                    opening_paisa, current_due_paisa, status, created_at_ms
                  )
                  SELECT ?, ?, '', 'Father', '', 0, 0, 'Active', ?
                  WHERE ${auth.sql} AND ${guardSql}
                    AND NOT EXISTS(SELECT 1 FROM owner_customer_master WHERE party_id = ?)
                `)
                .bind(newCusId, pid, nowMs, ...auth.bindings, ...guardBinds, pid),
            );
            return stmts;
          },
        };
      }
      if (linkExistingPartyId) {
        return { status: 'invalid', message: 'Selected existing party was not found or is inactive.' };
      }
    }
  }

  // 2. Inline Name + Phone auto-create check (Rules 1, 2A, 3A, 4A)
  const hasNamedInline = !isWalkInName(customerName) && customerPhone.trim().length >= 4;
  if (!hasNamedInline) {
    if (requireCustomerAccount) {
      return {
        status: 'customer-required',
        message: 'Enter customer name and phone, or select an existing customer.',
      };
    }
    return {
      status: 'ok',
      customerId: '',
      partyId: '',
      customerName: customerName || 'Walk-in Customer',
      customerPhone,
      customerAddress,
      createdCustomer: false,
      addedCustomerRole: false,
      buildStmts: () => [],
    };
  }

  if (!autoCreateWhenNamed && !requireCustomerAccount) {
    // Walk-in Paid sale with typed Name/Phone and Auto-Save OFF -> save on invoice only (Rule 1)
    return {
      status: 'ok',
      customerId: '',
      partyId: '',
      customerName,
      customerPhone,
      customerAddress,
      createdCustomer: false,
      addedCustomerRole: false,
      buildStmts: () => [],
    };
  }

  if (!hasParties || !hasCustomerMaster) {
    return {
      status: 'ok',
      customerId: '',
      partyId: '',
      customerName,
      customerPhone,
      customerAddress,
      createdCustomer: false,
      addedCustomerRole: false,
      buildStmts: () => [],
    };
  }

  // Rule 3A: Duplicate phone check before creating a new Party (enforce SQL auth gate first so invalid tokens cannot enumerate Party PII)
  if (!allowDuplicatePhone) {
    const gate = await db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<RuleDbRow>();
    if (gate?.allowed !== 1) return { status: 'denied' };
    const dup = await findExistingPartyByPhone(db, customerPhone);
    if (dup) {
      return {
        status: 'duplicate-phone',
        match: dup,
        message: `Existing party found (${dup.displayName} · ${dup.phone}). Confirm linking this sale to them.`,
      };
    }
  }

  // Atomically create Party + Customer role + owner_customer_master inside the sale batch
  const { partyId: newPartyId, customerId: newCusId } = await nextPartyAndCustomerIds(db, true, true);
  return {
    status: 'ok',
    customerId: newCusId,
    partyId: newPartyId,
    customerName,
    customerPhone,
    customerAddress,
    createdCustomer: true,
    addedCustomerRole: false,
    buildStmts: (guardSql, guardBinds) => {
      const stmts: D1PreparedStatementLike[] = [
        db
          .prepare(`
            INSERT INTO parties(party_id, display_name, party_kind, phone, address, status, created_at, updated_at)
            SELECT ?, ?, 'UNKNOWN', ?, ?, 'ACTIVE', ?, ?
            WHERE ${auth.sql} AND ${guardSql}
              AND NOT EXISTS(SELECT 1 FROM parties WHERE party_id = ?)
          `)
          .bind(newPartyId, customerName, customerPhone, customerAddress, nowIso, nowIso, ...auth.bindings, ...guardBinds, newPartyId),
      ];
      if (hasProfiles) {
        stmts.push(
          db
            .prepare(`
              INSERT INTO owner_party_profiles(party_id, name_bn, notes, updated_at_ms)
              SELECT ?, '', '', ?
              WHERE ${auth.sql} AND ${guardSql}
                AND NOT EXISTS(SELECT 1 FROM owner_party_profiles WHERE party_id = ?)
            `)
            .bind(newPartyId, nowMs, ...auth.bindings, ...guardBinds, newPartyId),
        );
      }
      if (hasRoles) {
        stmts.push(
          db
            .prepare(`
              INSERT INTO party_roles(party_id, role, status, created_at)
              SELECT ?, 'Customer', 'ACTIVE', ?
              WHERE ${auth.sql} AND ${guardSql}
                AND NOT EXISTS(SELECT 1 FROM party_roles WHERE party_id = ? AND role = 'Customer')
            `)
            .bind(newPartyId, nowIso, ...auth.bindings, ...guardBinds, newPartyId),
        );
      }
      stmts.push(
        db
          .prepare(`
            INSERT INTO owner_customer_master(
              customer_id, party_id, father_name, relation_type, notes,
              opening_paisa, current_due_paisa, status, created_at_ms
            )
            SELECT ?, ?, '', 'Father', '', 0, 0, 'Active', ?
            WHERE ${auth.sql} AND ${guardSql}
              AND NOT EXISTS(SELECT 1 FROM owner_customer_master WHERE customer_id = ?)
          `)
          .bind(newCusId, newPartyId, nowMs, ...auth.bindings, ...guardBinds, newCusId),
      );
      return stmts;
    },
  };
}

/**
 * Computes active returned quantities per product and active return batch IDs for an invoice.
 */
async function readActiveReturnsForInvoice(
  db: D1DatabaseLike,
  invoiceId: string,
): Promise<{
  readonly activeReturnBatchIds: string[];
  readonly returnedMicroByProduct: Map<string, number>;
}> {
  const activeReturnBatchIds: string[] = [];
  const returnedMicroByProduct = new Map<string, number>();

  if (!(await hasTable(db, 'owner_return_batches'))) {
    return { activeReturnBatchIds, returnedMicroByProduct };
  }

  const batches =
    (
      await db
        .prepare(`
          SELECT batch_id, invoice_id, items_json
          FROM owner_return_batches
          WHERE status = 'Active'
            AND (invoice_id = ?
              OR (json_type(items_json) = 'array'
                AND EXISTS(SELECT 1 FROM json_each(items_json) j WHERE json_extract(j.value, '$.invoiceId') = ?)))
          ORDER BY created_at_ms ASC
        `)
        .bind(invoiceId, invoiceId)
        .all<RuleDbRow>()
    )?.results || [];

  for (const b of batches) {
    if (b.batch_id) activeReturnBatchIds.push(String(b.batch_id));
    let items: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(String(b.items_json || '[]'));
      if (Array.isArray(parsed)) items = parsed;
    } catch {
      items = [];
    }
    for (const it of items) {
      const itemInv = typeof it?.invoiceId === 'string' && it.invoiceId ? it.invoiceId : String(b.invoice_id || '');
      if (itemInv !== invoiceId) continue;
      const pid = String(it?.productId || '').trim();
      if (!pid) continue;
      const qty = Number(it?.quantity ?? it?.returnQty ?? it?.qty ?? 0);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      const addMicro = Math.round(qty * MICRO);
      returnedMicroByProduct.set(pid, (returnedMicroByProduct.get(pid) || 0) + addMicro);
    }
  }

  return { activeReturnBatchIds, returnedMicroByProduct };
}

/**
 * Rule 7A: Reads the exact historical snapshot of a V2 Sale invoice for Edit Mode,
 * including original drawn `lotId`s, per-line `alreadyReturnedQty`, active return batch links,
 * and whether the original cash session is already closed.
 */
export async function readOwnerSaleForUpdateV2(
  db: D1DatabaseLike | null | undefined,
  invoiceId: string,
) {
  if (!V2_INV_RE.test(invoiceId)) throw new TypeError('Invalid Invoice ID');
  if (!db || !(await hasTable(db, 'owner_v2_sales'))) return null;

  const sale = await db
    .prepare(`
      SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
             customer_address, subtotal_paisa, discount_paisa, total_paisa, paid_paisa,
             due_paisa, cogs_paisa, payment_method, payments_json, notes_text,
             backdate_reason, status, created_at_ms
      FROM owner_v2_sales
      WHERE invoice_id = ? AND status = 'Posted'
      LIMIT 1
    `)
    .bind(invoiceId)
    .first<RuleDbRow>();
  if (!sale) return null;

  const lines =
    (
      await db
        .prepare(`
          SELECT line_number, product_id, product_name, unit_name, quantity_micro,
                 unit_price_paisa, unit_cost_paisa, line_total_paisa, serial_number
          FROM owner_v2_sale_lines
          WHERE sale_sequence = ?
          ORDER BY line_number ASC
        `)
        .bind(sale.sequence)
        .all<RuleDbRow>()
    )?.results || [];

  const drawsByLine = new Map<number, Array<{ lotId: string; qty: number; returnedQty: number; unitCost: number }>>();
  if (await hasTable(db, 'owner_v2_sale_lot_draws')) {
    const drawRows =
      (
        await db
          .prepare(`
            SELECT line_number, lot_origin, lot_sequence, qty_micro, returned_micro, unit_cost_paisa
            FROM owner_v2_sale_lot_draws
            WHERE sale_sequence = ?
            ORDER BY sequence ASC
          `)
          .bind(sale.sequence)
          .all<RuleDbRow>()
      )?.results || [];
    for (const d of drawRows) {
      const ln = Number(d.line_number || 0);
      const origin: LotOrigin = d.lot_origin === 'v1' ? 'v1' : 'v2';
      const lotId = formatLotId(origin, Number(d.lot_sequence || 0));
      const arr = drawsByLine.get(ln) ?? [];
      arr.push({
        lotId,
        qty: Number(d.qty_micro || 0) / MICRO,
        returnedQty: Number(d.returned_micro || 0) / MICRO,
        unitCost: paisaToTk(d.unit_cost_paisa),
      });
      drawsByLine.set(ln, arr);
    }
  }

  const { activeReturnBatchIds, returnedMicroByProduct } = await readActiveReturnsForInvoice(db, invoiceId);
  const remainingReturnByProd = new Map(returnedMicroByProduct);

  let payments: Array<{ method: string; bankAccountId: string; account: string; amount: number }> = [];
  try {
    const parsed = JSON.parse(String(sale.payments_json || '[]'));
    if (Array.isArray(parsed)) {
      payments = parsed.map((p: Record<string, unknown>) => ({
        method: String(p?.method || 'Cash'),
        bankAccountId: String(p?.bankAccountId || ''),
        account: String(p?.accountLabel || p?.account || ''),
        amount: paisaToTk(p?.amountPaisa ?? Math.round(Number(p?.amount || 0) * 100)),
      }));
    }
  } catch {
    payments = [];
  }

  let originalSessionClosed = false;
  if ((await hasTable(db, 'owner_cash_book')) && (await hasTable(db, 'owner_mvp_cash_sessions'))) {
    const cb = await db
      .prepare(`
        SELECT s.status
        FROM owner_cash_book c
        JOIN owner_mvp_cash_sessions s ON s.sequence = c.cash_sequence
        WHERE c.source_id = ? AND c.credit_paisa > 0
        ORDER BY c.sequence ASC LIMIT 1
      `)
      .bind(invoiceId)
      .first<RuleDbRow>();
    if (cb && cb.status && cb.status !== 'Open') originalSessionClosed = true;
  }

  return {
    invoiceId: String(sale.invoice_id),
    date: String(sale.sale_date || dhakaTodayIso(Number(sale.created_at_ms || Date.now()))),
    customerId: String(sale.customer_id || ''),
    customerName: String(sale.customer_name || 'Walk-in Customer'),
    customerPhone: String(sale.customer_phone || ''),
    customerAddress: String(sale.customer_address || ''),
    notes: String(sale.notes_text || ''),
    subtotal: paisaToTk(sale.subtotal_paisa),
    discount: paisaToTk(sale.discount_paisa),
    grandTotal: paisaToTk(sale.total_paisa),
    paid: paisaToTk(sale.paid_paisa),
    due: paisaToTk(sale.due_paisa),
    paymentMethod: String(sale.payment_method || 'Cash'),
    payments,
    activeReturnBatchIds,
    originalSessionClosed,
    items: lines.map((l) => {
      const ln = Number(l.line_number || 0);
      const pid = String(l.product_id || '');
      const qtyMicro = Number(l.quantity_micro || 0);
      const drawnLots = drawsByLine.get(ln) ?? [];
      const drawRetMicro = Math.round(drawnLots.reduce((s, d) => s + d.returnedQty * MICRO, 0));
      let retMicro = drawRetMicro;
      if (retMicro === 0 && pid && (remainingReturnByProd.get(pid) || 0) > 0) {
        const take = Math.min(qtyMicro, remainingReturnByProd.get(pid) || 0);
        retMicro = take;
        remainingReturnByProd.set(pid, (remainingReturnByProd.get(pid) || 0) - take);
      }
      return {
        lineNumber: ln,
        productId: pid,
        productName: String(l.product_name || ''),
        unit: String(l.unit_name || 'pcs'),
        quantity: qtyMicro / MICRO,
        unitPrice: paisaToTk(l.unit_price_paisa),
        unitCost: paisaToTk(l.unit_cost_paisa),
        lineTotal: paisaToTk(l.line_total_paisa),
        serialNumber: String(l.serial_number || ''),
        lotId: drawnLots.length === 1 ? drawnLots[0].lotId : '',
        drawnLots,
        alreadyReturnedQty: Number((retMicro / MICRO).toFixed(6)),
      };
    }),
  };
}

function parseSaleLegs(
  rawPayments: unknown,
  fallbackMethod: unknown,
  fallbackBankId: unknown,
  fallbackAmountPaisa: number,
): ParsedSalePaymentLeg[] | null {
  const legs: ParsedSalePaymentLeg[] = [];
  if (Array.isArray(rawPayments) && rawPayments.length > 0) {
    if (rawPayments.length > 10) return null;
    for (const p of rawPayments) {
      if (!p || typeof p !== 'object') return null;
      const rec = p as Record<string, unknown>;
      const amt = toPaisa(rec.amount ?? rec.amountTk ?? (rec.amountPaisa !== undefined ? Number(rec.amountPaisa) / 100 : undefined), { allowZero: true });
      if (amt === null) return null;
      if (amt === 0) continue;
      const method = clean(String(rec.method ?? 'Cash'), 40) || 'Cash';
      const bankAccountId = clean(String(rec.bankAccountId ?? rec.accountId ?? ''), 40) || '';
      const accountLabel = clean(String(rec.account ?? rec.accountLabel ?? rec.accountName ?? ''), 80) || '';
      legs.push({ method, bankAccountId, accountLabel, amountPaisa: amt });
    }
  } else if (Array.isArray(rawPayments) && rawPayments.length === 0) {
    return [];
  }
  if (legs.length === 0 && fallbackAmountPaisa > 0) {
    const method = clean(String(fallbackMethod || 'Cash'), 40) || 'Cash';
    const bankAccountId = clean(String(fallbackBankId || ''), 40) || '';
    legs.push({ method, bankAccountId, accountLabel: '', amountPaisa: fallbackAmountPaisa });
  }
  return legs;
}

/**
 * Rules 7A, 8A, 9A, 10A, 11a (Modified), 11bA, 12A:
 * Atomically updates a Posted V2 Sale invoice inside one D1 batch.
 */
export async function updateOwnerSaleV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    invoiceId,
    payload: rawPayload,
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly invoiceId?: unknown;
    readonly payload?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  if (typeof invoiceId !== 'string' || !V2_INV_RE.test(invoiceId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid V2 invoiceId and update payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawReasonInput = clean(payload.reason ?? payload.editReason ?? '', 250);
  if (rawReasonInput === null) return { status: 'invalid', message: 'Invalid edit reason.' };
  const hasExplicitReason = rawReasonInput.length > 0;
  const reason = hasExplicitReason ? rawReasonInput : 'Sale edited';

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  // Pre-auth SQL gate before reading sale/return/party state (prevents status & PII oracles; final batch still enforces auth.sql)
  const preAuthGate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<RuleDbRow>();
  if (preAuthGate?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_v2_sales'))) {
    return { status: 'not-found', message: 'Sales V2 table not enabled.' };
  }

  const sale = await auth.db
    .prepare(`
      SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
             customer_address, subtotal_paisa, discount_paisa, total_paisa, paid_paisa,
             due_paisa, cogs_paisa, payment_method, payments_json, notes_text,
             backdate_reason, status, created_at_ms
      FROM owner_v2_sales
      WHERE invoice_id = ?
      LIMIT 1
    `)
    .bind(invoiceId)
    .first<RuleDbRow>();

  if (!sale) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first<RuleDbRow>();
    return gate?.allowed === 1 ? { status: 'not-found', message: 'Sale invoice not found.' } : { status: 'denied' };
  }
  if (sale.status !== 'Posted') {
    return { status: 'conflict', message: 'Voided sale invoices cannot be edited.' };
  }

  const saleSeq = Number(sale.sequence);
  const oldLines =
    (
      await auth.db
        .prepare(`
          SELECT line_number, product_id, product_name, unit_name, quantity_micro,
                 unit_price_paisa, unit_cost_paisa, line_total_paisa, serial_number
          FROM owner_v2_sale_lines
          WHERE sale_sequence = ?
          ORDER BY line_number ASC
        `)
        .bind(saleSeq)
        .all<RuleDbRow>()
    )?.results || [];

  const hasProducts = await hasTable(auth.db, 'products');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');
  const hasSerials = await hasTable(auth.db, 'owner_product_serials');
  const hasEditLog = await hasTable(auth.db, 'owner_transaction_edit_log');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const oldDraws = hasSaleLotDraws
    ? (
        await auth.db
          .prepare(`
            SELECT sequence, line_number, product_id, lot_origin, lot_sequence,
                   qty_micro, returned_micro, unit_cost_paisa, unit_sell_paisa
            FROM owner_v2_sale_lot_draws
            WHERE sale_sequence = ?
            ORDER BY sequence ASC
          `)
          .bind(saleSeq)
          .all<RuleDbRow>()
      )?.results || []
    : [];

  // Parse edited items (or keep existing lines if metadata/payment-only edit)
  const rawItems = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.lines)
      ? payload.lines
      : null;

  const newLines: Array<{
    lineNumber: number;
    productId: string;
    productName: string;
    unitName: string;
    qtyMicro: number;
    unitPricePaisa: number;
    unitCostPaisa: number;
    lineTotalPaisa: number;
    serialNumber: string;
    preferredLot: LotIdentifier | null;
  }> = [];

  if (rawItems !== null) {
    if (rawItems.length < 1 || rawItems.length > 100) {
      return { status: 'invalid', message: 'Edited sale must contain 1–100 line items.' };
    }
    for (let i = 0; i < rawItems.length; i += 1) {
      const it = rawItems[i] as Record<string, unknown> | null;
      if (!it || typeof it !== 'object') return { status: 'invalid', message: `Invalid line item at index ${i}.` };
      const productId = clean(String(it.productId ?? it.product_id ?? ''), 48);
      const productName = clean(String(it.name ?? it.productName ?? ''), 180) || productId;
      const unitName = clean(String(it.unit ?? it.unitName ?? 'pcs'), 32) || 'pcs';
      const serialNumber = clean(String(it.serialNumber ?? it.serial ?? ''), 120);
      const preferredLot = parseLotId(it.lotId ?? it.lot_id ?? null);
      const qtyMicro = toMicro(it.qty ?? it.quantity);
      const unitPricePaisa = toPaisa(it.rate ?? it.unitPrice ?? it.price, { allowZero: true });
      if (productId === null || !productName || serialNumber === null || qtyMicro === null || unitPricePaisa === null) {
        return { status: 'invalid', message: `Invalid product, quantity, or price at line ${i + 1}.` };
      }
      const computedLine = Math.round((qtyMicro / MICRO) * unitPricePaisa);
      const lineTotalPaisa = it.lineTotal !== undefined ? toPaisa(it.lineTotal, { allowZero: true }) : computedLine;
      if (lineTotalPaisa === null) return { status: 'invalid', message: `Invalid lineTotal at line ${i + 1}.` };
      newLines.push({
        lineNumber: i + 1,
        productId,
        productName,
        unitName,
        qtyMicro,
        unitPricePaisa,
        unitCostPaisa: 0,
        lineTotalPaisa,
        serialNumber,
        preferredLot,
      });
    }
  } else {
    for (const l of oldLines) {
      newLines.push({
        lineNumber: Number(l.line_number || 0),
        productId: String(l.product_id || ''),
        productName: String(l.product_name || ''),
        unitName: String(l.unit_name || 'pcs'),
        qtyMicro: Number(l.quantity_micro || 0),
        unitPricePaisa: Number(l.unit_price_paisa || 0),
        unitCostPaisa: Number(l.unit_cost_paisa || 0),
        lineTotalPaisa: Number(l.line_total_paisa || 0),
        serialNumber: String(l.serial_number || ''),
        preferredLot: null,
      });
    }
  }

  // Rule 11a Modified: Lock already-returned items (block price edit or reduction below sold/returned qty),
  // while allowing edits to non-returned lines and quantity increases on returned items.
  const { activeReturnBatchIds, returnedMicroByProduct } = await readActiveReturnsForInvoice(auth.db, invoiceId);
  if (returnedMicroByProduct.size > 0 && rawItems !== null) {
    const oldQtyByProd = new Map<string, number>();
    const oldPriceByProd = new Map<string, number>();
    for (const ol of oldLines) {
      const pid = String(ol.product_id || '');
      if (!pid) continue;
      oldQtyByProd.set(pid, (oldQtyByProd.get(pid) || 0) + Number(ol.quantity_micro || 0));
      if (!oldPriceByProd.has(pid)) oldPriceByProd.set(pid, Number(ol.unit_price_paisa || 0));
    }
    const newQtyByProd = new Map<string, number>();
    const newPricesByProd = new Map<string, Set<number>>();
    for (const nl of newLines) {
      if (!nl.productId) continue;
      newQtyByProd.set(nl.productId, (newQtyByProd.get(nl.productId) || 0) + nl.qtyMicro);
      const set = newPricesByProd.get(nl.productId) ?? new Set<number>();
      set.add(nl.unitPricePaisa);
      newPricesByProd.set(nl.productId, set);
    }

    const lockedProductIds: string[] = [];
    for (const [pid, retMicro] of returnedMicroByProduct.entries()) {
      if (retMicro <= 0) continue;
      const oldQty = oldQtyByProd.get(pid) || 0;
      const newQty = newQtyByProd.get(pid) || 0;
      const oldPrice = oldPriceByProd.get(pid);
      const newPriceSet = newPricesByProd.get(pid);
      const priceChanged =
        oldPrice !== undefined && (!newPriceSet || newPriceSet.size !== 1 || !newPriceSet.has(oldPrice));
      if (newQty < retMicro || newQty < oldQty || priceChanged) {
        lockedProductIds.push(pid);
      }
    }
    if (lockedProductIds.length > 0) {
      return {
        status: 'conflict',
        code: 'RETURNED_ITEM_LOCKED',
        returnBatchIds: activeReturnBatchIds,
        lockedProductIds,
        message: 'Cannot edit price or reduce quantity of already-returned items. View or delete the linked Sales Return first.',
      };
    }
  }

  // Sale date, notes & customer fields
  const saleDate =
    payload.date !== undefined || payload.saleDate !== undefined
      ? clean(payload.date ?? payload.saleDate, 10)
      : String(sale.sale_date || dhakaTodayIso(nowMs));
  if (!saleDate || !DATE_RE.test(saleDate)) {
    return { status: 'invalid', message: 'Valid YYYY-MM-DD sale date is required.' };
  }
  const notes = payload.notes !== undefined ? clean(payload.notes, 500) : String(sale.notes_text || '');
  const backdateReason = payload.backdateReason !== undefined ? clean(payload.backdateReason, 250) : String(sale.backdate_reason || '');
  if (notes === null || backdateReason === null) {
    return { status: 'invalid', message: 'Invalid text field in sale update payload.' };
  }

  const rawCustomerId =
    payload.customerId !== undefined || payload.partyId !== undefined
      ? clean(payload.customerId ?? payload.partyId ?? '', 64)
      : String(sale.customer_id || '');
  const linkExistingPartyId = clean(payload.linkExistingPartyId ?? '', 64);
  const customerNameInput =
    payload.customerName !== undefined || payload.customer !== undefined
      ? clean(payload.customerName ?? payload.customer ?? 'Walk-in Customer', 180)
      : String(sale.customer_name || 'Walk-in Customer');
  const customerPhoneInput =
    payload.customerPhone !== undefined || payload.phone !== undefined
      ? clean(payload.customerPhone ?? payload.phone ?? '', 60)
      : String(sale.customer_phone || '');
  const customerAddressInput =
    payload.customerAddress !== undefined || payload.address !== undefined
      ? clean(payload.customerAddress ?? payload.address ?? '', 250)
      : String(sale.customer_address || '');
  if (
    rawCustomerId === null ||
    linkExistingPartyId === null ||
    customerNameInput === null ||
    customerPhoneInput === null ||
    customerAddressInput === null
  ) {
    return { status: 'invalid', message: 'Invalid customer field in sale update payload.' };
  }

  // Compute totals
  const subtotalPaisa = newLines.reduce((sum, l) => sum + l.lineTotalPaisa, 0);
  const discountPaisa =
    payload.discount !== undefined
      ? toPaisa(payload.discount, { allowZero: true })
      : Number(sale.discount_paisa || 0);
  if (discountPaisa === null || discountPaisa > subtotalPaisa) {
    return { status: 'invalid', message: 'Discount cannot exceed subtotal.' };
  }
  const newTotalPaisa = subtotalPaisa - discountPaisa;

  // Parse old payments & new payments
  let oldRawLegs: ParsedSalePaymentLeg[] = [];
  try {
    const parsed = JSON.parse(String(sale.payments_json || '[]'));
    if (Array.isArray(parsed)) {
      oldRawLegs = parsed.map((p: Record<string, unknown>) => ({
        method: String(p?.method || 'Cash'),
        bankAccountId: String(p?.bankAccountId || ''),
        accountLabel: String(p?.accountLabel || p?.account || ''),
        amountPaisa: Number(p?.amountPaisa || 0),
      }));
    }
  } catch {
    oldRawLegs = [];
  }

  const keepExcessAsAdvance = payload.keepExcessAsAdvance === true;
  const hasExplicitPayments =
    payload.payments !== undefined || payload.paid !== undefined || payload.paidAmount !== undefined;
  const rawNewPaidVal =
    payload.paid !== undefined
      ? payload.paid
      : payload.paidAmount !== undefined
        ? payload.paidAmount
        : null;

  const newRawLegs = hasExplicitPayments
    ? parseSaleLegs(
        payload.payments,
        payload.paymentMethod ?? sale.payment_method ?? 'Cash',
        payload.bankAccountId ?? '',
        rawNewPaidVal !== null ? (toPaisa(rawNewPaidVal, { allowZero: true }) ?? -1) : 0,
      )
    : oldRawLegs;
  if (newRawLegs === null) return { status: 'invalid', message: 'Invalid payment breakdown.' };

  const newTenderedPaisa =
    rawNewPaidVal !== null
      ? toPaisa(rawNewPaidVal, { allowZero: true })
      : hasExplicitPayments
        ? newRawLegs.reduce((sum, l) => sum + l.amountPaisa, 0)
        : Number(sale.paid_paisa || 0);
  if (newTenderedPaisa === null) return { status: 'invalid', message: 'Invalid paid amount.' };

  const newExcessPaisa = Math.max(0, newTenderedPaisa - newTotalPaisa);
  const newExcessAdvancePaisa = keepExcessAsAdvance ? newExcessPaisa : 0;
  const newPaidPaisa = Math.min(newTotalPaisa, newTenderedPaisa);
  const newDuePaisa = Math.max(0, newTotalPaisa - newPaidPaisa);

  // Split new payment legs into Cash, Bank/MFS, and Customer Credit
  let newCashPaisa = 0;
  let newCreditUsedPaisa = 0;
  const newBankByAccount = new Map<string, { amountPaisa: number; method: string }>();
  let remainingToApply = keepExcessAsAdvance ? newTenderedPaisa : newPaidPaisa;
  for (const leg of newRawLegs) {
    if (remainingToApply <= 0) break;
    const applied = Math.min(remainingToApply, leg.amountPaisa);
    if (applied <= 0) continue;
    remainingToApply -= applied;
    if (isCustomerCreditMethod(leg.method)) {
      newCreditUsedPaisa += applied;
    } else if (isCashPaymentMethod(leg.method)) {
      newCashPaisa += applied;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId, leg.accountLabel || leg.method, { allowInactive: false });
      if (!bankInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Active bank/MFS account is required for non-cash payment legs.',
        };
      }
      const cur = newBankByAccount.get(bankInfo.id) || { amountPaisa: 0, method: leg.method };
      cur.amountPaisa += applied;
      newBankByAccount.set(bankInfo.id, cur);
    }
  }
  const newExternalPaidAppliedPaisa = Math.max(0, newPaidPaisa - newCreditUsedPaisa);

  // Compute old payment channels (including any prior sale-excess advance)
  let oldExcessAdvancePaisa = 0;
  if (sale.customer_id && hasCustomerLedger) {
    const oldAdv = await auth.db
      .prepare(`
        SELECT COALESCE(SUM(credit_paisa), 0) AS paid_paisa
        FROM owner_customer_ledger
        WHERE customer_id = ? AND invoice_id = ? AND entry_id LIKE 'CLD-SA-%' AND status = 'Active'
      `)
      .bind(sale.customer_id, invoiceId)
      .first<RuleDbRow>();
    oldExcessAdvancePaisa = Number(oldAdv?.paid_paisa || 0);
  }
  let oldCashPaisa = 0;
  const oldBankByAccount = new Map<string, { amountPaisa: number; method: string }>();
  const oldInactiveBankIds: string[] = [];
  let oldRem = Number(sale.paid_paisa || 0) + oldExcessAdvancePaisa;
  for (const leg of oldRawLegs) {
    if (oldRem <= 0) break;
    const applied = Math.min(oldRem, leg.amountPaisa);
    if (applied <= 0) continue;
    oldRem -= applied;
    if (isCustomerCreditMethod(leg.method)) {
      continue;
    } else if (isCashPaymentMethod(leg.method)) {
      oldCashPaisa += applied;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId, leg.accountLabel || leg.method, { allowInactive: true });
      if (bankInfo.id) {
        const cur = oldBankByAccount.get(bankInfo.id) || { amountPaisa: 0, method: leg.method };
        cur.amountPaisa += applied;
        oldBankByAccount.set(bankInfo.id, cur);
        if (bankInfo.status === 'Inactive' && !oldInactiveBankIds.includes(bankInfo.id)) {
          oldInactiveBankIds.push(bankInfo.id);
        }
      }
    }
  }

  // Rule 10A: Closed Cash Session handling — require explicit reason & book cash delta into today's open Cash Session
  const cashDeltaPaisa = newCashPaisa - oldCashPaisa;
  const hasCashSessionsTable = await hasTable(auth.db, 'owner_mvp_cash_sessions');
  let originalSessionClosed = false;
  if (cashDeltaPaisa !== 0 && hasCashSessionsTable) {
    if (hasCashBook) {
      const closedRow = await auth.db
        .prepare(`
          SELECT 1 AS ok
          FROM owner_cash_book cb
          JOIN owner_mvp_cash_sessions cs ON cs.sequence = cb.cash_sequence
          WHERE cb.source_id = ? AND cs.status = 'Closed'
          LIMIT 1
        `)
        .bind(invoiceId)
        .first<RuleDbRow>();
      originalSessionClosed = closedRow?.ok === 1;
    }
    if (!originalSessionClosed) {
      const closedByTime = await auth.db
        .prepare(`
          SELECT 1 AS ok
          FROM owner_mvp_cash_sessions
          WHERE status = 'Closed' AND started_at_ms <= ? AND (closed_at_ms IS NULL OR closed_at_ms >= ?)
          LIMIT 1
        `)
        .bind(Number(sale.created_at_ms || 0), Number(sale.created_at_ms || 0))
        .first<RuleDbRow>();
      originalSessionClosed = closedByTime?.ok === 1;
    }
    if (originalSessionClosed && !hasExplicitReason) {
      return {
        status: 'invalid',
        code: 'CLOSED_SESSION_EDIT_REASON_REQUIRED',
        message: 'An explicit edit reason is required when changing Cash amounts on a sale from a closed Cash Session.',
      };
    }
  }
  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  if (cashDeltaPaisa !== 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return {
      status: 'session-required',
      message: "Open today's Cash Session before posting a cash change on this sale.",
    };
  }

  // Customer resolution (Rules 1, 2A, 3A, 4A, 12A)
  const autoSaveEnabled = await isAutoSaveCustomersEnabled(auth.db);
  const needsCustomerAccount =
    newDuePaisa > 0 || newExcessAdvancePaisa > 0 || newCreditUsedPaisa > 0;
  const customerRes = await prepareSaleCustomerResolution(auth, {
    rawCustomerId,
    linkExistingPartyId,
    customerName: customerNameInput || 'Walk-in Customer',
    customerPhone: customerPhoneInput,
    customerAddress: customerAddressInput,
    autoCreateWhenNamed: autoSaveEnabled || needsCustomerAccount,
    requireCustomerAccount: needsCustomerAccount,
    allowDuplicatePhone: payload.allowDuplicatePhone === true,
    nowMs,
  });
  if (customerRes.status !== 'ok') {
    return customerRes;
  }

  // Rule 5aA: Verify available Customer Credit when Customer Credit leg is used
  if (newCreditUsedPaisa > 0) {
    if (!customerRes.customerId) {
      return { status: 'customer-required', message: 'Customer Credit requires an existing Customer account.' };
    }
    const availCredit = await readCustomerAdvanceBalancePaisa(auth.db, customerRes.customerId, {
      excludeSaleInvoiceId: String(sale.customer_id || '') === customerRes.customerId ? invoiceId : '',
    });
    if (newCreditUsedPaisa > availCredit) {
      return {
        status: 'conflict',
        message: `Customer Credit (৳${formatPaisaText(newCreditUsedPaisa)}) exceeds available advance balance (৳${formatPaisaText(availCredit)}).`,
      };
    }
  }

  // Rule 8A: Stock & FIFO Lot Restoration + Re-Allocation Plan
  const allowNegativeStock = payload.allowNegativeStockReconcile === true || payload.strictStockCheck !== true;
  const oldQtyByProd = new Map<string, number>();
  for (const ol of oldLines) {
    const pid = String(ol.product_id || '');
    if (pid) oldQtyByProd.set(pid, (oldQtyByProd.get(pid) || 0) + Number(ol.quantity_micro || 0));
  }
  const newQtyByProd = new Map<string, number>();
  for (const nl of newLines) {
    if (nl.productId) newQtyByProd.set(nl.productId, (newQtyByProd.get(nl.productId) || 0) + nl.qtyMicro);
  }

  // Partition products into returned-locked (keep existing draws, only allocate delta > 0) vs non-returned (full restore + re-allocate)
  const restoredLotDeltaByKey = new Map<string, { origin: LotOrigin; seq: number; restoreMicro: number }>();
  const deleteDrawProducts = new Set<string>();
  const oldDrawsByProd = new Map<string, RuleDbRow[]>();
  for (const d of oldDraws) {
    const pid = String(d.product_id || '');
    const arr = oldDrawsByProd.get(pid) ?? [];
    arr.push(d);
    oldDrawsByProd.set(pid, arr);
  }

  for (const [pid, oldQty] of oldQtyByProd.entries()) {
    const retMicro = returnedMicroByProduct.get(pid) || 0;
    if (retMicro > 0) continue;
    const pDraws = oldDrawsByProd.get(pid) ?? [];
    if (pDraws.length > 0) {
      deleteDrawProducts.add(pid);
      for (const d of pDraws) {
        const addMicro = Math.max(0, Number(d.qty_micro || 0) - Number(d.returned_micro || 0));
        if (addMicro <= 0) continue;
        const origin: LotOrigin = d.lot_origin === 'v1' ? 'v1' : 'v2';
        const seq = Number(d.lot_sequence || 0);
        const key = `${origin}:${seq}`;
        const cur = restoredLotDeltaByKey.get(key) || { origin, seq, restoreMicro: 0 };
        cur.restoreMicro += addMicro;
        restoredLotDeltaByKey.set(key, cur);
      }
    } else if (oldQty > 0 && (hasV2Lots || hasV1Lots)) {
      const candidates: Array<RuleDbRow & { origin: LotOrigin }> = [];
      if (hasV2Lots) {
        const v2Res = await auth.db
          .prepare("SELECT sequence, received_micro, qty_micro, purchased_on FROM owner_v2_stock_lots WHERE product_id = ? AND status = 'Active' AND qty_micro < received_micro ORDER BY purchased_on DESC, sequence DESC LIMIT 50")
          .bind(pid)
          .all<RuleDbRow>();
        for (const r of v2Res?.results || []) candidates.push({ ...r, origin: 'v2' });
      }
      if (hasV1Lots) {
        const v1Res = await auth.db
          .prepare('SELECT sequence, received_micro, qty_micro, purchased_on FROM owner_mvp_stock_lots WHERE product_id = ? AND qty_micro < received_micro ORDER BY purchased_on DESC, sequence DESC LIMIT 50')
          .bind(pid)
          .all<RuleDbRow>();
        for (const r of v1Res?.results || []) candidates.push({ ...r, origin: 'v1' });
      }
      let rem = oldQty;
      for (const lot of candidates) {
        if (rem <= 0) break;
        const cap = Math.max(0, Number(lot.received_micro || 0) - Number(lot.qty_micro || 0));
        const take = Math.min(rem, cap);
        if (take <= 0) continue;
        rem -= take;
        const seq = Number(lot.sequence || 0);
        const key = `${lot.origin}:${seq}`;
        const cur = restoredLotDeltaByKey.get(key) || { origin: lot.origin, seq, restoreMicro: 0 };
        cur.restoreMicro += take;
        restoredLotDeltaByKey.set(key, cur);
      }
    }
  }

  // Allocate new FIFO draws on top of virtual post-restore lot capacities
  const virtualLotRemaining = new Map<string, number>();
  const newLotDraws: Array<{
    lineNumber: number;
    productId: string;
    origin: LotOrigin;
    lotSequence: number;
    takeMicro: number;
    unitCostPaisa: number;
    unitSellPaisa: number;
  }> = [];
  let totalCogsPaisa = 0;

  const preservedCoveredByProd = new Map<string, number>();
  for (const [pid, retMicro] of returnedMicroByProduct.entries()) {
    if (retMicro > 0) preservedCoveredByProd.set(pid, oldQtyByProd.get(pid) || 0);
  }

  for (const line of newLines) {
    let lineCogsPaisa = 0;
    let remainingToDraw = line.qtyMicro;

    if (line.productId && (preservedCoveredByProd.get(line.productId) || 0) > 0) {
      const covered = Math.min(remainingToDraw, preservedCoveredByProd.get(line.productId) || 0);
      preservedCoveredByProd.set(line.productId, (preservedCoveredByProd.get(line.productId) || 0) - covered);
      remainingToDraw -= covered;
      const oldMatch = oldLines.find((ol) => String(ol.product_id) === line.productId);
      const oldUnitCost = Number(oldMatch?.unit_cost_paisa || 0);
      lineCogsPaisa += Math.round((covered / MICRO) * oldUnitCost);
    }

    if (remainingToDraw > 0 && line.productId && hasProducts) {
      const prod = await auth.db
        .prepare('SELECT product_id, purchase_price_text FROM products WHERE product_id = ? AND is_deleted = 0 LIMIT 1')
        .bind(line.productId)
        .first<RuleDbRow>();
      if (prod?.product_id) {
        const fallbackUnitCost = toPaisa(prod.purchase_price_text ?? '0', { allowZero: true }) ?? 0;
        const combinedLots: Array<{ origin: LotOrigin; sequence: number; qty_micro: number; unit_cost_paisa: number; purchased_on: string }> = [];
        if (hasV1Lots) {
          const v1Res = await auth.db
            .prepare('SELECT sequence, qty_micro, received_micro, unit_cost_paisa, purchased_on FROM owner_mvp_stock_lots WHERE product_id = ? ORDER BY purchased_on ASC, sequence ASC LIMIT 100')
            .bind(prod.product_id)
            .all<RuleDbRow>();
          for (const l of v1Res?.results || []) {
            const seq = Number(l.sequence || 0);
            const restored = restoredLotDeltaByKey.get(`v1:${seq}`)?.restoreMicro || 0;
            const avail = Math.min(Number(l.received_micro || 0), Number(l.qty_micro || 0) + restored);
            if (avail > 0) {
              combinedLots.push({
                origin: 'v1',
                sequence: seq,
                qty_micro: avail,
                unit_cost_paisa: Number(l.unit_cost_paisa || 0),
                purchased_on: String(l.purchased_on || ''),
              });
            }
          }
        }
        if (hasV2Lots) {
          const v2Res = await auth.db
            .prepare("SELECT sequence, qty_micro, received_micro, unit_cost_paisa, purchased_on FROM owner_v2_stock_lots WHERE product_id = ? AND status = 'Active' ORDER BY purchased_on ASC, sequence ASC LIMIT 100")
            .bind(prod.product_id)
            .all<RuleDbRow>();
          for (const l of v2Res?.results || []) {
            const seq = Number(l.sequence || 0);
            const restored = restoredLotDeltaByKey.get(`v2:${seq}`)?.restoreMicro || 0;
            const avail = Math.min(Number(l.received_micro || 0), Number(l.qty_micro || 0) + restored);
            if (avail > 0) {
              combinedLots.push({
                origin: 'v2',
                sequence: seq,
                qty_micro: avail,
                unit_cost_paisa: Number(l.unit_cost_paisa || 0),
                purchased_on: String(l.purchased_on || ''),
              });
            }
          }
        }
        combinedLots.sort((a, b) => {
          if (line.preferredLot) {
            const aPref = a.origin === line.preferredLot.origin && a.sequence === line.preferredLot.sequence;
            const bPref = b.origin === line.preferredLot.origin && b.sequence === line.preferredLot.sequence;
            if (aPref !== bPref) return aPref ? -1 : 1;
          }
          const d = a.purchased_on.localeCompare(b.purchased_on);
          if (d !== 0) return d;
          if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
          return a.sequence - b.sequence;
        });

        for (const lot of combinedLots) {
          if (remainingToDraw <= 0) break;
          const lotKey = `${lot.origin}:${lot.sequence}`;
          const avail = virtualLotRemaining.has(lotKey) ? (virtualLotRemaining.get(lotKey) || 0) : lot.qty_micro;
          const take = Math.min(remainingToDraw, avail);
          if (take <= 0) continue;
          virtualLotRemaining.set(lotKey, avail - take);
          newLotDraws.push({
            lineNumber: line.lineNumber,
            productId: String(prod.product_id),
            origin: lot.origin,
            lotSequence: lot.sequence,
            takeMicro: take,
            unitCostPaisa: lot.unit_cost_paisa,
            unitSellPaisa: line.unitPricePaisa,
          });
          lineCogsPaisa += Math.round((take / MICRO) * lot.unit_cost_paisa);
          remainingToDraw -= take;
        }

        if (remainingToDraw > 0) {
          if (!allowNegativeStock) {
            return { status: 'insufficient-stock', message: `Insufficient stock for ${line.productName}.` };
          }
          lineCogsPaisa += Math.round((remainingToDraw / MICRO) * fallbackUnitCost);
        }
      }
    }

    line.unitCostPaisa = line.qtyMicro > 0 ? Math.round((lineCogsPaisa * MICRO) / line.qtyMicro) : 0;
    totalCogsPaisa += lineCogsPaisa;
  }

  // Serials diff: validate newly claimed serials
  const oldSerials = new Set(oldLines.map((l) => String(l.serial_number || '')).filter(Boolean));
  const newSerials = new Set<string>();
  for (const line of newLines) {
    if (!line.serialNumber) continue;
    if (newSerials.has(line.serialNumber)) {
      return { status: 'conflict', message: `Duplicate Serial/IMEI ${line.serialNumber} in edited sale.` };
    }
    newSerials.add(line.serialNumber);
    if (!oldSerials.has(line.serialNumber) && hasSerials) {
      const ser = await auth.db
        .prepare('SELECT status FROM owner_product_serials WHERE serial_number = ? LIMIT 1')
        .bind(line.serialNumber)
        .first<RuleDbRow>();
      if (ser && ser.status !== 'In Stock') {
        return { status: 'conflict', message: `Serial/IMEI ${line.serialNumber} is already sold or unavailable.` };
      }
    }
  }

  // Build single atomic D1 batch
  const paymentMethod =
    newRawLegs.length > 1
      ? 'Multiple'
      : newRawLegs[0]?.method || (newDuePaisa > 0 ? 'Credit' : String(sale.payment_method || 'Cash'));
  const actorId = (isStaff ? 'staff:' : 'google:') + String(ownerSubject || (isStaff ? 'staff' : 'owner')).replace(/^(?:google|staff):/, '');
  const today = dhakaTodayIso(nowMs);
  const logId = nextOwnerRecordId('LOG-INV-', nowMs);
  const audId = nextOwnerRecordId('AUD-US-', nowMs);

  const editGuard = "EXISTS(SELECT 1 FROM owner_v2_sales WHERE sequence = ? AND status = 'Posted' AND updated_at_ms = ?)";
  const editGuardBinds: readonly unknown[] = [saleSeq, nowMs];

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
        UPDATE owner_v2_sales
        SET sale_date = ?, customer_id = ?, customer_name = ?, customer_phone = ?,
            customer_address = ?, subtotal_paisa = ?, discount_paisa = ?, total_paisa = ?,
            paid_paisa = ?, due_paisa = ?, cogs_paisa = ?, payment_method = ?,
            payments_json = ?, notes_text = ?, backdate_reason = ?, updated_at_ms = ?
        WHERE sequence = ? AND status = 'Posted' AND ${auth.sql}
        RETURNING sequence, invoice_id
      `)
      .bind(
        saleDate,
        customerRes.customerId,
        customerRes.customerName,
        customerRes.customerPhone,
        customerRes.customerAddress,
        subtotalPaisa,
        discountPaisa,
        newTotalPaisa,
        newPaidPaisa,
        newDuePaisa,
        totalCogsPaisa,
        paymentMethod,
        JSON.stringify(newRawLegs),
        notes,
        backdateReason,
        nowMs,
        saleSeq,
        ...auth.bindings,
      ),
  ];

  // Auto-create / role-upgrade Customer Party before ledger writes (satisfies FK)
  stmts.push(...customerRes.buildStmts(editGuard, editGuardBinds));

  // Replace sale lines
  stmts.push(
    auth.db
      .prepare(`DELETE FROM owner_v2_sale_lines WHERE sale_sequence = ? AND ${auth.sql} AND ${editGuard}`)
      .bind(saleSeq, ...auth.bindings, ...editGuardBinds),
  );
  for (const line of newLines) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_v2_sale_lines(
            sale_sequence, line_number, product_id, product_name, unit_name,
            quantity_micro, unit_price_paisa, unit_cost_paisa, line_total_paisa, serial_number
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${editGuard}
        `)
        .bind(
          saleSeq,
          line.lineNumber,
          line.productId,
          line.productName,
          line.unitName,
          line.qtyMicro,
          line.unitPricePaisa,
          line.unitCostPaisa,
          line.lineTotalPaisa,
          line.serialNumber,
          ...auth.bindings,
          ...editGuardBinds,
        ),
    );
  }

  // Serials release & claim
  if (hasSerials) {
    for (const ser of oldSerials) {
      if (newSerials.has(ser)) continue;
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_product_serials
            SET status = 'In Stock', sale_invoice_id = '', customer_name = '', customer_phone = '',
                actor_id = ?, updated_at_ms = ?
            WHERE serial_number = ? AND sale_invoice_id = ? AND ${auth.sql} AND ${editGuard}
          `)
          .bind(actorId, nowMs, ser, invoiceId, ...auth.bindings, ...editGuardBinds),
      );
    }
    for (const ser of newSerials) {
      if (oldSerials.has(ser)) continue;
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_product_serials
            SET status = 'Sold', sale_invoice_id = ?, customer_name = ?, customer_phone = ?,
                actor_id = ?, updated_at_ms = ?
            WHERE serial_number = ? AND status = 'In Stock' AND ${auth.sql} AND ${editGuard}
          `)
          .bind(invoiceId, customerRes.customerName, customerRes.customerPhone, actorId, nowMs, ser, ...auth.bindings, ...editGuardBinds),
      );
    }
  }

  // Delete replaced non-returned draws, restore old lot quantities, deduct new lot quantities & insert new draw rows
  if (hasSaleLotDraws) {
    for (const pid of deleteDrawProducts) {
      stmts.push(
        auth.db
          .prepare(`
            DELETE FROM owner_v2_sale_lot_draws
            WHERE sale_sequence = ? AND product_id = ? AND returned_micro = 0 AND ${auth.sql} AND ${editGuard}
          `)
          .bind(saleSeq, pid, ...auth.bindings, ...editGuardBinds),
      );
    }
  }

  // Apply exact net lot deltas per lot (restore - newDraw)
  const netLotDelta = new Map<string, { origin: LotOrigin; seq: number; deltaMicro: number }>();
  for (const [key, item] of restoredLotDeltaByKey.entries()) {
    netLotDelta.set(key, { origin: item.origin, seq: item.seq, deltaMicro: item.restoreMicro });
  }
  for (const draw of newLotDraws) {
    const key = `${draw.origin}:${draw.lotSequence}`;
    const cur = netLotDelta.get(key) || { origin: draw.origin, seq: draw.lotSequence, deltaMicro: 0 };
    cur.deltaMicro -= draw.takeMicro;
    netLotDelta.set(key, cur);
  }
  for (const entry of netLotDelta.values()) {
    if (entry.deltaMicro === 0) continue;
    const table = entry.origin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
    const extraWhere = entry.origin === 'v2' ? "AND status = 'Active'" : '';
    if (entry.deltaMicro > 0) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE ${table}
            SET qty_micro = MIN(received_micro, qty_micro + ?)
            WHERE sequence = ? ${extraWhere} AND ${auth.sql} AND ${editGuard}
          `)
          .bind(entry.deltaMicro, entry.seq, ...auth.bindings, ...editGuardBinds),
      );
    } else {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE ${table}
            SET qty_micro = MAX(0, qty_micro - ?)
            WHERE sequence = ? ${extraWhere} AND ${auth.sql} AND ${editGuard}
          `)
          .bind(-entry.deltaMicro, entry.seq, ...auth.bindings, ...editGuardBinds),
      );
    }
  }

  if (hasSaleLotDraws) {
    for (const draw of newLotDraws) {
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_v2_sale_lot_draws(
              sale_sequence, invoice_id, line_number, product_id,
              lot_origin, lot_sequence, qty_micro, returned_micro,
              unit_cost_paisa, unit_sell_paisa, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?
            WHERE ${auth.sql} AND ${editGuard}
          `)
          .bind(
            saleSeq,
            invoiceId,
            draw.lineNumber,
            draw.productId,
            draw.origin,
            draw.lotSequence,
            draw.takeMicro,
            draw.unitCostPaisa,
            draw.unitSellPaisa,
            nowMs,
            ...auth.bindings,
            ...editGuardBinds,
          ),
      );
    }
  }

  // Apply exact net product stock deltas (`oldQty - newQty`)
  if (hasStock) {
    const allProds = new Set([...oldQtyByProd.keys(), ...newQtyByProd.keys()]);
    for (const pid of allProds) {
      const deltaMicro = (oldQtyByProd.get(pid) || 0) - (newQtyByProd.get(pid) || 0);
      if (deltaMicro === 0) continue;
      if (deltaMicro > 0) {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_mvp_product_stock
              SET quantity_micro = quantity_micro + ?
              WHERE product_id = ? AND ${auth.sql} AND ${editGuard}
            `)
            .bind(deltaMicro, pid, ...auth.bindings, ...editGuardBinds),
        );
      } else {
        stmts.push(
          auth.db
            .prepare(`
              UPDATE owner_mvp_product_stock
              SET quantity_micro = MAX(0, quantity_micro - ?)
              WHERE product_id = ? AND ${auth.sql} AND ${editGuard}
            `)
            .bind(-deltaMicro, pid, ...auth.bindings, ...editGuardBinds),
        );
      }
    }
  }

  // Cash Book net delta -> booked into today's open Cash Session (Rule 10A)
  if (cashDeltaPaisa !== 0 && openCashSeq !== null && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-SE-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${editGuard}
        `)
        .bind(
          cashEntryId,
          `edit-sale:${logId}`,
          openCashSeq,
          today,
          invoiceId,
          cashDeltaPaisa < 0 ? -cashDeltaPaisa : 0,
          cashDeltaPaisa > 0 ? cashDeltaPaisa : 0,
          `Edit Sale ${invoiceId} (${customerRes.customerName})`,
          reason,
          actorId,
          nowMs,
          ...auth.bindings,
          ...editGuardBinds,
        ),
    );
  }

  // Bank/MFS Book net deltas
  if (hasBankBook) {
    const allBankIds = new Set([...oldBankByAccount.keys(), ...newBankByAccount.keys()]);
    let idx = 0;
    for (const bankId of allBankIds) {
      const oldAmt = oldBankByAccount.get(bankId)?.amountPaisa || 0;
      const newInfo = newBankByAccount.get(bankId);
      const newAmt = newInfo?.amountPaisa || 0;
      const delta = newAmt - oldAmt;
      if (delta === 0) continue;
      const bankEntryId = nextOwnerRecordId('BKE-SE-', nowMs + idx);
      idx += 1;
      const methodLabel = newInfo?.method || oldBankByAccount.get(bankId)?.method || 'Bank';
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_bank_book(
              entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
              reference_text, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${editGuard}
          `)
          .bind(
            bankEntryId,
            bankId,
            today,
            delta > 0 ? 'Sale Edit Receipt' : 'Sale Edit Refund',
            delta < 0 ? -delta : 0,
            delta > 0 ? delta : 0,
            invoiceId,
            `Edit Sale ${invoiceId} (${methodLabel})`,
            reason,
            actorId,
            nowMs,
            ...auth.bindings,
            ...editGuardBinds,
          ),
        auth.db
          .prepare(`
            UPDATE owner_bank_accounts
            SET current_balance_paisa = current_balance_paisa + ?
            WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
          `)
          .bind(delta, bankId, ...auth.bindings, bankEntryId),
      );
    }
  }

  // Customer Ledger update (Rules 9A, 11bA, 12A): cancel old Sale + Sale-Advance rows, insert new ones
  if (hasCustomerLedger) {
    const oldCustomerId = String(sale.customer_id || '');
    if (oldCustomerId) {
      stmts.push(
        auth.db
          .prepare(`
            UPDATE owner_customer_ledger
            SET status = 'Cancelled'
            WHERE customer_id = ? AND invoice_id = ?
              AND (entry_type = 'Sale' OR entry_id LIKE 'CLD-SA-%')
              AND status = 'Active' AND ${auth.sql} AND ${editGuard}
          `)
          .bind(oldCustomerId, invoiceId, ...auth.bindings, ...editGuardBinds),
      );
    }
    if (customerRes.customerId) {
      const ledId = nextOwnerRecordId('CLD-SE-', nowMs);
      const ledMethod =
        newCashPaisa > 0 && newBankByAccount.size === 0
          ? 'Cash'
          : newBankByAccount.size > 0
            ? 'Bank'
            : newCreditUsedPaisa > 0
              ? 'Store Credit'
              : '';
      const firstBankId = [...newBankByAccount.keys()][0] || '';
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_customer_ledger(
              entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
              discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
              status, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, 'Sale', ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
            WHERE ${auth.sql} AND ${editGuard}
          `)
          .bind(
            ledId,
            customerRes.customerId,
            saleDate,
            newTotalPaisa,
            newExternalPaidAppliedPaisa,
            discountPaisa,
            ledMethod,
            firstBankId,
            invoiceId,
            notes || reason,
            actorId,
            nowMs,
            ...auth.bindings,
            ...editGuardBinds,
          ),
      );
      if (newExcessAdvancePaisa > 0) {
        const advLedId = nextOwnerRecordId('CLD-SA-', nowMs + 1);
        stmts.push(
          auth.db
            .prepare(`
              INSERT INTO owner_customer_ledger(
                entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
                discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
                status, actor_id, created_at_ms
              )
              SELECT ?, ?, ?, 'Payment', 0, ?, 0, ?, ?, ?, ?, 'Active', ?, ?
              WHERE ${auth.sql} AND ${editGuard}
            `)
            .bind(
              advLedId,
              customerRes.customerId,
              today,
              newExcessAdvancePaisa,
              newCashPaisa > 0 ? 'Cash' : 'Bank',
              firstBankId,
              invoiceId,
              `Overpayment kept as Customer Advance on ${invoiceId}`,
              actorId,
              nowMs,
              ...auth.bindings,
              ...editGuardBinds,
            ),
        );
      }
    }
  }

  if (hasEditLog) {
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
          SELECT ?, 'Sale', ?, 'UPDATED', ?, ?, ?, ?
          WHERE ${auth.sql} AND ${editGuard}
        `)
        .bind(
          logId,
          invoiceId,
          reason,
          JSON.stringify({
            before: {
              customerId: sale.customer_id || '',
              customerName: sale.customer_name || '',
              totalPaisa: Number(sale.total_paisa || 0),
              paidPaisa: Number(sale.paid_paisa || 0),
              duePaisa: Number(sale.due_paisa || 0),
            },
            after: {
              customerId: customerRes.customerId,
              customerName: customerRes.customerName,
              totalPaisa: newTotalPaisa,
              paidPaisa: newPaidPaisa,
              duePaisa: newDuePaisa,
              excessAdvancePaisa: newExcessAdvancePaisa,
              cashDeltaPaisa,
            },
          }),
          actorId,
          nowMs,
          ...auth.bindings,
          ...editGuardBinds,
        ),
    );
  }

  if (hasAudit) {
    const customerSwitchNote =
      String(sale.customer_id || '') !== customerRes.customerId
        ? ` · Customer ${sale.customer_name || 'Walk-in'} → ${customerRes.customerName}`
        : '';
    stmts.push(
      auth.db
        .prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'pos_v2', 'UPDATE_SALE', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${editGuard}
        `)
        .bind(
          audId,
          invoiceId,
          actorId,
          `Edited POS V2 Sale ${invoiceId}: ৳${formatPaisaText(newTotalPaisa)} (Paid ৳${formatPaisaText(newPaidPaisa)}, Due ৳${formatPaisaText(newDuePaisa)})${customerSwitchNote}`,
          JSON.stringify({
            invoiceId,
            logId,
            reason,
            oldCustomerId: sale.customer_id || '',
            newCustomerId: customerRes.customerId,
            cashDeltaPaisa,
            excessAdvancePaisa: newExcessAdvancePaisa,
          }),
          nowMs,
          ...auth.bindings,
          ...editGuardBinds,
        ),
    );
    if (oldInactiveBankIds.length > 0) {
      const invAudId = nextOwnerRecordId('AUD-SIBR-', nowMs + 2);
      stmts.push(
        auth.db
          .prepare(`
            INSERT INTO owner_audit_events(
              event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
            )
            SELECT ?, 'pos_v2', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${editGuard}
          `)
          .bind(
            invAudId,
            invoiceId,
            actorId,
            `Sale edit ${invoiceId} reversed historical leg(s) on inactive bank(s): ${oldInactiveBankIds.join(', ')}`,
            JSON.stringify({ invoiceId, inactiveBankIds: oldInactiveBankIds }),
            nowMs,
            ...auth.bindings,
            ...editGuardBinds,
          ),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch<D1QueryResultLike<RuleDbRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) {
      return { status: 'conflict', message: 'Sale invoice could not be updated.' };
    }
    return {
      status: 'updated',
      invoiceId,
      logId,
      customerId: customerRes.customerId,
      createdCustomer: customerRes.createdCustomer,
      addedCustomerRole: customerRes.addedCustomerRole,
      total: paisaToTk(newTotalPaisa),
      paid: paisaToTk(newPaidPaisa),
      due: paisaToTk(newDuePaisa),
      excessAdvance: paisaToTk(newExcessAdvancePaisa),
      cashDelta: paisaToTk(cashDeltaPaisa),
    };
  } catch (err) {
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/i.test(err instanceof Error ? err.message : String(err ?? ''))) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in open drawer for this sale refund.' };
    }
    throw err;
  }
}
