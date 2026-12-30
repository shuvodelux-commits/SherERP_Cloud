/**
 * M03/M05/M06/M08: Full Daily Transaction Engine (V2) D1 Adapter.
 *
 * Unlocks full commercial daily operations while keeping legacy MVP 0006/0007/0010
 * tables and triggers 100% untouched:
 * - Multi-item POS Sales (1–100 lines), Discounts, Credit/Partial Due, Cash/Bank/MFS/Split
 *   payments, multi-lot FIFO COGS deduction, Serial/IMEI sale linking, Backdating,
 *   Offline POS reconciliation, and Void/Reversal.
 * - Multi-item Purchases (1–100 lines), Discounts, Cash/Bank/MFS/Split/Partial/Credit
 *   payments, Stock updates, Supplier Due updates, Backdating, and Void/Reversal.
 * - Multi-method Supplier Payments (Cash/Bank/MFS/Split + Discount + Backdating).
 *
 * Every mutation enforces SQL-time `shop_identity` + `shop_owner_write_grant` authority
 * and exact integer paisa / micro-unit arithmetic.
 */
import type {
  D1DatabaseLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import type {
  BatchCapableShopD1Database,
  OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';
import { dhakaTodayIso } from './m03-owner-dhaka-date.ts';
import { formatTileSpecRow, computeOwnerTileLine } from '../modules/m05-owner-tile-calculator.ts';
import {
  parseLotId,
  readLotSellingPriceMode,
  type LotIdentifier,
} from './m05-lot-pricing-and-draws.ts';
import {
  PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY,
  PURCHASE_EXTRA_COST_CATEGORIES,
  PURCHASE_EXTRA_COST_METHODS,
  PURCHASE_EXTRA_COSTS_TOGGLE_KEY,
  computePurchaseLineLandedCosts,
  resolveLotSellingPriceAction,
  type PurchaseExtraCostCategory,
  type PurchaseExtraCostMethod,
} from './m05-purchase-landed-cost-engine.ts';
import {
  isAutoSaveCustomersEnabled,
  isCustomerCreditMethod,
  prepareSaleCustomerResolution,
  readCustomerAdvanceBalancePaisa,
} from './m06-owner-sale-edit-and-customer-rules.ts';
import {
  readOwnerSaleDeliveryInfoMap,
  roundNewInvoicePaisa,
  type DeliveryCostMode,
} from './m06-sales-returns-delivery-engine.ts';

interface FullTxRow {
  readonly [key: string]: unknown;
  readonly allowed?: number;
  readonly ok?: number;
  readonly value?: unknown;
  readonly account_id?: string;
  readonly customer_id?: string;
  readonly supplier_id?: string;
  readonly sequence?: number;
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
  readonly origin_mode?: string;
  readonly status?: string;
  readonly created_at_ms?: number;
  readonly purchase_id?: string;
  readonly supplier_name?: string;
  readonly supplier_bill_ref?: string;
  readonly purchase_date?: string;
  readonly payment_id?: string;
  readonly paid_date?: string;
  readonly amount_paisa?: number;
  readonly bank_account_id?: string;
  readonly reference_text?: string;
  readonly product_id?: string;
  readonly product_name?: string;
  readonly unit_name?: string;
  readonly quantity_micro?: number;
  readonly unit_price_paisa?: number;
  readonly unit_cost_paisa?: number;
  readonly unit_sell_paisa?: number;
  readonly line_total_paisa?: number;
  readonly serial_number?: string;
  readonly sale_sequence?: number;
  readonly purchase_sequence?: number;
  readonly line_number?: number;
  readonly received_micro?: number;
  readonly qty_micro?: number;
  readonly purchased_on?: string;
}

interface ParsedPaymentLeg {
  readonly method: string;
  readonly bankAccountId: string;
  readonly accountLabel: string;
  readonly amountPaisa: number;
  readonly chequeNumber?: string;
  readonly bankName?: string;
  readonly chequeDate?: string;
  readonly depositAccountId?: string;
}

interface ResolvedPaymentChannelBank {
  amountPaisa: number;
  method: string;
}

type ResolvePaymentChannelsResult =
  | {
      readonly ok: true;
      readonly cashPaisa: number;
      readonly bankByAccount: Map<string, ResolvedPaymentChannelBank>;
      readonly inactiveBankIds: readonly string[];
    }
  | { readonly ok: false; readonly code?: string; readonly message: string };

interface FullTxAuthContext {
  readonly db: BatchCapableShopD1Database;
  readonly sql: string;
  readonly bindings: readonly [string | null | undefined, string | null | undefined, string | null | undefined, string];
}

const NOW_SQL = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const OWNER_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN shop_owner_write_grant g ON g.singleton=i.singleton
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND g.enabled=1 AND g.token_hash=?
    AND g.expires_at_ms > ${NOW_SQL})`;
const STAFF_AUTH = `EXISTS(SELECT 1 FROM shop_identity i
  JOIN owner_staff_sessions s ON s.shop_id=i.shop_id
  JOIN owner_staff_users u ON u.user_id=s.user_id
  LEFT JOIN owner_staff_roles r ON r.role_name=u.role_name
  WHERE i.singleton=1 AND i.shop_id=? AND i.database_id=? AND i.database_marker=?
    AND s.token_hash=? AND s.revoked_at_ms IS NULL
    AND s.expires_at_ms > ${NOW_SQL}
    AND u.status='Active' AND u.auth_version=s.user_auth_version
    AND u.role_name=s.role_name
    AND (u.role_name='Administrator' OR r.status='Active'))`;

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const OP_RE = /^[A-Za-z0-9_-]{8,64}$/;
const INV_RE = /^[A-Za-z0-9_-]{4,48}$/;
const MAX_PAISA = 1_000_000_000_000;
const MAX_MICRO = 1_000_000_000_000;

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
  const micro = Math.round(n * 1_000_000);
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

function isCashMethod(method: unknown): boolean {
  const m = String(method || '').trim().toLowerCase();
  return !m || m === 'cash';
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
  ).bind(name).first().catch(() => null);
  return row?.ok === 1;
}

async function isCashSessionRequired(db: D1DatabaseLike): Promise<boolean> {
  const row = await db.prepare(
    "SELECT value FROM settings WHERE key = 'Require Cash Session' LIMIT 1",
  ).first().catch(() => null);
  const raw = String(row?.value ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

async function ensureV2StockLotsTable(db: D1DatabaseLike): Promise<boolean> {
  if (await hasTable(db, 'owner_v2_stock_lots')) return true;
  try {
    await db.prepare(`
      CREATE TABLE IF NOT EXISTS owner_v2_stock_lots (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
        purchase_sequence INTEGER NOT NULL REFERENCES owner_v2_purchases(sequence) ON DELETE CASCADE,
        purchase_id TEXT NOT NULL CHECK(length(purchase_id) BETWEEN 4 AND 48),
        line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
        product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
        received_micro INTEGER NOT NULL CHECK(received_micro > 0),
        qty_micro INTEGER NOT NULL CHECK(qty_micro >= 0 AND qty_micro <= received_micro),
        unit_cost_paisa INTEGER NOT NULL CHECK(unit_cost_paisa >= 0),
        purchased_on TEXT NOT NULL CHECK(length(purchased_on) = 10),
        status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
        created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
        UNIQUE(purchase_sequence, line_number)
      ) STRICT
    `).run();
    return true;
  } catch {
    return false;
  }
}

async function authContext(scope: OwnerOrStaffWriteScopeLike | null | undefined, token: unknown, isStaff = false): Promise<FullTxAuthContext | null> {
  if (!scope?.shopDb || typeof scope.shopDb.batch !== 'function') return null;
  const tokenHash = await hashOpaqueSessionToken(token);
  if (!tokenHash) return null;
  return {
    db: scope.shopDb as BatchCapableShopD1Database,
    sql: isStaff ? STAFF_AUTH : OWNER_AUTH,
    bindings: [scope.shopId, scope.databaseId, scope.databaseMarker, tokenHash],
  };
}

function isChequeMethod(method: unknown): boolean {
  const m = String(method || '').trim().toLowerCase();
  return m === 'cheque' || m === 'check';
}

function isSupplierAdvanceMethod(method: unknown): boolean {
  const m = String(method || '').trim().toLowerCase();
  return m === 'supplier advance' || m === 'advance' || m === 'supplier credit' || m === 'credit balance';
}

async function isPurchaseToggleEnabled(db: D1DatabaseLike, key: string): Promise<boolean> {
  try {
    if (!(await hasTable(db, 'settings'))) return false;
    const row = await db
      .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind(key)
      .first<FullTxRow>();
    if (!row) return false;
    const raw = String(row.value ?? '').trim().toLowerCase();
    return raw === 'true' || raw === '1';
  } catch {
    return false;
  }
}

interface ParsedPurchaseExtraCost {
  readonly category: PurchaseExtraCostCategory;
  readonly amountPaisa: number;
  readonly method: PurchaseExtraCostMethod;
  readonly bankAccountId: string;
  readonly accountLabel: string;
  readonly payeeName: string;
  readonly notes: string;
}

const EXTRA_COST_CATEGORY_SET = new Set<string>(PURCHASE_EXTRA_COST_CATEGORIES);
const EXTRA_COST_METHOD_SET = new Set<string>(PURCHASE_EXTRA_COST_METHODS);

function parsePurchaseExtraCosts(rawExtraCosts: unknown): ParsedPurchaseExtraCost[] | null {
  if (rawExtraCosts === undefined || rawExtraCosts === null) return [];
  if (!Array.isArray(rawExtraCosts)) return null;
  if (rawExtraCosts.length > 50) return null;
  const out: ParsedPurchaseExtraCost[] = [];
  for (const item of rawExtraCosts) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>;
    const rawCat = clean(String(rec.category ?? 'Other'), 32) || 'Other';
    if (!EXTRA_COST_CATEGORY_SET.has(rawCat)) return null;
    const amountPaisa = toPaisa(rec.amount ?? rec.amountTk ?? 0, { allowZero: false });
    if (amountPaisa === null) return null;
    const rawMethod = clean(String(rec.method ?? rec.paymentMethod ?? 'Cash'), 32) || 'Cash';
    if (!EXTRA_COST_METHOD_SET.has(rawMethod)) return null;
    const bankAccountId = clean(String(rec.bankAccountId ?? rec.accountId ?? ''), 48);
    const accountLabel = clean(String(rec.account ?? rec.accountName ?? ''), 80);
    const payeeName = clean(String(rec.payeeName ?? rec.payee ?? ''), 180);
    const notes = clean(String(rec.notes ?? rec.note ?? ''), 500);
    if (bankAccountId === null || accountLabel === null || payeeName === null || notes === null) {
      return null;
    }
    out.push({
      category: rawCat as PurchaseExtraCostCategory,
      amountPaisa,
      method: rawMethod as PurchaseExtraCostMethod,
      bankAccountId,
      accountLabel,
      payeeName,
      notes,
    });
  }
  return out;
}

async function readPurchaseEditVersion(
  db: D1DatabaseLike,
  purchaseId: string,
  hasEditLog: boolean,
): Promise<number> {
  if (!hasEditLog) return 1;
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS n FROM owner_transaction_edit_log WHERE entity_type = 'Purchase' AND entity_id = ?")
      .bind(purchaseId)
      .first<{ readonly n?: number }>();
    return 1 + Math.max(0, Number(row?.n || 0));
  } catch {
    return 1;
  }
}

function parsePaymentLegs(rawPayments: unknown, fallbackMethod: unknown, fallbackBankId: unknown, paidPaisa: number): ParsedPaymentLeg[] | null {
  const legs: ParsedPaymentLeg[] = [];
  if (Array.isArray(rawPayments) && rawPayments.length > 0) {
    if (rawPayments.length > 10) return null;
    for (const p of rawPayments) {
      if (!p || typeof p !== 'object') return null;
      const amt = toPaisa(p.amount ?? p.amountTk, { allowZero: true });
      if (amt === null) return null;
      if (amt === 0) continue;
      const method = clean(String(p.method ?? 'Cash'), 40) || 'Cash';
      const bankAccountId = clean(String(p.bankAccountId ?? p.accountId ?? ''), 40) || '';
      const accountLabel = clean(String(p.account ?? p.accountName ?? ''), 80) || '';
      const chequeNumber = clean(String(p.chequeNumber ?? ''), 64) || '';
      const bankName = clean(String(p.bankName ?? p.bank ?? ''), 120) || '';
      const chequeDate = typeof p.chequeDate === 'string' && DATE_RE.test(p.chequeDate) ? p.chequeDate : '';
      const depositAccountId = clean(String(p.depositAccountId ?? ''), 64) || '';
      legs.push({
        method,
        bankAccountId,
        accountLabel,
        amountPaisa: amt,
        ...(chequeNumber ? { chequeNumber } : {}),
        ...(bankName ? { bankName } : {}),
        ...(chequeDate ? { chequeDate } : {}),
        ...(depositAccountId ? { depositAccountId } : {}),
      });
    }
  }
  if (legs.length === 0 && paidPaisa > 0) {
    const method = clean(String(fallbackMethod || 'Cash'), 40) || 'Cash';
    const bankAccountId = clean(String(fallbackBankId || ''), 40) || '';
    legs.push({ method, bankAccountId, accountLabel: '', amountPaisa: paidPaisa });
  }
  return legs;
}

async function hasCashBookColumn(db: D1DatabaseLike, columnName: string): Promise<boolean> {
  const res = await db
    .prepare('PRAGMA table_info(owner_cash_book)')
    .all<{ readonly name?: string }>()
    .catch(() => ({ results: [] }));
  return (res?.results || []).some((r) => r?.name === columnName);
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
          .first<{ readonly account_id?: string; readonly status?: string }>()
      : await db
          .prepare("SELECT account_id, status FROM owner_bank_accounts WHERE account_id = ? AND status = 'Active' LIMIT 1")
          .bind(candidateId)
          .first<{ readonly account_id?: string; readonly status?: string }>();
    if (byId?.account_id) {
      return { id: String(byId.account_id), status: String(byId.status || 'Active') };
    }
    // Never fall back to accountLabel when an explicit bankAccountId was supplied and missing/inactive.
    return { id: '', status: '' };
  }
  if (accountLabel) {
    const byName = allowInactive
      ? await db
          .prepare('SELECT account_id, status FROM owner_bank_accounts WHERE lower(account_name) = lower(?) LIMIT 1')
          .bind(accountLabel)
          .first<{ readonly account_id?: string; readonly status?: string }>()
      : await db
          .prepare("SELECT account_id, status FROM owner_bank_accounts WHERE lower(account_name) = lower(?) AND status = 'Active' LIMIT 1")
          .bind(accountLabel)
          .first<{ readonly account_id?: string; readonly status?: string }>();
    if (byName?.account_id) {
      return { id: String(byName.account_id), status: String(byName.status || 'Active') };
    }
  }
  return { id: '', status: '' };
}

async function resolvePaymentChannels(
  db: D1DatabaseLike,
  legs: readonly ParsedPaymentLeg[] | null | undefined,
  capPaidPaisa: number,
  {
    fallbackMethod = 'Cash',
    strictBank = false,
    allowInactive = false,
  }: { readonly fallbackMethod?: string; readonly strictBank?: boolean; readonly allowInactive?: boolean } = {},
): Promise<ResolvePaymentChannelsResult> {
  let cashPaisa = 0;
  const bankByAccount = new Map<string, ResolvedPaymentChannelBank>();
  const inactiveBankIds: string[] = [];
  let remaining = Math.max(0, Number(capPaidPaisa) || 0);
  const effectiveLegs = Array.isArray(legs) && legs.length > 0
    ? legs
    : (remaining > 0 ? [{ method: fallbackMethod || 'Cash', bankAccountId: '', accountLabel: '', amountPaisa: remaining }] : []);

  for (const leg of effectiveLegs) {
    if (remaining <= 0) break;
    const rawAmt = Number(leg?.amountPaisa) || 0;
    const applied = Math.min(remaining, rawAmt);
    if (applied <= 0) continue;
    remaining -= applied;
    if (isCashMethod(leg.method)) {
      cashPaisa += applied;
    } else if (isChequeMethod(leg.method) || isSupplierAdvanceMethod(leg.method)) {
      // Non-immediate Bank/Cash channel: handled separately by cheque/advance logic.
      continue;
    } else {
      const info = await resolveBankAccountInfo(db, leg.bankAccountId || '', leg.accountLabel || leg.method || '', { allowInactive });
      if (strictBank && !info.id) {
        return {
          ok: false,
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Active bank/MFS account is required for non-cash payment legs.',
        };
      }
      if (info.id) {
        const cur = bankByAccount.get(info.id) || { amountPaisa: 0, method: leg.method || 'Bank' };
        cur.amountPaisa += applied;
        bankByAccount.set(info.id, cur);
        if (info.status === 'Inactive' && !inactiveBankIds.includes(info.id)) {
          inactiveBankIds.push(info.id);
        }
      }
    }
  }
  return { ok: true, cashPaisa, bankByAccount, inactiveBankIds };
}

async function resolveCustomerId(db: D1DatabaseLike, rawId: string): Promise<string> {
  if (!rawId || !(await hasTable(db, 'owner_customer_master'))) return '';
  const row = await db.prepare(
    'SELECT customer_id FROM owner_customer_master WHERE customer_id = ? OR party_id = ? LIMIT 1',
  ).bind(rawId, rawId).first();
  return row?.customer_id ? String(row.customer_id) : '';
}

async function resolveSupplierId(db: D1DatabaseLike, rawId: string): Promise<string> {
  if (!rawId || !(await hasTable(db, 'owner_supplier_master'))) return '';
  const row = await db.prepare(
    'SELECT supplier_id FROM owner_supplier_master WHERE supplier_id = ? OR party_id = ? LIMIT 1',
  ).bind(rawId, rawId).first();
  return row?.supplier_id ? String(row.supplier_id) : '';
}

async function getOpenCashSessionSeq(db: D1DatabaseLike): Promise<number | null> {
  if (!(await hasTable(db, 'owner_mvp_cash_sessions'))) return null;
  const row = await db.prepare(
    "SELECT sequence FROM owner_mvp_cash_sessions WHERE status = 'Open' ORDER BY sequence DESC LIMIT 1",
  ).first();
  return typeof row?.sequence === 'number' && Number.isSafeInteger(row.sequence) ? row.sequence : null;
}

/**
 * Posts a full V2 Multi-Item POS Sale with Discounts, Credit/Partial Due,
 * Cash/Bank/MFS/Split payments, multi-lot FIFO deduction, Serial linking & Backdating.
 */
export async function postOwnerFullSaleV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly payload?: unknown; readonly nowMs?: number } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid sale JSON payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawItems = Array.isArray(payload.items) ? payload.items : Array.isArray(payload.lines) ? payload.lines : [];
  if (rawItems.length < 1 || rawItems.length > 100) {
    return { status: 'invalid', message: 'Sale must contain 1–100 line items.' };
  }

  const operationId = clean(payload.operationId ?? '', 64) || crypto.randomUUID();
  if (!OP_RE.test(operationId)) return { status: 'invalid', message: 'Invalid operationId.' };

  const rawSaleDate = payload.date ?? payload.saleDate;
  const saleDate = (rawSaleDate === undefined || rawSaleDate === null || rawSaleDate === '')
    ? dhakaTodayIso(nowMs)
    : clean(rawSaleDate, 10);
  if (!saleDate || !DATE_RE.test(saleDate)) return { status: 'invalid', message: 'Valid YYYY-MM-DD sale date is required.' };

  const customerName = clean(payload.customerName ?? payload.customer ?? 'Walk-in Customer', 180) || 'Walk-in Customer';
  const customerPhone = clean(payload.customerPhone ?? payload.phone ?? '', 60);
  const customerAddress = clean(payload.customerAddress ?? payload.address ?? '', 250);
  const rawCustomerId = clean(payload.customerId ?? payload.partyId ?? '', 64);
  const linkExistingPartyId = clean(payload.linkExistingPartyId ?? '', 64);
  const notes = clean(payload.notes ?? '', 500);
  const backdateReason = clean(payload.backdateReason ?? '', 250);
  const offlineNo = clean(payload.offlineInvoiceNumber ?? '', 48);
  const allowNegativeStock = payload.allowNegativeStockReconcile === true || payload.strictStockCheck !== true;
  const isOfflineSync = Boolean(offlineNo) || payload.allowNegativeStockReconcile === true;
  const returnCashChangeFromNonCash = payload.returnCashChangeFromNonCash === true;
  const allowCashOverdraft = payload.allowCashOverdraft === true;

  if (customerPhone === null || customerAddress === null || rawCustomerId === null || linkExistingPartyId === null ||
      notes === null || backdateReason === null || offlineNo === null) {
    return { status: 'invalid', message: 'Invalid text field in sale payload.' };
  }
  if (offlineNo && !INV_RE.test(offlineNo)) {
    return { status: 'invalid', message: 'Invalid offlineInvoiceNumber format.' };
  }

  const parsedLines: {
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
    tileRequest: Record<string, unknown> | null;
    fallbackRate: number | null;
    tileSnapshot: object | null;
  }[] = [];
  let hasAnyTileRequest = false;
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (!it || typeof it !== 'object') return { status: 'invalid', message: `Invalid line item at index ${i}.` };
    const productId = clean(String(it.productId ?? it.product_id ?? ''), 48);
    const productName = clean(String(it.name ?? it.productName ?? ''), 180) || productId;
    const unitName = clean(String(it.unit ?? it.unitName ?? 'pcs'), 32) || 'pcs';
    const serialNumber = clean(String(it.serialNumber ?? it.serial ?? ''), 120);
    const preferredLot = parseLotId(it.lotId ?? it.lot_id ?? null);
    const tileRequest = it.tileRequest && typeof it.tileRequest === 'object' && !Array.isArray(it.tileRequest)
      ? it.tileRequest
      : null;
    const tileSnapshot = it.tileSnapshot && typeof it.tileSnapshot === 'object' && !Array.isArray(it.tileSnapshot)
      ? it.tileSnapshot
      : null;

    if (productId === null || !productName || serialNumber === null) {
      return { status: 'invalid', message: `Invalid product or serial at line ${i + 1}.` };
    }

    if (tileRequest) {
      if (!productId) {
        return { status: 'invalid', message: `Tile line #${i + 1} requires a valid productId.` };
      }
      hasAnyTileRequest = true;
      const fallbackRate = it.rate !== undefined || it.unitPrice !== undefined || it.price !== undefined
        ? toPaisa(it.rate ?? it.unitPrice ?? it.price, { allowZero: true })
        : null;
      if (fallbackRate === null && (it.rate !== undefined || it.unitPrice !== undefined || it.price !== undefined)) {
        return { status: 'invalid', message: `Invalid rate at tile line ${i + 1}.` };
      }
      parsedLines.push({
        lineNumber: i + 1,
        productId,
        productName,
        unitName: 'Pcs',
        qtyMicro: 0,
        unitPricePaisa: 0,
        unitCostPaisa: 0,
        lineTotalPaisa: 0,
        serialNumber,
        preferredLot,
        tileRequest,
        fallbackRate,
        tileSnapshot: null,
      });
    } else {
      const qtyMicro = toMicro(it.qty ?? it.quantity);
      const unitPricePaisa = toPaisa(it.rate ?? it.unitPrice ?? it.price, { allowZero: true });
      if (qtyMicro === null || unitPricePaisa === null) {
        return { status: 'invalid', message: `Invalid product, quantity, or price at line ${i + 1}.` };
      }
      const computedLine = Math.round((qtyMicro / 1_000_000) * unitPricePaisa);
      const lineTotalPaisa = it.lineTotal !== undefined ? toPaisa(it.lineTotal, { allowZero: true }) : computedLine;
      if (lineTotalPaisa === null) return { status: 'invalid', message: `Invalid lineTotal at line ${i + 1}.` };
      parsedLines.push({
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
        tileRequest: null,
        fallbackRate: null,
        tileSnapshot,
      });
    }
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const [preAuthSale] = await auth.db.batch<D1QueryResultLike<FullTxRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthSale?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (hasAnyTileRequest) {
    const hasTileSpecs = await hasTable(auth.db, 'owner_product_tile_specs');
    if (!hasTileSpecs) {
      return { status: 'invalid', message: 'Tile measurement specs table is not enabled on this shop.' };
    }
    for (const line of parsedLines) {
      if (!line.tileRequest) continue;
      const specRow = await auth.db.prepare(
        `SELECT product_id, enabled, length_text, width_text, dimension_unit,
                pieces_per_box, box_unit_name, coverage_policy, manufacturer_sqft_per_box_text,
                default_fulfillment, selling_pricing_unit, purchase_pricing_unit,
                selling_sqft_price_paisa, purchase_sqft_price_paisa
         FROM owner_product_tile_specs WHERE product_id = ? AND enabled = 1 LIMIT 1`,
      ).bind(line.productId).first();
      const spec = formatTileSpecRow(specRow);
      if (!spec) {
        return { status: 'invalid', message: `Tile specification not found for ${line.productName}.` };
      }
      try {
        const calc = computeOwnerTileLine(line.productId, spec, line.tileRequest, line.fallbackRate);
        line.qtyMicro = calc.qtyMicro;
        line.unitName = 'Pcs';
        line.unitPricePaisa = calc.effectiveUnitPricePerPiecePaisa;
        line.lineTotalPaisa = calc.lineTotalPaisa;
        line.tileSnapshot = calc.snapshot;
      } catch (err) {
        return { status: 'invalid', message: err instanceof Error ? err.message : `Invalid tile calculation at line ${line.lineNumber}.` };
      }
    }
  }

  const subtotalPaisa = parsedLines.reduce((sum, l) => sum + l.lineTotalPaisa, 0);
  const discountPaisa = toPaisa(payload.discount ?? 0, { allowZero: true });
  if (discountPaisa === null || discountPaisa > subtotalPaisa) {
    return { status: 'invalid', message: 'Discount cannot exceed subtotal.' };
  }

  // Parse optional Local Delivery Man & 3-mode Delivery Cost (S32, S33, S35)
  const rawDelivery = payload.delivery && typeof payload.delivery === 'object' && !Array.isArray(payload.delivery)
    ? (payload.delivery as Record<string, unknown>)
    : null;
  let deliveryInfoInput: {
    deliveryManPayeeId: string;
    deliveryManName: string;
    deliveryManPhone: string;
    saveAsPayee: boolean;
    deliveryCostPaisa: number;
    deliveryCostMode: DeliveryCostMode;
    courierName: string;
    bookingMemoNo: string;
    deliveryAddress: string;
    invoiceNote: string;
  } | null = null;
  if (rawDelivery) {
    const payeeId = clean(rawDelivery.deliveryManPayeeId ?? '', 48);
    const manName = clean(rawDelivery.deliveryManName ?? '', 180);
    const manPhone = clean(rawDelivery.deliveryManPhone ?? '', 60);
    const costPaisa = toPaisa(rawDelivery.deliveryCost ?? 0, { allowZero: true });
    const rawMode = String(rawDelivery.deliveryCostMode ?? 'customer_direct').trim();
    const courierName = clean(rawDelivery.courierName ?? '', 180);
    const bookingMemoNo = clean(rawDelivery.bookingMemoNo ?? '', 120);
    const deliveryAddress = clean(rawDelivery.deliveryAddress ?? '', 300);
    const invoiceNote = clean(rawDelivery.invoiceNote ?? '', 500);
    if (
      payeeId === null || manName === null || manPhone === null || costPaisa === null ||
      courierName === null || bookingMemoNo === null || deliveryAddress === null || invoiceNote === null ||
      !['shop_owner', 'customer_add', 'customer_direct'].includes(rawMode)
    ) {
      return { status: 'invalid', message: 'Invalid local delivery details.' };
    }
    deliveryInfoInput = {
      deliveryManPayeeId: payeeId,
      deliveryManName: manName,
      deliveryManPhone: manPhone,
      saveAsPayee: rawDelivery.saveAsPayee === true,
      deliveryCostPaisa: costPaisa,
      deliveryCostMode: rawMode as DeliveryCostMode,
      courierName,
      bookingMemoNo,
      deliveryAddress,
      invoiceNote,
    };
  }

  const productNetPaisa = payload.roundNewInvoice === true
    ? roundNewInvoicePaisa(subtotalPaisa - discountPaisa)
    : (subtotalPaisa - discountPaisa);
  const deliveryAddToInvoicePaisa =
    deliveryInfoInput && deliveryInfoInput.deliveryCostMode === 'customer_add'
      ? deliveryInfoInput.deliveryCostPaisa
      : 0;
  const totalPaisa = productNetPaisa + deliveryAddToInvoicePaisa;

  const rawPaid = payload.paid !== undefined ? payload.paid : (payload.paidAmount !== undefined ? payload.paidAmount : null);
  const rawLegs = parsePaymentLegs(
    payload.payments,
    payload.paymentMethod ?? 'Cash',
    payload.bankAccountId ?? '',
    rawPaid !== null ? (toPaisa(rawPaid, { allowZero: true }) ?? -1) : totalPaisa,
  );
  if (rawLegs === null) return { status: 'invalid', message: 'Invalid payment breakdown.' };

  const keepExcessAsAdvance = payload.keepExcessAsAdvance === true;
  const tenderedPaisa = rawPaid !== null
    ? toPaisa(rawPaid, { allowZero: true })
    : rawLegs.reduce((sum, l) => sum + l.amountPaisa, 0);
  if (tenderedPaisa === null) return { status: 'invalid', message: 'Invalid paid amount.' };
  const excessPaisa = Math.max(0, tenderedPaisa - totalPaisa);
  const excessAdvancePaisa = keepExcessAsAdvance ? excessPaisa : 0;
  const paidPaisa = Math.min(totalPaisa, tenderedPaisa);
  const duePaisa = Math.max(0, totalPaisa - paidPaisa);

  const paymentMethod = rawLegs.length > 1
    ? 'Multiple'
    : (rawLegs[0]?.method || (duePaisa > 0 ? 'Credit' : clean(String(payload.paymentMethod || 'Cash'), 40) || 'Cash'));

  // Idempotent replay check
  const existing = await auth.db.prepare(
    'SELECT invoice_id, total_paisa, paid_paisa, due_paisa, cogs_paisa FROM owner_v2_sales WHERE operation_id = ? LIMIT 1',
  ).bind(operationId).first();
  if (existing) {
    return {
      status: 'replayed',
      invoiceId: existing.invoice_id,
      total: paisaToTk(existing.total_paisa),
      paid: paisaToTk(existing.paid_paisa),
      due: paisaToTk(existing.due_paisa),
      cogs: paisaToTk(existing.cogs_paisa),
    };
  }

  // Resolve optional product inventory, multi-lot FIFO COGS, customer, bank accounts & open cash session
  const hasProducts = await hasTable(auth.db, 'products');
  const hasLots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');
  const hasSerials = await hasTable(auth.db, 'owner_product_serials');
  const hasSaleLineTiles = await hasTable(auth.db, 'owner_v2_sale_line_tiles');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  // Guard duplicate serial numbers within one sale and already-sold serials in registry
  const seenSerials = new Set<string>();
  for (const line of parsedLines) {
    if (!line.serialNumber) continue;
    if (seenSerials.has(line.serialNumber)) {
      return { status: 'conflict', message: `Duplicate Serial/IMEI ${line.serialNumber} in the same sale.` };
    }
    seenSerials.add(line.serialNumber);
    if (hasSerials) {
      const ser = await auth.db.prepare(
        'SELECT status FROM owner_product_serials WHERE serial_number = ? LIMIT 1',
      ).bind(line.serialNumber).first();
      if (ser && ser.status !== 'In Stock') {
        return { status: 'conflict', message: `Serial/IMEI ${line.serialNumber} is already sold or unavailable.` };
      }
    }
  }

  const lotDraws = [];
  const remainingLotMicro = new Map();
  const stockDeductions = new Map();
  let totalCogsPaisa = 0;

  for (const line of parsedLines) {
    let lineCogsPaisa = 0;
    let remainingMicro = line.qtyMicro;

    if (line.productId && hasProducts) {
      const prod = await auth.db.prepare(
        'SELECT product_id, purchase_price_text FROM products WHERE product_id = ? AND is_deleted = 0 LIMIT 1',
      ).bind(line.productId).first();
      if (prod?.product_id) {
        stockDeductions.set(prod.product_id, (stockDeductions.get(prod.product_id) || 0) + line.qtyMicro);
        const fallbackUnitCost = toPaisa(prod.purchase_price_text ?? '0', { allowZero: true }) ?? 0;

        const combinedLots: (FullTxRow & { readonly origin: 'v1' | 'v2' })[] = [];
        if (hasLots) {
          const lotsRes = await auth.db.prepare(`
            SELECT sequence, qty_micro, unit_cost_paisa, purchased_on
            FROM owner_mvp_stock_lots
            WHERE product_id = ? AND qty_micro > 0
            ORDER BY purchased_on ASC, sequence ASC
            LIMIT 50
          `).bind(prod.product_id).all();
          for (const l of lotsRes?.results || []) combinedLots.push({ ...l, origin: 'v1' });
        }
        if (hasV2Lots) {
          const v2LotsRes = await auth.db.prepare(`
            SELECT sequence, qty_micro, unit_cost_paisa, purchased_on
            FROM owner_v2_stock_lots
            WHERE product_id = ? AND status = 'Active' AND qty_micro > 0
            ORDER BY purchased_on ASC, sequence ASC
            LIMIT 50
          `).bind(prod.product_id).all();
          for (const l of v2LotsRes?.results || []) combinedLots.push({ ...l, origin: 'v2' });
        }
        combinedLots.sort((a, b) => {
          if (line.preferredLot) {
            const aPref = a.origin === line.preferredLot.origin && Number(a.sequence) === line.preferredLot.sequence;
            const bPref = b.origin === line.preferredLot.origin && Number(b.sequence) === line.preferredLot.sequence;
            if (aPref !== bPref) return aPref ? -1 : 1;
          }
          const d = String(a.purchased_on || '').localeCompare(String(b.purchased_on || ''));
          if (d !== 0) return d;
          if (a.origin !== b.origin) return a.origin === 'v1' ? -1 : 1;
          return Number(a.sequence || 0) - Number(b.sequence || 0);
        });
        for (const lot of combinedLots) {
          if (remainingMicro <= 0) break;
          const lotKey = `${lot.origin}:${lot.sequence}`;
          const avail = remainingLotMicro.has(lotKey)
            ? remainingLotMicro.get(lotKey)
            : Number(lot.qty_micro || 0);
          const take = Math.min(remainingMicro, avail);
          if (take <= 0) continue;
          remainingLotMicro.set(lotKey, avail - take);
          const lotUnitCostPaisa = Number(lot.unit_cost_paisa || 0);
          lotDraws.push({
            lineNumber: line.lineNumber,
            productId: String(prod.product_id),
            origin: lot.origin,
            lotSequence: Number(lot.sequence),
            takeMicro: take,
            unitCostPaisa: lotUnitCostPaisa,
            unitSellPaisa: line.unitPricePaisa,
          });
          lineCogsPaisa += Math.round((take / 1_000_000) * lotUnitCostPaisa);
          remainingMicro -= take;
        }
        if (remainingMicro > 0) {
          if (!allowNegativeStock) {
            return { status: 'insufficient-stock', message: `Insufficient stock for ${line.productName}.` };
          }
          lineCogsPaisa += Math.round((remainingMicro / 1_000_000) * fallbackUnitCost);
        }
      }
    }

    line.unitCostPaisa = line.qtyMicro > 0 ? Math.round((lineCogsPaisa * 1_000_000) / line.qtyMicro) : 0;
    totalCogsPaisa += lineCogsPaisa;
  }

  const openCashSeq = await getOpenCashSessionSeq(auth.db);

  // Resolve payment legs (Cash vs Bank/MFS vs Cheque vs Customer Credit)
  // Strict Wave 1 rules:
  //  - Cash excess -> change (only net Cash posts to Cash Book)
  //  - Non-Cash (+Credit) excess without keepExcessAsAdvance -> require confirm to return cash change
  //  - Online non-Cash leg MUST resolve to an active BNK- account (zero silent ৳0 drops)
  //  - Offline-queued sale may post to a deactivated original BNK- with audit warning
  let cashPaidPaisa = 0;
  let creditUsedPaisa = 0;
  let nonCashCashChangeOutPaisa = 0;
  const bankLegs: Array<ParsedPaymentLeg & { readonly bankAccountId: string; readonly amountPaisa: number }> = [];
  const chequeLegs: (ParsedPaymentLeg & { readonly resolvedDepositId: string })[] = [];
  const offlineInactiveBankIds: string[] = [];

  const cashRawLegs: ParsedPaymentLeg[] = [];
  const nonCashRawLegs: ParsedPaymentLeg[] = [];
  const creditRawLegs: ParsedPaymentLeg[] = [];
  let nonCashTenderedPaisa = 0;
  let creditTenderedPaisa = 0;
  for (const leg of rawLegs) {
    if (isCustomerCreditMethod(leg.method)) {
      creditRawLegs.push(leg);
      creditTenderedPaisa += leg.amountPaisa;
    } else if (isCashMethod(leg.method)) {
      cashRawLegs.push(leg);
    } else {
      nonCashRawLegs.push(leg);
      nonCashTenderedPaisa += leg.amountPaisa;
    }
  }

  if (!keepExcessAsAdvance && nonCashTenderedPaisa + creditTenderedPaisa > totalPaisa) {
    if (!returnCashChangeFromNonCash) {
      return {
        status: 'conflict',
        code: 'NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED',
        message: 'Non-cash payment exceeds bill total. Keep excess as Customer Advance or explicitly confirm returning cash change from drawer.',
      };
    }
    nonCashCashChangeOutPaisa = (nonCashTenderedPaisa + creditTenderedPaisa) - totalPaisa;
  }

  // Apply Credit + Non-Cash legs in full first (never silently dropped or clipped on overpayment with cash change)
  let remainingBillToCover = keepExcessAsAdvance
    ? tenderedPaisa
    : (returnCashChangeFromNonCash ? nonCashTenderedPaisa + creditTenderedPaisa : paidPaisa);
  for (const leg of [...creditRawLegs, ...nonCashRawLegs]) {
    if (remainingBillToCover <= 0) break;
    const applied = Math.min(remainingBillToCover, leg.amountPaisa);
    if (applied <= 0) continue;
    remainingBillToCover -= applied;
    if (isCustomerCreditMethod(leg.method)) {
      creditUsedPaisa += applied;
    } else if (isChequeMethod(leg.method)) {
      const depInfo = await resolveBankAccountInfo(
        auth.db,
        leg.depositAccountId || leg.bankAccountId,
        leg.accountLabel || leg.bankName || '',
        { allowInactive: isOfflineSync && Boolean(leg.depositAccountId || leg.bankAccountId) },
      );
      if ((leg.depositAccountId || leg.bankAccountId) && !depInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Active bank account is required for cheque deposit reference.',
        };
      }
      chequeLegs.push({ ...leg, amountPaisa: applied, resolvedDepositId: depInfo.id });
    } else {
      const bankInfo = await resolveBankAccountInfo(
        auth.db,
        leg.bankAccountId,
        leg.accountLabel || leg.method,
        { allowInactive: isOfflineSync && Boolean(leg.bankAccountId) },
      );
      if (!bankInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Active bank/MFS account is required for non-cash payment legs.',
        };
      }
      if (bankInfo.status === 'Inactive' && !offlineInactiveBankIds.includes(bankInfo.id)) {
        offlineInactiveBankIds.push(bankInfo.id);
      }
      bankLegs.push({ ...leg, bankAccountId: bankInfo.id, amountPaisa: applied });
    }
  }
  // Apply Cash legs up to remaining bill (Cash excess stays as customer change — net Cash posts to Cash Book)
  let remainingForCash = keepExcessAsAdvance
    ? remainingBillToCover
    : Math.max(0, totalPaisa - creditUsedPaisa - nonCashTenderedPaisa);
  for (const leg of cashRawLegs) {
    if (remainingForCash <= 0) break;
    const applied = Math.min(remainingForCash, leg.amountPaisa);
    if (applied <= 0) continue;
    remainingForCash -= applied;
    cashPaidPaisa += applied;
  }
  const externalPaidAppliedPaisa = Math.max(0, paidPaisa - creditUsedPaisa);

  const hasCashSessionGate = await isCashSessionRequired(auth.db);
  if ((cashPaidPaisa > 0 || nonCashCashChangeOutPaisa > 0) && openCashSeq === null && hasCashSessionGate) {
    return { status: 'session-required', message: 'Open a Cash Session before posting cash sales or cash change.' };
  }

  // Resolve Local Delivery Man Payee & Shop Owner Delivery Expense requirements (S32, S33)
  const hasDeliveryTable = await hasTable(auth.db, 'owner_v2_sale_delivery_info');
  const hasExpensePayees = await hasTable(auth.db, 'owner_expense_payees');
  const hasExpenses = await hasTable(auth.db, 'owner_expenses');
  let resolvedDeliveryPayeeId = '';
  let resolvedDeliveryManName = '';
  let resolvedDeliveryManPhone = '';
  let createDeliveryPayee = false;
  let deliveryExpenseId = '';
  let shopOwnerDeliveryCostPaisa = 0;

  if (deliveryInfoInput) {
    resolvedDeliveryPayeeId = deliveryInfoInput.deliveryManPayeeId;
    resolvedDeliveryManName = deliveryInfoInput.deliveryManName;
    resolvedDeliveryManPhone = deliveryInfoInput.deliveryManPhone;
    if (resolvedDeliveryPayeeId && hasExpensePayees) {
      const payeeRow = await auth.db.prepare(
        "SELECT payee_id, payee_name, phone FROM owner_expense_payees WHERE payee_id = ? AND status = 'Active' LIMIT 1",
      ).bind(resolvedDeliveryPayeeId).first();
      if (!payeeRow) {
        return { status: 'conflict', message: 'Selected delivery man payee is inactive or missing.' };
      }
      resolvedDeliveryManName = resolvedDeliveryManName || String(payeeRow.payee_name || '');
      resolvedDeliveryManPhone = resolvedDeliveryManPhone || String(payeeRow.phone || '');
    } else if (!resolvedDeliveryPayeeId && deliveryInfoInput.saveAsPayee && resolvedDeliveryManName && hasExpensePayees) {
      resolvedDeliveryPayeeId = nextOwnerRecordId('EPY-', nowMs);
      createDeliveryPayee = true;
    }
    if (deliveryInfoInput.deliveryCostMode === 'shop_owner' && deliveryInfoInput.deliveryCostPaisa > 0) {
      shopOwnerDeliveryCostPaisa = deliveryInfoInput.deliveryCostPaisa;
      if (openCashSeq === null && hasCashSessionGate) {
        return { status: 'session-required', message: 'Open a Cash Session before posting a Shop Owner delivery Cash Expense.' };
      }
      if (hasExpenses) {
        deliveryExpenseId = nextOwnerRecordId('EXP-D-', nowMs);
      }
    }
  }

  // Resolve / auto-create / duplicate-phone-check Customer Party (Rules 1, 2A, 3A, 4A, 5aA, 5bB)
  const autoSaveCustomers = await isAutoSaveCustomersEnabled(auth.db);
  const requireCustomerAccount =
    (payload.requireCustomerForDue === true && duePaisa > 0) ||
    excessAdvancePaisa > 0 ||
    creditUsedPaisa > 0;
  const customerRes = await prepareSaleCustomerResolution(auth, {
    rawCustomerId,
    linkExistingPartyId,
    customerName,
    customerPhone,
    customerAddress,
    autoCreateWhenNamed:
      autoSaveCustomers ||
      duePaisa > 0 ||
      excessAdvancePaisa > 0 ||
      creditUsedPaisa > 0 ||
      payload.autoCreateCustomer === true,
    requireCustomerAccount,
    allowDuplicatePhone: payload.allowDuplicatePhone === true,
    nowMs,
  });
  if (customerRes.status !== 'ok') {
    return customerRes;
  }
  const resolvedCustomerId = customerRes.customerId || (await resolveCustomerId(auth.db, rawCustomerId));
  const finalCustomerName = customerRes.customerName || customerName;
  const finalCustomerPhone = customerRes.customerPhone || customerPhone;
  const finalCustomerAddress = customerRes.customerAddress || customerAddress;

  if (creditUsedPaisa > 0) {
    if (!resolvedCustomerId) {
      return { status: 'customer-required', message: 'Customer Credit requires an existing Customer account.' };
    }
    const availCreditPaisa = await readCustomerAdvanceBalancePaisa(auth.db, resolvedCustomerId);
    if (creditUsedPaisa > availCreditPaisa) {
      return {
        status: 'conflict',
        message: `Customer Credit (৳${formatPaisaText(creditUsedPaisa)}) exceeds available advance balance (৳${formatPaisaText(availCreditPaisa)}).`,
      };
    }
  }

  const invoiceId = offlineNo || nextOwnerRecordId('INV-V2-', nowMs);
  const originMode = offlineNo ? 'OFFLINE' : 'ONLINE';
  const actorId = formatActorId(ownerSubject, isStaff);

  const insertConds = [auth.sql];
  const insertBinds = [...auth.bindings];
  if (!allowNegativeStock && hasStock) {
    for (const [prodId, qtyMicro] of stockDeductions.entries()) {
      insertConds.push('EXISTS(SELECT 1 FROM owner_mvp_product_stock WHERE product_id = ? AND quantity_micro >= ?)');
      insertBinds.push(prodId, qtyMicro);
    }
  }
  if (hasSerials) {
    for (const serNum of seenSerials) {
      insertConds.push("NOT EXISTS(SELECT 1 FROM owner_product_serials WHERE serial_number = ? AND status <> 'In Stock')");
      insertBinds.push(String(serNum));
    }
  }
  const saleExistsGuard = 'EXISTS(SELECT 1 FROM owner_v2_sales WHERE invoice_id = ?)';

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_v2_sales(
        invoice_id, operation_id, sale_date, customer_id, customer_name, customer_phone,
        customer_address, subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
        cogs_paisa, payment_method, payments_json, notes_text, backdate_reason,
        origin_mode, status, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Posted', ?, ?, ?
      WHERE ${insertConds.join(' AND ')}
      RETURNING sequence, invoice_id
    `).bind(
      invoiceId, operationId, saleDate, resolvedCustomerId, finalCustomerName, finalCustomerPhone,
      finalCustomerAddress, subtotalPaisa, discountPaisa, totalPaisa, paidPaisa, duePaisa,
      totalCogsPaisa, paymentMethod, JSON.stringify(rawLegs), notes, backdateReason,
      originMode, actorId, nowMs, nowMs, ...insertBinds,
    ),
  ];

  // Atomically create / upgrade Customer Party inside the same sale batch before ledger writes
  stmts.push(...customerRes.buildStmts(saleExistsGuard, [invoiceId]));

  for (const line of parsedLines) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_v2_sale_lines(
          sale_sequence, line_number, product_id, product_name, unit_name,
          quantity_micro, unit_price_paisa, unit_cost_paisa, line_total_paisa, serial_number
        )
        SELECT s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM owner_v2_sales s
        WHERE s.invoice_id = ? AND ${auth.sql}
      `).bind(
        line.lineNumber, line.productId, line.productName, line.unitName,
        line.qtyMicro, line.unitPricePaisa, line.unitCostPaisa, line.lineTotalPaisa,
        line.serialNumber, invoiceId, ...auth.bindings,
      ),
    );
    if (line.tileSnapshot && hasSaleLineTiles) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_sale_line_tiles(sale_sequence, line_number, tile_snapshot_json)
          SELECT s.sequence, ?, ?
          FROM owner_v2_sales s
          WHERE s.invoice_id = ? AND ${auth.sql}
        `).bind(line.lineNumber, JSON.stringify(line.tileSnapshot), invoiceId, ...auth.bindings),
      );
    }
    if (line.serialNumber && hasSerials) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_product_serials
          SET status = 'Sold', sale_invoice_id = ?, customer_name = ?, customer_phone = ?,
              actor_id = ?, updated_at_ms = ?
          WHERE serial_number = ? AND status = 'In Stock' AND ${auth.sql} AND ${saleExistsGuard}
        `).bind(invoiceId, customerName, customerPhone, actorId, nowMs, line.serialNumber, ...auth.bindings, invoiceId),
      );
    }
  }

  for (const draw of lotDraws) {
    const lotTable = draw.origin === 'v2' ? 'owner_v2_stock_lots' : 'owner_mvp_stock_lots';
    stmts.push(
      auth.db.prepare(`
        UPDATE ${lotTable}
        SET qty_micro = MAX(0, qty_micro - ?)
        WHERE sequence = ? AND ${auth.sql} AND ${saleExistsGuard}
      `).bind(draw.takeMicro, draw.lotSequence, ...auth.bindings, invoiceId),
    );
    if (hasSaleLotDraws) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_sale_lot_draws(
            sale_sequence, invoice_id, line_number, product_id,
            lot_origin, lot_sequence, qty_micro, returned_micro,
            unit_cost_paisa, unit_sell_paisa, created_at_ms
          )
          SELECT s.sequence, s.invoice_id, ?, ?, ?, ?, ?, 0, ?, ?, ?
          FROM owner_v2_sales s
          WHERE s.invoice_id = ? AND ${auth.sql}
        `).bind(
          draw.lineNumber, draw.productId, draw.origin, draw.lotSequence,
          draw.takeMicro, draw.unitCostPaisa, draw.unitSellPaisa, nowMs,
          invoiceId, ...auth.bindings,
        ),
      );
    }
  }

  if (hasStock) {
    for (const [prodId, qtyMicro] of stockDeductions.entries()) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_mvp_product_stock
          SET quantity_micro = MAX(0, quantity_micro - ?)
          WHERE product_id = ? AND ${auth.sql} AND ${saleExistsGuard}
        `).bind(qtyMicro, prodId, ...auth.bindings, invoiceId),
      );
    }
  }

  if (cashPaidPaisa > 0 && openCashSeq !== null && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-S-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${saleExistsGuard}
      `).bind(
        cashEntryId, `sale:${operationId}`, openCashSeq, saleDate, invoiceId,
        cashPaidPaisa, `POS V2 Sale ${invoiceId} (${customerName})`, notes, actorId, nowMs,
        ...auth.bindings, invoiceId,
      ),
    );
  }
  if (nonCashCashChangeOutPaisa > 0 && openCashSeq !== null && hasCashBook) {
    const hasOdCol = await hasCashBookColumn(auth.db, 'allow_overdraft');
    const chgCashEntryId = nextOwnerRecordId('CSH-SC-', nowMs + 1);
    const odFlag = !isStaff && allowCashOverdraft ? 1 : 0;
    stmts.push(
      hasOdCol
        ? auth.db.prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms, allow_overdraft
            )
            SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${saleExistsGuard}
          `).bind(
            chgCashEntryId, `sale-chg:${operationId}`.slice(0, 64), openCashSeq, saleDate, invoiceId,
            nonCashCashChangeOutPaisa, `Cash change returned for non-cash overpayment on ${invoiceId}`, notes, actorId, nowMs, odFlag,
            ...auth.bindings, invoiceId,
          )
        : auth.db.prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${saleExistsGuard}
          `).bind(
            chgCashEntryId, `sale-chg:${operationId}`.slice(0, 64), openCashSeq, saleDate, invoiceId,
            nonCashCashChangeOutPaisa, `Cash change returned for non-cash overpayment on ${invoiceId}`, notes, actorId, nowMs,
            ...auth.bindings, invoiceId,
          ),
    );
  }

  // Local Delivery Man Payee, Shop Owner Cash Expense, and Delivery Snapshot (S32, S33, S35)
  if (deliveryInfoInput) {
    if (createDeliveryPayee && resolvedDeliveryPayeeId && hasExpensePayees) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_expense_payees(payee_id, payee_name, phone, description, status, created_at_ms)
          SELECT ?, ?, ?, 'Local Delivery Man', 'Active', ?
          WHERE ${auth.sql} AND ${saleExistsGuard}
        `).bind(
          resolvedDeliveryPayeeId, resolvedDeliveryManName, resolvedDeliveryManPhone, nowMs,
          ...auth.bindings, invoiceId,
        ),
      );
    }
    if (shopOwnerDeliveryCostPaisa > 0 && deliveryExpenseId && hasExpenses) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_expenses(
            expense_id, expense_date, category_id, category_name, payee_id, payee_name,
            amount_paisa, payment_method, bank_account_id, reference_text, notes_text,
            status, actor_id, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, '', 'Local Delivery', ?, ?, ?, 'Cash', '', ?, ?, 'Active', ?, ?, ?
          WHERE ${auth.sql} AND ${saleExistsGuard}
        `).bind(
          deliveryExpenseId, saleDate, resolvedDeliveryPayeeId,
          resolvedDeliveryManName || 'Walk-in Delivery',
          shopOwnerDeliveryCostPaisa, invoiceId,
          `Delivery cost for ${invoiceId}${resolvedDeliveryManPhone ? ` (${resolvedDeliveryManPhone})` : ''}`,
          actorId, nowMs, nowMs, ...auth.bindings, invoiceId,
        ),
      );
      if (openCashSeq !== null && hasCashBook) {
        const expCashId = nextOwnerRecordId('CSH-DE-', nowMs);
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, 'Expense', ?, ?, 0, ?, ?, ?, ?
            WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_expenses WHERE expense_id = ?)
          `).bind(
            expCashId, `del-exp:${operationId}`.slice(0, 64), openCashSeq, saleDate,
            deliveryExpenseId, shopOwnerDeliveryCostPaisa,
            `Local Delivery Expense ${invoiceId} (${resolvedDeliveryManName || 'Walk-in'})`,
            notes, actorId, nowMs, ...auth.bindings, deliveryExpenseId,
          ),
        );
      }
    }
    if (hasDeliveryTable) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_sale_delivery_info(
            invoice_id, sale_sequence, delivery_man_payee_id, delivery_man_name, delivery_man_phone,
            delivery_cost_paisa, delivery_cost_mode, delivery_expense_id,
            courier_name, booking_memo_no, delivery_address, invoice_note,
            last_operation_id, version, updated_at_ms
          )
          SELECT s.invoice_id, s.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?
          FROM owner_v2_sales s
          WHERE s.invoice_id = ? AND ${auth.sql}
        `).bind(
          resolvedDeliveryPayeeId, resolvedDeliveryManName, resolvedDeliveryManPhone,
          deliveryInfoInput.deliveryCostPaisa, deliveryInfoInput.deliveryCostMode, deliveryExpenseId,
          deliveryInfoInput.courierName, deliveryInfoInput.bookingMemoNo,
          deliveryInfoInput.deliveryAddress, deliveryInfoInput.invoiceNote,
          operationId, nowMs, invoiceId, ...auth.bindings,
        ),
      );
    }
  }

  if (hasBankBook) {
    for (let idx = 0; idx < bankLegs.length; idx += 1) {
      const leg = bankLegs[idx];
      if (!leg.bankAccountId || leg.amountPaisa <= 0) continue;
      const bankEntryId = nextOwnerRecordId('BKE-S-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Sale Receipt', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${saleExistsGuard}
        `).bind(
          bankEntryId, leg.bankAccountId, saleDate, leg.amountPaisa, invoiceId,
          `POS V2 Sale ${invoiceId} (${leg.method})`, notes, actorId, nowMs, ...auth.bindings, invoiceId,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, bankEntryId),
      );
    }
  }

  // Rule S02: Cheque payment legs create linked PENDING ('Received') cheques with ZERO immediate Bank impact
  if (chequeLegs.length > 0 && (await hasTable(auth.db, 'owner_cheques'))) {
    for (let idx = 0; idx < chequeLegs.length; idx += 1) {
      const cLeg = chequeLegs[idx];
      if (cLeg.amountPaisa <= 0) continue;
      const chqId = nextOwnerRecordId('CHQ-S-', nowMs + idx);
      const chqOpId = `sale-chq:${operationId}:${idx}`.slice(0, 64);
      const chqNum = cLeg.chequeNumber || `CHQ-${invoiceId}`;
      const chqBank = cLeg.bankName || cLeg.accountLabel || 'Customer Bank';
      const chqDate = cLeg.chequeDate || saleDate;
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cheques(
            cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
            account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
            deposit_account_id, deposit_account_name, reference_text, notes_text,
            status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, 'Received', ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Received', '', '', ?, ?, ?
          WHERE ${auth.sql} AND ${saleExistsGuard}
        `).bind(
          chqId, chqOpId, chqNum, chqBank, cLeg.amountPaisa,
          resolvedCustomerId || '', finalCustomerName || 'Walk-in',
          saleDate, chqDate, cLeg.resolvedDepositId, cLeg.accountLabel || '',
          invoiceId, notes || `POS V2 Sale ${invoiceId} cheque`,
          actorId, nowMs, nowMs, ...auth.bindings, invoiceId,
        ),
      );
    }
  }

  if (resolvedCustomerId && hasCustomerLedger) {
    const ledId = nextOwnerRecordId('CLD-S-', nowMs);
    const ledMethod = cashPaidPaisa > 0 && bankLegs.length === 0 ? 'Cash' : (bankLegs.length > 0 ? 'Bank' : (creditUsedPaisa > 0 ? 'Store Credit' : ''));
    const firstBankId = bankLegs.find(l => l.bankAccountId)?.bankAccountId || '';
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_customer_ledger(
          entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
          discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
          status, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, 'Sale', ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
        WHERE ${auth.sql} AND ${saleExistsGuard}
      `).bind(
        ledId, resolvedCustomerId, saleDate, totalPaisa, externalPaidAppliedPaisa, discountPaisa,
        ledMethod, firstBankId, invoiceId, notes, actorId, nowMs, ...auth.bindings, invoiceId,
      ),
    );
    if (excessAdvancePaisa > 0) {
      const advLedId = nextOwnerRecordId('CLD-SA-', nowMs + 1);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_customer_ledger(
            entry_id, customer_id, entry_date, entry_type, debit_paisa, credit_paisa,
            discount_paisa, payment_method, bank_account_id, invoice_id, notes_text,
            status, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Payment', 0, ?, 0, ?, ?, ?, ?, 'Active', ?, ?
          WHERE ${auth.sql} AND ${saleExistsGuard}
        `).bind(
          advLedId, resolvedCustomerId, saleDate, excessAdvancePaisa,
          cashPaidPaisa > 0 ? 'Cash' : 'Bank', firstBankId, invoiceId,
          `Overpayment kept as Customer Advance on ${invoiceId}`,
          actorId, nowMs, ...auth.bindings, invoiceId,
        ),
      );
    }
  }

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-S-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'pos_v2', 'CREATE_SALE', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${saleExistsGuard}
      `).bind(
        audId, invoiceId, actorId,
        `POS V2 Sale ${invoiceId}: ${customerName} · ৳${formatPaisaText(totalPaisa)} (Paid ৳${formatPaisaText(paidPaisa)}, Due ৳${formatPaisaText(duePaisa)})`,
        JSON.stringify({ invoiceId, lineCount: parsedLines.length, totalPaisa, paidPaisa, duePaisa, cogsPaisa: totalCogsPaisa }),
        nowMs, ...auth.bindings, invoiceId,
      ),
    );
    if (offlineInactiveBankIds.length > 0) {
      const offAudId = nextOwnerRecordId('AUD-OIB-', nowMs + 2);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'pos_v2', 'OFFLINE_INACTIVE_BANK_WARNING', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${saleExistsGuard}
        `).bind(
          offAudId, invoiceId, actorId,
          `Offline-queued sale ${invoiceId} synced against deactivated bank(s): ${offlineInactiveBankIds.join(', ')}`,
          JSON.stringify({ invoiceId, offlineInvoiceNumber: offlineNo, inactiveBankIds: offlineInactiveBankIds }),
          nowMs, ...auth.bindings, invoiceId,
        ),
      );
    }
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  let results;
  try {
    results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (/CASH_OVERDRAFT_NOT_ALLOWED|CASH_OVERDRAFT_OWNER_ONLY|OWNER_CASH_INSUFFICIENT_DRAWER/i.test(errMsg)) {
      return {
        status: 'conflict',
        code: 'INSUFFICIENT_CASH_DRAWER',
        message: 'Insufficient cash in open drawer. Staff cannot overdraw cash; Owner/Admin must explicitly confirm cash overdraft.',
      };
    }
    if (/UNIQUE constraint failed.*operation_id/i.test(errMsg)) {
      const winner = await auth.db.prepare(
        'SELECT invoice_id, total_paisa, paid_paisa, due_paisa, cogs_paisa FROM owner_v2_sales WHERE operation_id = ? LIMIT 1',
      ).bind(operationId).first();
      if (winner) {
        return {
          status: 'replayed',
          invoiceId: winner.invoice_id,
          total: paisaToTk(winner.total_paisa),
          paid: paisaToTk(winner.paid_paisa),
          due: paisaToTk(winner.due_paisa),
          cogs: paisaToTk(winner.cogs_paisa),
        };
      }
    }
    throw err;
  }
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) {
    if (seenSerials.size > 0 && hasSerials) {
      return { status: 'conflict', message: 'One or more Serial/IMEI numbers are no longer in stock.' };
    }
    if (!allowNegativeStock) {
      return { status: 'insufficient-stock', message: 'Insufficient stock for one or more items.' };
    }
    return { status: 'unavailable' };
  }

  return {
    status: 'created',
    invoiceId,
    saleDate,
    customerId: resolvedCustomerId,
    createdCustomer: customerRes.createdCustomer,
    addedCustomerRole: customerRes.addedCustomerRole,
    subtotal: paisaToTk(subtotalPaisa),
    discount: paisaToTk(discountPaisa),
    total: paisaToTk(totalPaisa),
    paid: paisaToTk(paidPaisa),
    due: paisaToTk(duePaisa),
    excessAdvance: paisaToTk(excessAdvancePaisa),
    customerCreditUsed: paisaToTk(creditUsedPaisa),
    cogs: paisaToTk(totalCogsPaisa),
    paymentMethod,
    lineCount: parsedLines.length,
    ...(deliveryInfoInput
      ? {
          deliveryInfo: {
            invoiceId,
            deliveryManPayeeId: resolvedDeliveryPayeeId,
            deliveryManName: resolvedDeliveryManName,
            deliveryManPhone: resolvedDeliveryManPhone,
            deliveryCost: paisaToTk(deliveryInfoInput.deliveryCostPaisa),
            deliveryCostPaisa: deliveryInfoInput.deliveryCostPaisa,
            deliveryCostMode: deliveryInfoInput.deliveryCostMode,
            deliveryExpenseId,
            courierName: deliveryInfoInput.courierName,
            bookingMemoNo: deliveryInfoInput.bookingMemoNo,
            deliveryAddress: deliveryInfoInput.deliveryAddress,
            invoiceNote: deliveryInfoInput.invoiceNote,
            version: 1,
            updatedAtMs: nowMs,
          },
        }
      : {}),
  };
}

/**
 * Posts a full V2 Multi-Item Purchase with Discounts, Cash/Bank/MFS/Split/Partial/Credit
 * payments, Stock replenishment, Supplier Due update & Backdating.
 */
export async function postOwnerFullPurchaseV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly payload?: unknown; readonly nowMs?: number } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid purchase JSON payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const rawItems = Array.isArray(payload.items) ? payload.items : Array.isArray(payload.lines) ? payload.lines : [];
  if (rawItems.length < 1 || rawItems.length > 100) {
    return { status: 'invalid', message: 'Purchase must contain 1–100 line items.' };
  }

  const operationId = clean(payload.operationId ?? '', 64) || crypto.randomUUID();
  if (!OP_RE.test(operationId)) return { status: 'invalid', message: 'Invalid operationId.' };

  const rawPurchaseDate = payload.date ?? payload.purchaseDate;
  const purchaseDate = (rawPurchaseDate === undefined || rawPurchaseDate === null || rawPurchaseDate === '')
    ? dhakaTodayIso(nowMs)
    : clean(rawPurchaseDate, 10);
  if (!purchaseDate || !DATE_RE.test(purchaseDate)) return { status: 'invalid', message: 'Valid YYYY-MM-DD purchase date is required.' };

  const supplierName = clean(payload.supplierName ?? payload.supplier ?? 'Supplier', 180) || 'Supplier';
  const rawSupplierId = clean(payload.supplierId ?? '', 64);
  const supplierBillRef = clean(payload.supplierBillRef ?? payload.referenceNo ?? '', 80);
  const notes = clean(payload.notes ?? '', 500);
  const backdateReason = clean(payload.backdateReason ?? '', 250);
  if (rawSupplierId === null || supplierBillRef === null || notes === null || backdateReason === null) {
    return { status: 'invalid', message: 'Invalid text field in purchase payload.' };
  }

  const parsedLines = [];
  let subtotalPaisa = 0;
  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (!it || typeof it !== 'object') return { status: 'invalid', message: `Invalid purchase line ${i + 1}.` };
    const productId = clean(String(it.productId ?? it.product_id ?? ''), 48);
    const productName = clean(String(it.name ?? it.productName ?? ''), 180) || productId;
    const unitName = clean(String(it.unit ?? it.unitName ?? 'pcs'), 32) || 'pcs';
    const qtyMicro = toMicro(it.qty ?? it.quantity);
    const unitCostPaisa = toPaisa(it.unitCost ?? it.unitPrice ?? it.cost ?? it.rate, { allowZero: true });
    const unitSellPaisa = toPaisa(it.sellingPrice ?? it.sellPrice ?? 0, { allowZero: true });
    if (productId === null || !productName || qtyMicro === null || unitCostPaisa === null || unitSellPaisa === null) {
      return { status: 'invalid', message: `Invalid product, quantity, or cost at line ${i + 1}.` };
    }
    const computedLine = Math.round((qtyMicro / 1_000_000) * unitCostPaisa);
    const lineTotalPaisa = it.lineTotal !== undefined ? toPaisa(it.lineTotal, { allowZero: true }) : computedLine;
    if (lineTotalPaisa === null) return { status: 'invalid', message: `Invalid lineTotal at line ${i + 1}.` };
    subtotalPaisa += lineTotalPaisa;
    parsedLines.push({
      lineNumber: i + 1,
      productId,
      productName,
      unitName,
      qtyMicro,
      unitCostPaisa,
      unitSellPaisa,
      lineTotalPaisa,
    });
  }

  const discountPaisa = toPaisa(payload.discount ?? 0, { allowZero: true });
  if (discountPaisa === null || discountPaisa > subtotalPaisa) {
    return { status: 'invalid', message: 'Discount cannot exceed subtotal.' };
  }
  const totalPaisa = subtotalPaisa - discountPaisa;

  const rawPaid = payload.paid !== undefined ? payload.paid : (payload.paidAmount !== undefined ? payload.paidAmount : 0);
  const paidPaisa = toPaisa(rawPaid, { allowZero: true });
  if (paidPaisa === null || paidPaisa > totalPaisa) {
    return { status: 'invalid', message: 'Paid amount must be between 0 and purchase total.' };
  }
  const duePaisa = totalPaisa - paidPaisa;

  const rawLegs = parsePaymentLegs(
    payload.payments,
    payload.paymentMethod ?? (paidPaisa > 0 ? 'Cash' : 'Credit'),
    payload.bankAccountId ?? '',
    paidPaisa,
  );
  if (rawLegs === null) return { status: 'invalid', message: 'Invalid payment breakdown.' };

  const parsedExtraCosts = parsePurchaseExtraCosts(payload.extraCosts);
  if (parsedExtraCosts === null) {
    return { status: 'invalid', message: 'Invalid extraCosts array. Category must be Transport/Labour/Delivery/Other, amount > 0, method Cash/Bank/Mobile Banking.' };
  }
  const updateMasterSellingPriceFlag = payload.updateMasterSellingPrice === true;

  const paymentMethod = rawLegs.length > 1
    ? 'Multiple'
    : (rawLegs[0]?.method || (duePaisa > 0 ? 'Credit' : 'Cash'));

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const [preAuthPur] = await auth.db.batch<D1QueryResultLike<FullTxRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthPur?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const existing = await auth.db.prepare(
    'SELECT purchase_id, total_paisa, paid_paisa, due_paisa FROM owner_v2_purchases WHERE operation_id = ? LIMIT 1',
  ).bind(operationId).first();
  if (existing) {
    return {
      status: 'replayed',
      purchaseId: existing.purchase_id,
      total: paisaToTk(existing.total_paisa),
      paid: paisaToTk(existing.paid_paisa),
      due: paisaToTk(existing.due_paisa),
    };
  }

  // Rule P01: Reject extraCosts unless 'Enable Purchase Extra Costs' is ON
  if (parsedExtraCosts.length > 0 && !(await isPurchaseToggleEnabled(auth.db, PURCHASE_EXTRA_COSTS_TOGGLE_KEY))) {
    return {
      status: 'disabled',
      code: 'PURCHASE_EXTRA_COSTS_DISABLED',
      message: 'Enable "Enable Purchase Extra Costs" in Settings -> Purchases before adding purchase extra costs.',
    };
  }

  const hasProducts = await hasTable(auth.db, 'products');
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const hasExtraCostsTbl = await hasTable(auth.db, 'owner_v2_purchase_extra_costs');
  const hasLineCostAllocTbl = await hasTable(auth.db, 'owner_v2_purchase_line_cost_allocations');

  const resolvedSupplierId = await resolveSupplierId(auth.db, rawSupplierId);
  const openCashSeq = await getOpenCashSessionSeq(auth.db);

  let cashPaidPaisa = 0;
  let supplierAdvanceUsedPaisa = 0;
  const bankLegs: Array<ParsedPaymentLeg & { readonly bankAccountId: string; readonly amountPaisa: number }> = [];
  const chequeLegs: Array<ParsedPaymentLeg & { readonly resolvedDepositId: string; readonly amountPaisa: number }> = [];
  let remainingApplied = paidPaisa;
  for (const leg of rawLegs) {
    if (remainingApplied <= 0) break;
    const applied = Math.min(remainingApplied, leg.amountPaisa);
    remainingApplied -= applied;
    if (isCashMethod(leg.method)) {
      cashPaidPaisa += applied;
    } else if (isChequeMethod(leg.method)) {
      const depInfo = await resolveBankAccountInfo(auth.db, leg.depositAccountId || leg.bankAccountId || '', leg.accountLabel || '', { allowInactive: false });
      if ((leg.depositAccountId || leg.bankAccountId) && !depInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Selected bank account for supplier cheque is inactive or missing.',
        };
      }
      chequeLegs.push({ ...leg, resolvedDepositId: depInfo.id, amountPaisa: applied });
    } else if (isSupplierAdvanceMethod(leg.method)) {
      supplierAdvanceUsedPaisa += applied;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId, leg.accountLabel || leg.method, { allowInactive: false });
      if (!bankInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Active bank/MFS account is required for non-cash purchase payments.',
        };
      }
      bankLegs.push({ ...leg, bankAccountId: bankInfo.id, amountPaisa: applied });
    }
  }

  // Rule P03: Supplier Cheque & Supplier Advance Spend require 'Enable Purchase Cheque Advance' ON
  if ((chequeLegs.length > 0 || supplierAdvanceUsedPaisa > 0) && !(await isPurchaseToggleEnabled(auth.db, PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY))) {
    return {
      status: 'disabled',
      code: 'PURCHASE_CHEQUE_ADVANCE_DISABLED',
      message: 'Enable "Enable Purchase Cheque Advance" in Settings -> Purchases before using Supplier Cheque or Supplier Advance payments.',
    };
  }

  if (supplierAdvanceUsedPaisa > 0) {
    if (!resolvedSupplierId) {
      return { status: 'invalid', message: 'A valid active supplier is required to spend Supplier Advance.' };
    }
    const supBalRow = await auth.db
      .prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id = ? LIMIT 1')
      .bind(resolvedSupplierId)
      .first<{ readonly current_due_paisa?: number }>();
    const availAdvancePaisa = Math.max(0, -Number(supBalRow?.current_due_paisa || 0));
    if (availAdvancePaisa < supplierAdvanceUsedPaisa) {
      return {
        status: 'conflict',
        code: 'INSUFFICIENT_SUPPLIER_ADVANCE',
        message: `Available Supplier Advance (৳${formatPaisaText(availAdvancePaisa)}) is less than requested ৳${formatPaisaText(supplierAdvanceUsedPaisa)}.`,
      };
    }
  }

  // Resolve Extra Cost Cash/Bank channels (P01: strictly Cash/Bank/Mobile Banking, never Supplier Due)
  let extraCostCashPaisa = 0;
  let totalExtraCostPaisa = 0;
  const resolvedExtraCosts: Array<ParsedPurchaseExtraCost & { readonly resolvedBankId: string }> = [];
  for (const ec of parsedExtraCosts) {
    totalExtraCostPaisa += ec.amountPaisa;
    if (isCashMethod(ec.method)) {
      extraCostCashPaisa += ec.amountPaisa;
      resolvedExtraCosts.push({ ...ec, resolvedBankId: '' });
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, ec.bankAccountId, ec.accountLabel || ec.method, { allowInactive: false });
      if (!bankInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: `Active bank/MFS account is required for ${ec.category} extra cost (${ec.method}).`,
        };
      }
      resolvedExtraCosts.push({ ...ec, resolvedBankId: bankInfo.id });
    }
  }

  const totalCashOutPaisa = cashPaidPaisa + extraCostCashPaisa;
  if (totalCashOutPaisa > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before posting cash purchases or cash extra costs.' };
  }

  // Rules P04 & P05: Exact BigInt By-Value Bill Discount + Landed Cost allocation
  const landedAllocations = computePurchaseLineLandedCosts(
    parsedLines.map((l) => ({ qtyMicro: l.qtyMicro, baseSubtotalPaisa: l.lineTotalPaisa })),
    discountPaisa,
    totalExtraCostPaisa,
  );

  const hasV2Lots = await ensureV2StockLotsTable(auth.db);
  const hasLotPricing = await hasTable(auth.db, 'owner_v2_stock_lot_pricing');
  const lotPricingMode = await readLotSellingPriceMode(auth.db);

  const validProductIds = new Set<string>();
  if (hasProducts) {
    for (const line of parsedLines) {
      if (!line.productId) continue;
      const found = await auth.db.prepare(
        'SELECT product_id FROM products WHERE product_id = ? AND is_deleted = 0 LIMIT 1',
      ).bind(line.productId).first();
      if (found?.product_id) {
        validProductIds.add(String(found.product_id));
      }
    }
  }

  const purchaseId = nextOwnerRecordId('PUR-V2-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);
  const advanceCasSql = supplierAdvanceUsedPaisa > 0
    ? ' AND EXISTS(SELECT 1 FROM owner_supplier_master sm WHERE sm.supplier_id = ? AND sm.current_due_paisa <= ?)'
    : '';
  const advanceCasBinds = supplierAdvanceUsedPaisa > 0
    ? [resolvedSupplierId, -supplierAdvanceUsedPaisa]
    : [];
  const purExistsGuard = "EXISTS(SELECT 1 FROM owner_v2_purchases WHERE purchase_id = ? AND status = 'Posted')";

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_v2_purchases(
        purchase_id, operation_id, purchase_date, supplier_id, supplier_name, supplier_bill_ref,
        subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
        payment_method, payments_json, notes_text, backdate_reason,
        status, actor_id, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Posted', ?, ?, ?
      WHERE ${auth.sql}${advanceCasSql}
      RETURNING sequence, purchase_id
    `).bind(
      purchaseId, operationId, purchaseDate, resolvedSupplierId, supplierName, supplierBillRef,
      subtotalPaisa, discountPaisa, totalPaisa, paidPaisa, duePaisa,
      paymentMethod, JSON.stringify(rawLegs), notes, backdateReason,
      actorId, nowMs, nowMs, ...auth.bindings, ...advanceCasBinds,
    ),
  ];

  for (let i = 0; i < parsedLines.length; i += 1) {
    const line = parsedLines[i];
    const alloc = landedAllocations[i];
    const effectiveUnitCostPaisa = alloc.effectiveUnitCostPaisa;
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_v2_purchase_lines(
          purchase_sequence, line_number, product_id, product_name, unit_name,
          quantity_micro, unit_cost_paisa, unit_sell_paisa, line_total_paisa
        )
        SELECT p.sequence, ?, ?, ?, ?, ?, ?, ?, ?
        FROM owner_v2_purchases p
        WHERE p.purchase_id = ? AND ${auth.sql}
      `).bind(
        line.lineNumber, line.productId, line.productName, line.unitName,
        line.qtyMicro, line.unitCostPaisa, line.unitSellPaisa, line.lineTotalPaisa,
        purchaseId, ...auth.bindings,
      ),
    );
    if (hasLineCostAllocTbl && line.productId) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_purchase_line_cost_allocations(
            purchase_sequence, line_number, product_id, qty_micro,
            base_subtotal_paisa, bill_discount_paisa, allocated_extra_cost_paisa,
            landed_total_paisa, net_invoice_unit_paisa, effective_unit_cost_paisa
          )
          SELECT p.sequence, ?, ?, ?, ?, ?, ?, ?, ?, ?
          FROM owner_v2_purchases p
          WHERE p.purchase_id = ? AND ${auth.sql}
        `).bind(
          line.lineNumber, line.productId, line.qtyMicro,
          alloc.baseSubtotalPaisa, alloc.billDiscountPaisa, alloc.allocatedExtraCostPaisa,
          alloc.landedLineTotalPaisa, alloc.netInvoiceUnitPaisa, alloc.effectiveUnitCostPaisa,
          purchaseId, ...auth.bindings,
        ),
      );
    }
    if (hasStock && validProductIds.has(line.productId)) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
          SELECT ?, ? WHERE ${auth.sql} AND ${purExistsGuard}
          ON CONFLICT(product_id) DO UPDATE SET
            quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
        `).bind(line.productId, line.qtyMicro, ...auth.bindings, purchaseId),
      );
      if (hasV2Lots) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_v2_stock_lots(
              purchase_sequence, purchase_id, line_number, product_id,
              received_micro, qty_micro, unit_cost_paisa, purchased_on, status, created_at_ms
            )
            SELECT p.sequence, p.purchase_id, ?, ?, ?, ?, ?, ?, 'Active', ?
            FROM owner_v2_purchases p
            WHERE p.purchase_id = ? AND ${auth.sql}
          `).bind(
            line.lineNumber, line.productId, line.qtyMicro, line.qtyMicro,
            effectiveUnitCostPaisa, purchaseDate, nowMs, purchaseId, ...auth.bindings,
          ),
        );
      }
      // Rule P11: 3-Mode Lot Selling Price & Product Master Sync
      // Persist explicit lot selling price when provided (supports later mode switches & M05-LOT-04 parity),
      // while strictly gating master `products.selling_price_text` via resolveLotSellingPriceAction.
      const sellAction = resolveLotSellingPriceAction({
        mode: lotPricingMode,
        enteredSellPaisa: line.unitSellPaisa,
        updateMasterSellingPrice: updateMasterSellingPriceFlag,
      });
      if (hasV2Lots && hasLotPricing && line.unitSellPaisa > 0) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_v2_stock_lot_pricing(
              lot_origin, lot_sequence, product_id, unit_sell_paisa, reason_text, actor_id, updated_at_ms
            )
            SELECT 'v2', l.sequence, l.product_id, ?, '', ?, ?
            FROM owner_v2_stock_lots l
            WHERE l.purchase_id = ? AND l.line_number = ? AND l.status = 'Active' AND ${auth.sql}
            ON CONFLICT(lot_origin, lot_sequence) DO UPDATE SET
              unit_sell_paisa = excluded.unit_sell_paisa,
              actor_id = excluded.actor_id,
              updated_at_ms = excluded.updated_at_ms
            WHERE ${auth.sql}
          `).bind(
            line.unitSellPaisa, actorId, nowMs,
            purchaseId, line.lineNumber, ...auth.bindings, ...auth.bindings,
          ),
        );
      }
      if (sellAction.updateMasterSellingPrice && line.unitSellPaisa > 0) {
        stmts.push(
          auth.db.prepare(`
            UPDATE products
            SET purchase_price_text = ?, selling_price_text = ?
            WHERE product_id = ? AND ${auth.sql} AND ${purExistsGuard}
          `).bind(
            formatPaisaText(effectiveUnitCostPaisa),
            formatPaisaText(line.unitSellPaisa),
            line.productId,
            ...auth.bindings,
            purchaseId,
          ),
        );
      } else {
        stmts.push(
          auth.db.prepare(`
            UPDATE products
            SET purchase_price_text = ?
            WHERE product_id = ? AND ${auth.sql} AND ${purExistsGuard}
          `).bind(formatPaisaText(effectiveUnitCostPaisa), line.productId, ...auth.bindings, purchaseId),
        );
      }
    }
  }

  const supplierDueDeltaPaisa = duePaisa + supplierAdvanceUsedPaisa;
  if (resolvedSupplierId && supplierDueDeltaPaisa > 0) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa + ?
        WHERE supplier_id = ? AND ${auth.sql} AND ${purExistsGuard}
      `).bind(supplierDueDeltaPaisa, resolvedSupplierId, ...auth.bindings, purchaseId),
    );
  }

  if (cashPaidPaisa > 0 && openCashSeq !== null && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-P-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${purExistsGuard}
      `).bind(
        cashEntryId, `pur:${operationId}`, openCashSeq, purchaseDate, purchaseId,
        cashPaidPaisa, `Purchase V2 ${purchaseId} (${supplierName})`, notes, actorId, nowMs,
        ...auth.bindings, purchaseId,
      ),
    );
  }

  if (hasBankBook) {
    for (let idx = 0; idx < bankLegs.length; idx += 1) {
      const leg = bankLegs[idx];
      if (!leg.bankAccountId || leg.amountPaisa <= 0) continue;
      const bankEntryId = nextOwnerRecordId('BKE-P-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Payment', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${purExistsGuard}
        `).bind(
          bankEntryId, leg.bankAccountId, purchaseDate, leg.amountPaisa, purchaseId,
          `Purchase V2 ${purchaseId} (${leg.method})`, notes, actorId, nowMs, ...auth.bindings, purchaseId,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings, bankEntryId),
      );
    }
  }

  // Rule P03/P13: Supplier Cheque legs create linked PENDING ('Issued') cheques with 0 immediate Bank impact
  const createdChequeIds: string[] = [];
  if (chequeLegs.length > 0 && (await hasTable(auth.db, 'owner_cheques'))) {
    for (let idx = 0; idx < chequeLegs.length; idx += 1) {
      const cLeg = chequeLegs[idx];
      if (cLeg.amountPaisa <= 0) continue;
      const chqId = nextOwnerRecordId('CHQ-P-', nowMs + idx);
      createdChequeIds.push(chqId);
      const chqOpId = `pur-chq:${operationId}:${idx}`.slice(0, 64);
      const chqNum = cLeg.chequeNumber || `CHQ-${purchaseId}`;
      const chqBank = cLeg.bankName || cLeg.accountLabel || 'Shop Bank';
      const chqDate = cLeg.chequeDate || purchaseDate;
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cheques(
            cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
            account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
            deposit_account_id, deposit_account_name, reference_text, notes_text,
            status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, 'Issued', ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Issued', '', '', ?, ?, ?
          WHERE ${auth.sql} AND ${purExistsGuard}
        `).bind(
          chqId, chqOpId, chqNum, chqBank, cLeg.amountPaisa,
          resolvedSupplierId || '', supplierName,
          purchaseDate, chqDate, cLeg.resolvedDepositId, cLeg.accountLabel || '',
          purchaseId, notes || `Purchase V2 ${purchaseId} supplier cheque`,
          actorId, nowMs, nowMs, ...auth.bindings, purchaseId,
        ),
      );
    }
  }

  // Rule P01/P04: Persist Purchase Extra Costs & post linked Cash/Bank ledger entries (0 Supplier Due impact)
  for (let idx = 0; idx < resolvedExtraCosts.length; idx += 1) {
    const ec = resolvedExtraCosts[idx];
    const costId = nextOwnerRecordId('PEC-', nowMs + idx);
    let ecCashId = '';
    let ecBankId = '';
    if (isCashMethod(ec.method)) {
      if (openCashSeq !== null && hasCashBook) {
        ecCashId = nextOwnerRecordId('CSH-EC-', nowMs + idx);
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_cash_book(
              entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
              debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
            )
            SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${purExistsGuard}
          `).bind(
            ecCashId, `pur-ec:${operationId}:${idx}`.slice(0, 64), openCashSeq, purchaseDate, purchaseId,
            ec.amountPaisa, `Purchase Extra Cost (${ec.category}) ${purchaseId}${ec.payeeName ? ` — ${ec.payeeName}` : ''}`,
            ec.notes, actorId, nowMs, ...auth.bindings, purchaseId,
          ),
        );
      }
    } else if (ec.resolvedBankId && hasBankBook) {
      ecBankId = nextOwnerRecordId('BKE-EC-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Extra Cost', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${purExistsGuard}
        `).bind(
          ecBankId, ec.resolvedBankId, purchaseDate, ec.amountPaisa, purchaseId,
          `Purchase Extra Cost (${ec.category}) ${purchaseId}${ec.payeeName ? ` — ${ec.payeeName}` : ''}`,
          ec.notes, actorId, nowMs, ...auth.bindings, purchaseId,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(ec.amountPaisa, ec.resolvedBankId, ...auth.bindings, ecBankId),
      );
    }
    if (hasExtraCostsTbl) {
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_purchase_extra_costs(
            cost_id, purchase_sequence, purchase_id, category, amount_paisa, method,
            bank_account_id, payee_name, notes_text, cash_entry_id, bank_entry_id,
            status, created_at_ms, updated_at_ms
          )
          SELECT ?, p.sequence, p.purchase_id, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?
          FROM owner_v2_purchases p
          WHERE p.purchase_id = ? AND ${auth.sql}
        `).bind(
          costId, ec.category, ec.amountPaisa, ec.method,
          ec.resolvedBankId, ec.payeeName, ec.notes, ecCashId, ecBankId,
          nowMs, nowMs, purchaseId, ...auth.bindings,
        ),
      );
    }
  }

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-P-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'purchases_v2', 'CREATE_PURCHASE', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${purExistsGuard}
      `).bind(
        audId, purchaseId, actorId,
        `Purchase V2 ${purchaseId}: ${supplierName} · ৳${formatPaisaText(totalPaisa)} (Paid ৳${formatPaisaText(paidPaisa)}, Due ৳${formatPaisaText(duePaisa)}${totalExtraCostPaisa > 0 ? `, Extra ৳${formatPaisaText(totalExtraCostPaisa)}` : ''})`,
        JSON.stringify({ purchaseId, lineCount: parsedLines.length, totalPaisa, paidPaisa, duePaisa, totalExtraCostPaisa }),
        nowMs, ...auth.bindings, purchaseId,
      ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) {
      if (supplierAdvanceUsedPaisa > 0) {
        return { status: 'conflict', code: 'INSUFFICIENT_SUPPLIER_ADVANCE', message: 'Supplier Advance balance changed concurrently.' };
      }
      return { status: 'unavailable' };
    }
    return {
      status: 'created',
      purchaseId,
      purchaseDate,
      version: 1,
      subtotal: paisaToTk(subtotalPaisa),
      discount: paisaToTk(discountPaisa),
      total: paisaToTk(totalPaisa),
      paid: paisaToTk(paidPaisa),
      due: paisaToTk(duePaisa),
      extraCostTotal: paisaToTk(totalExtraCostPaisa),
      supplierAdvanceUsed: paisaToTk(supplierAdvanceUsedPaisa),
      ...(createdChequeIds.length > 0 ? { chequeIds: createdChequeIds } : {}),
      paymentMethod,
      lineCount: parsedLines.length,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/i.test(errMsg)) {
      return { status: 'insufficient-cash', message: 'Insufficient cash in open drawer for this purchase payment.' };
    }
    if (/UNIQUE constraint failed.*operation_id/i.test(errMsg)) {
      const winner = await auth.db.prepare(
        'SELECT purchase_id, total_paisa, paid_paisa, due_paisa FROM owner_v2_purchases WHERE operation_id = ? LIMIT 1',
      ).bind(operationId).first();
      if (winner) {
        return {
          status: 'replayed',
          purchaseId: winner.purchase_id,
          total: paisaToTk(winner.total_paisa),
          paid: paisaToTk(winner.paid_paisa),
          due: paisaToTk(winner.due_paisa),
        };
      }
    }
    throw err;
  }
}

/**
 * Updates a posted V2 Purchase atomically, reconciling stock deltas, preserved FIFO stock
 * lot consumption, supplier due, Cash/Bank channel switches & deltas, and audit log.
 */
export async function updateOwnerPurchaseV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, purchaseId, expectedVersion: optExpectedVersion, payload: rawPayload, nowMs = Date.now() }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly purchaseId?: unknown; readonly expectedVersion?: unknown; readonly payload?: unknown; readonly nowMs?: number } = {},
) {
  const cleanId = clean(purchaseId, 48);
  if (!cleanId || !/^PUR-V2-[A-Za-z0-9_-]{3,40}$/.test(cleanId) || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid V2 purchaseId and update payload are required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const [preAuthUpd] = await auth.db.batch<D1QueryResultLike<FullTxRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthUpd?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_v2_purchases'))) {
    return { status: 'not-found', message: 'V2 purchase table not installed.' };
  }

  const existing = await auth.db.prepare(`
    SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name, supplier_bill_ref,
           subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
           payment_method, payments_json, notes_text, status, updated_at_ms
    FROM owner_v2_purchases WHERE purchase_id = ? LIMIT 1
  `).bind(cleanId).first();
  if (!existing) {
    return { status: 'not-found', message: 'Purchase not found.' };
  }
  if (existing.status !== 'Posted') {
    return { status: 'conflict', message: 'Only active posted purchases can be edited.' };
  }

  const hasEditLog = await hasTable(auth.db, 'owner_transaction_edit_log');
  const currentVersion = await readPurchaseEditVersion(auth.db, cleanId, hasEditLog);
  const rawExpectedVersion = optExpectedVersion !== undefined ? optExpectedVersion : payload.expectedVersion;
  if (rawExpectedVersion !== undefined && rawExpectedVersion !== null && rawExpectedVersion !== '') {
    const expVer = Number(rawExpectedVersion);
    if (!Number.isSafeInteger(expVer) || expVer < 1) {
      return { status: 'invalid', message: 'expectedVersion must be a positive integer.' };
    }
    if (expVer !== currentVersion) {
      return {
        status: 'conflict',
        code: 'VERSION_CONFLICT',
        currentVersion,
        message: `Purchase version conflict (expected ${expVer}, current ${currentVersion}). Reload and retry.`,
      };
    }
  }

  const oldLinesRes = await auth.db.prepare(`
    SELECT line_number, product_id, product_name, unit_name, quantity_micro, unit_cost_paisa, unit_sell_paisa, line_total_paisa
    FROM owner_v2_purchase_lines WHERE purchase_sequence = ? ORDER BY line_number ASC
  `).bind(existing.sequence).all();
  const oldLines = oldLinesRes?.results || [];

  const purchaseDate = clean(payload.date ?? payload.purchaseDate ?? existing.purchase_date, 10) || String(existing.purchase_date || '');
  if (!DATE_RE.test(purchaseDate)) return { status: 'invalid', message: 'Valid YYYY-MM-DD purchase date is required.' };
  const supplierName = clean(payload.supplierName ?? payload.supplier ?? existing.supplier_name, 180) || existing.supplier_name;
  const rawSupplierId = clean(payload.supplierId ?? existing.supplier_id ?? '', 64);
  const supplierBillRef = clean(payload.supplierBillRef ?? payload.memoNo ?? existing.supplier_bill_ref ?? '', 80);
  const notes = clean(payload.notes ?? existing.notes_text ?? '', 500);
  const reason = clean(payload.reason ?? payload.editReason ?? 'Owner edit', 250);
  if (rawSupplierId === null || supplierBillRef === null || notes === null || reason === null) {
    return { status: 'invalid', message: 'Invalid text field in purchase update.' };
  }

  const updateMasterSellingPriceFlag = payload.updateMasterSellingPrice === true;
  const extraCostsSpecified = payload.extraCosts !== undefined;
  const parsedNewExtraCosts = extraCostsSpecified ? parsePurchaseExtraCosts(payload.extraCosts) : null;
  if (extraCostsSpecified && parsedNewExtraCosts === null) {
    return { status: 'invalid', message: 'Invalid extraCosts array.' };
  }
  if (
    extraCostsSpecified &&
    parsedNewExtraCosts &&
    parsedNewExtraCosts.length > 0 &&
    !(await isPurchaseToggleEnabled(auth.db, PURCHASE_EXTRA_COSTS_TOGGLE_KEY))
  ) {
    return {
      status: 'disabled',
      code: 'PURCHASE_EXTRA_COSTS_DISABLED',
      message: 'Enable "Enable Purchase Extra Costs" in Settings -> Purchases before adding purchase extra costs.',
    };
  }

  const rawItems = Array.isArray(payload.items) && payload.items.length > 0 ? payload.items : null;
  let parsedLines: Array<{
    readonly lineNumber: number;
    readonly productId: string;
    readonly productName: string;
    readonly unitName: string;
    readonly qtyMicro: number;
    readonly unitCostPaisa: number;
    readonly unitSellPaisa: number;
    readonly lineTotalPaisa: number;
  }> = [];
  let subtotalPaisa = Number(existing.subtotal_paisa) || 0;
  if (rawItems) {
    if (rawItems.length > 100) return { status: 'invalid', message: 'Purchase supports up to 100 line items.' };
    subtotalPaisa = 0;
    for (let i = 0; i < rawItems.length; i += 1) {
      const it = rawItems[i];
      if (!it || typeof it !== 'object') return { status: 'invalid', message: `Invalid purchase line ${i + 1}.` };
      const productId = clean(String(it.productId ?? it.product_id ?? ''), 48);
      const productName = clean(String(it.name ?? it.productName ?? ''), 180) || productId;
      const unitName = clean(String(it.unit ?? it.unitName ?? 'pcs'), 32) || 'pcs';
      const qtyMicro = toMicro(it.qty ?? it.quantity);
      const unitCostPaisa = toPaisa(it.unitCost ?? it.unitPrice ?? it.cost ?? it.rate, { allowZero: true });
      const unitSellPaisa = toPaisa(it.sellingPrice ?? it.sellPrice ?? 0, { allowZero: true });
      if (productId === null || !productName || qtyMicro === null || unitCostPaisa === null || unitSellPaisa === null) {
        return { status: 'invalid', message: `Invalid product, quantity, or cost at line ${i + 1}.` };
      }
      const computedLine = Math.round((qtyMicro / 1_000_000) * unitCostPaisa);
      const lineTotalPaisa = it.lineTotal !== undefined ? toPaisa(it.lineTotal, { allowZero: true }) : computedLine;
      if (lineTotalPaisa === null) return { status: 'invalid', message: `Invalid lineTotal at line ${i + 1}.` };
      subtotalPaisa += lineTotalPaisa;
      parsedLines.push({
        lineNumber: i + 1,
        productId,
        productName,
        unitName,
        qtyMicro,
        unitCostPaisa,
        unitSellPaisa,
        lineTotalPaisa,
      });
    }
  } else if (payload.total !== undefined) {
    const newTotal = toPaisa(payload.total, { allowZero: true });
    if (newTotal === null) return { status: 'invalid', message: 'Invalid purchase total.' };
    subtotalPaisa = newTotal + (toPaisa(payload.discount ?? (Number(existing.discount_paisa || 0) / 100), { allowZero: true }) ?? 0);
  }

  const discountPaisa = payload.discount !== undefined
    ? toPaisa(payload.discount, { allowZero: true })
    : (Number(existing.discount_paisa) || 0);
  if (discountPaisa === null || discountPaisa > subtotalPaisa) {
    return { status: 'invalid', message: 'Discount cannot exceed subtotal.' };
  }
  const totalPaisa = subtotalPaisa - discountPaisa;

  const oldPaidPaisa = Number(existing.paid_paisa) || 0;
  const paidPaisa = payload.paid !== undefined
    ? toPaisa(payload.paid, { allowZero: true })
    : (payload.paidAmount !== undefined ? toPaisa(payload.paidAmount, { allowZero: true }) : oldPaidPaisa);
  if (paidPaisa === null || paidPaisa > totalPaisa) {
    return { status: 'invalid', message: 'Paid amount must be between 0 and purchase total.' };
  }
  const duePaisa = totalPaisa - paidPaisa;

  let existingLegs: ParsedPaymentLeg[] = [];
  try { existingLegs = JSON.parse(String(existing.payments_json || '[]')); } catch { existingLegs = []; }
  const paymentMethodChanged = payload.paymentMethod !== undefined || payload.bankAccountId !== undefined;
  let rawLegs: ParsedPaymentLeg[] | null;
  if (payload.payments !== undefined) {
    rawLegs = parsePaymentLegs(
      payload.payments,
      payload.paymentMethod ?? (paidPaisa > 0 ? 'Cash' : 'Credit'),
      payload.bankAccountId ?? '',
      paidPaisa,
    );
  } else if (paidPaisa === 0) {
    rawLegs = [];
  } else if (paymentMethodChanged || paidPaisa !== oldPaidPaisa) {
    rawLegs = parsePaymentLegs(
      [],
      payload.paymentMethod ?? existingLegs[0]?.method ?? existing.payment_method ?? 'Cash',
      payload.bankAccountId ?? existingLegs[0]?.bankAccountId ?? '',
      paidPaisa,
    );
  } else {
    rawLegs = existingLegs;
  }
  if (rawLegs === null) return { status: 'invalid', message: 'Invalid payment breakdown.' };
  const paymentMethod = rawLegs.length > 1
    ? 'Multiple'
    : (rawLegs[0]?.method || (duePaisa > 0 ? 'Credit' : 'Cash'));

  // Resolve exact old vs new Cash, Bank, Cheque & Supplier Advance channels before mutating (F-01)
  const oldChannels = await resolvePaymentChannels(auth.db, existingLegs, oldPaidPaisa, {
    fallbackMethod: String(existing.payment_method || 'Cash'),
    strictBank: false,
    allowInactive: true,
  });
  const newChannels = await resolvePaymentChannels(auth.db, rawLegs, paidPaisa, {
    fallbackMethod: paymentMethod || 'Cash',
    strictBank: true,
    allowInactive: false,
  });
  if (!newChannels.ok) {
    return { status: 'conflict', code: newChannels.code || 'ACTIVE_BANK_ACCOUNT_REQUIRED', message: newChannels.message };
  }
  if (!oldChannels.ok) return { status: 'conflict', message: oldChannels.message };

  let oldAdvanceUsedPaisa = 0;
  let oldChequeTotalPaisa = 0;
  let oldRemCap = oldPaidPaisa;
  for (const leg of existingLegs) {
    if (oldRemCap <= 0) break;
    const applied = Math.min(oldRemCap, Number(leg?.amountPaisa) || 0);
    oldRemCap -= applied;
    if (isSupplierAdvanceMethod(leg?.method)) oldAdvanceUsedPaisa += applied;
    else if (isChequeMethod(leg?.method)) oldChequeTotalPaisa += applied;
  }

  let newAdvanceUsedPaisa = 0;
  const newChequeLegs: Array<ParsedPaymentLeg & { readonly resolvedDepositId: string; readonly amountPaisa: number }> = [];
  let newRemCap = paidPaisa;
  for (const leg of rawLegs) {
    if (newRemCap <= 0) break;
    const applied = Math.min(newRemCap, leg.amountPaisa);
    newRemCap -= applied;
    if (isSupplierAdvanceMethod(leg.method)) {
      newAdvanceUsedPaisa += applied;
    } else if (isChequeMethod(leg.method)) {
      const depInfo = await resolveBankAccountInfo(auth.db, leg.depositAccountId || leg.bankAccountId || '', leg.accountLabel || '', { allowInactive: false });
      if ((leg.depositAccountId || leg.bankAccountId) && !depInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Selected bank account for supplier cheque is inactive or missing.',
        };
      }
      newChequeLegs.push({ ...leg, resolvedDepositId: depInfo.id, amountPaisa: applied });
    }
  }
  const newChequeTotalPaisa = newChequeLegs.reduce((s, l) => s + l.amountPaisa, 0);
  const paymentInputChanged =
    payload.payments !== undefined ||
    paymentMethodChanged ||
    paidPaisa !== oldPaidPaisa;

  const hasChequesTbl = await hasTable(auth.db, 'owner_cheques');
  if (hasChequesTbl) {
    const clearedChq = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_cheques
      WHERE direction = 'Issued' AND reference_text = ? AND status = 'Cleared'
      LIMIT 1
    `).bind(cleanId).first();
    if (clearedChq?.ok === 1) {
      return {
        status: 'conflict',
        code: 'CLEARED_CHEQUE_EXISTS',
        message: 'Cannot edit purchase while a linked supplier cheque is Cleared. Reverse the cheque first.',
      };
    }
  }

  if (
    (newChequeLegs.length > 0 || newAdvanceUsedPaisa > 0) &&
    (paymentInputChanged || newAdvanceUsedPaisa > oldAdvanceUsedPaisa || newChequeTotalPaisa !== oldChequeTotalPaisa) &&
    !(await isPurchaseToggleEnabled(auth.db, PURCHASE_CHEQUE_ADVANCE_TOGGLE_KEY))
  ) {
    return {
      status: 'disabled',
      code: 'PURCHASE_CHEQUE_ADVANCE_DISABLED',
      message: 'Enable "Enable Purchase Cheque Advance" in Settings -> Purchases before using Supplier Cheque or Supplier Advance payments.',
    };
  }

  const hasExtraCostsTbl = await hasTable(auth.db, 'owner_v2_purchase_extra_costs');
  const hasLineCostAllocTbl = await hasTable(auth.db, 'owner_v2_purchase_line_cost_allocations');
  const hasLotCostAuditTbl = await hasTable(auth.db, 'owner_lot_cost_audit_events');
  const hasPurchaseReturnsTbl = await hasTable(auth.db, 'owner_purchase_returns');

  // Load existing active extra costs to preserve or compute Cash/Bank deltas
  const oldExtraCostRows = hasExtraCostsTbl
    ? (
        (await auth.db.prepare(`
          SELECT cost_id, category, amount_paisa, method, bank_account_id, payee_name, notes_text
          FROM owner_v2_purchase_extra_costs
          WHERE purchase_sequence = ? AND status = 'Active'
        `).bind(existing.sequence).all())?.results || []
      )
    : [];

  let oldExtraCashPaisa = 0;
  let oldExtraTotalPaisa = 0;
  const oldExtraBankByAccount = new Map<string, number>();
  for (const r of oldExtraCostRows) {
    const amt = Number(r.amount_paisa || 0);
    if (amt <= 0) continue;
    oldExtraTotalPaisa += amt;
    if (isCashMethod(r.method)) {
      oldExtraCashPaisa += amt;
    } else if (typeof r.bank_account_id === 'string' && r.bank_account_id) {
      oldExtraBankByAccount.set(r.bank_account_id, (oldExtraBankByAccount.get(r.bank_account_id) || 0) + amt);
    }
  }

  let newExtraCashPaisa = oldExtraCashPaisa;
  let newExtraTotalPaisa = oldExtraTotalPaisa;
  const newExtraBankByAccount = new Map<string, { amountPaisa: number; method: string }>();
  const resolvedNewExtraCosts: Array<ParsedPurchaseExtraCost & { readonly resolvedBankId: string }> = [];
  if (extraCostsSpecified && parsedNewExtraCosts) {
    newExtraCashPaisa = 0;
    newExtraTotalPaisa = 0;
    for (const ec of parsedNewExtraCosts) {
      newExtraTotalPaisa += ec.amountPaisa;
      if (isCashMethod(ec.method)) {
        newExtraCashPaisa += ec.amountPaisa;
        resolvedNewExtraCosts.push({ ...ec, resolvedBankId: '' });
      } else {
        const bankInfo = await resolveBankAccountInfo(auth.db, ec.bankAccountId, ec.accountLabel || ec.method, { allowInactive: false });
        if (!bankInfo.id) {
          return {
            status: 'conflict',
            code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
            message: `Active bank/MFS account is required for ${ec.category} extra cost (${ec.method}).`,
          };
        }
        resolvedNewExtraCosts.push({ ...ec, resolvedBankId: bankInfo.id });
        const prev = newExtraBankByAccount.get(bankInfo.id);
        newExtraBankByAccount.set(bankInfo.id, { amountPaisa: (prev?.amountPaisa || 0) + ec.amountPaisa, method: ec.method });
      }
    }
  } else {
    for (const [bId, amt] of oldExtraBankByAccount.entries()) {
      newExtraBankByAccount.set(bId, { amountPaisa: amt, method: 'Bank' });
    }
  }

  const cashDeltaPaisa = (newChannels.cashPaisa - oldChannels.cashPaisa) + (newExtraCashPaisa - oldExtraCashPaisa);
  const openCashSeq = cashDeltaPaisa !== 0 ? await getOpenCashSessionSeq(auth.db) : null;
  if (cashDeltaPaisa !== 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before posting cash purchase edit deltas.' };
  }

  const resolvedSupplierId = await resolveSupplierId(auth.db, rawSupplierId);
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasLotPricing = await hasTable(auth.db, 'owner_v2_stock_lot_pricing');
  const shouldRecalcCosts = Boolean(rawItems) || payload.discount !== undefined || extraCostsSpecified;
  const lotPricingMode = shouldRecalcCosts ? await readLotSellingPriceMode(auth.db) : 'latest_lot_price';
  const hasProducts = await hasTable(auth.db, 'products');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const actorId = formatActorId(ownerSubject, isStaff);
  const prevUpdatedAtMs = Number(existing.updated_at_ms || 0);
  const effectiveNowMs = Math.max(nowMs, prevUpdatedAtMs + 1);
  const casToken = Math.max(4_000_000_000_000_000, effectiveNowMs + 1_000_000_000) + (crypto.getRandomValues(new Uint32Array(1))[0] || 1);

  // Read old active lots & active purchase returns to enforce P07 qty floor (sold + returned) & COGS variance audit
  const oldLotsRes = hasV2Lots
    ? await auth.db.prepare(`
        SELECT sequence, line_number, product_id, received_micro, qty_micro, unit_cost_paisa
        FROM owner_v2_stock_lots
        WHERE purchase_sequence = ? AND status = 'Active'
        ORDER BY line_number ASC, sequence ASC
      `).bind(existing.sequence).all()
    : null;
  const oldLots = oldLotsRes?.results || [];

  const returnedMicroByProd = new Map<string, number>();
  if (hasPurchaseReturnsTbl) {
    const prRows = (
      await auth.db.prepare(`
        SELECT items_json FROM owner_purchase_returns
        WHERE purchase_sequence = ? AND status = 'Active'
      `).bind(existing.sequence).all()
    )?.results || [];
    for (const pr of prRows) {
      let pItems: Record<string, unknown>[] = [];
      try { pItems = JSON.parse(String(pr.items_json || '[]')); } catch { pItems = []; }
      for (const it of pItems) {
        if (typeof it?.purchaseId === 'string' && it.purchaseId !== cleanId) continue;
        const pid = String(it?.productId || '');
        const qm = Math.round(Number(it?.quantity ?? it?.qty ?? 0) * 1_000_000);
        if (pid && qm > 0) returnedMicroByProd.set(pid, (returnedMicroByProd.get(pid) || 0) + qm);
      }
    }
  }

  const consumedByProd = new Map<string, number>();
  const oldLotByProdQueue = new Map<string, Array<{ sequence: number; lineNumber: number; receivedMicro: number; qtyMicro: number; consumedMicro: number; unitCostPaisa: number }>>();
  for (const lot of oldLots) {
    const pid = String(lot.product_id || '');
    if (!pid) continue;
    const recM = Number(lot.received_micro || 0);
    const qtyM = Number(lot.qty_micro || 0);
    const consM = Math.max(0, recM - qtyM);
    consumedByProd.set(pid, (consumedByProd.get(pid) || 0) + consM);
    const arr = oldLotByProdQueue.get(pid) || [];
    arr.push({
      sequence: Number(lot.sequence),
      lineNumber: Number(lot.line_number || 1),
      receivedMicro: recM,
      qtyMicro: qtyM,
      consumedMicro: consM,
      unitCostPaisa: Number(lot.unit_cost_paisa || 0),
    });
    oldLotByProdQueue.set(pid, arr);
  }
  for (const [pid, retM] of returnedMicroByProd.entries()) {
    if ((consumedByProd.get(pid) || 0) < retM) {
      consumedByProd.set(pid, retM);
    }
  }

  // F-01: Validate Supplier Advance availability (preflight + SQL CAS below)
  const oldSupId = String(existing.supplier_id || '');
  const oldDuePaisa = Number(existing.due_paisa) || 0;
  const oldSupImpactPaisa = oldDuePaisa + oldAdvanceUsedPaisa;
  const newSupImpactPaisa = duePaisa + newAdvanceUsedPaisa;
  if (newAdvanceUsedPaisa > 0) {
    if (!resolvedSupplierId) {
      return { status: 'invalid', message: 'A valid active supplier is required to spend Supplier Advance.' };
    }
    const supBalRow = await auth.db
      .prepare('SELECT current_due_paisa FROM owner_supplier_master WHERE supplier_id = ? LIMIT 1')
      .bind(resolvedSupplierId)
      .first<{ readonly current_due_paisa?: number }>();
    const rawSupDuePaisa = Number(supBalRow?.current_due_paisa || 0);
    const effectiveBalanceBeforePur =
      oldSupId === resolvedSupplierId ? rawSupDuePaisa - oldSupImpactPaisa : rawSupDuePaisa;
    const availAdvancePaisa = Math.max(0, -effectiveBalanceBeforePur);
    if (availAdvancePaisa < newAdvanceUsedPaisa) {
      return {
        status: 'conflict',
        code: 'INSUFFICIENT_SUPPLIER_ADVANCE',
        message: `Available Supplier Advance (৳${formatPaisaText(availAdvancePaisa)}) is less than requested ৳${formatPaisaText(newAdvanceUsedPaisa)}.`,
      };
    }
  }

  // Rule P07: Hard-block reducing any product qty below alreadySoldMicro + alreadyReturnedMicro (HTTP 409)
  if (rawItems) {
    const newQtyByProd = new Map<string, number>();
    for (const nl of parsedLines) {
      if (!nl.productId) continue;
      newQtyByProd.set(nl.productId, (newQtyByProd.get(nl.productId) || 0) + nl.qtyMicro);
    }
    for (const [pid, minRequiredMicro] of consumedByProd.entries()) {
      if (minRequiredMicro <= 0) continue;
      const proposed = newQtyByProd.get(pid) || 0;
      if (proposed < minRequiredMicro) {
        return {
          status: 'conflict',
          code: 'QTY_BELOW_CONSUMED',
          productId: pid,
          minRequiredQty: minRequiredMicro / 1_000_000,
          message: `Cannot reduce ${pid} quantity below already sold/returned quantity (${minRequiredMicro / 1_000_000}).`,
        };
      }
    }
  }

  const effectiveLinesForCost = rawItems
    ? parsedLines
    : oldLines.map((ol, idx) => ({
        lineNumber: Number(ol.line_number || idx + 1),
        productId: String(ol.product_id || ''),
        productName: String(ol.product_name || ''),
        unitName: String(ol.unit_name || 'pcs'),
        qtyMicro: Number(ol.quantity_micro || 0),
        unitCostPaisa: Number(ol.unit_cost_paisa || 0),
        unitSellPaisa: Number(ol.unit_sell_paisa || 0),
        lineTotalPaisa: Number(ol.line_total_paisa || 0),
      }));

  const effectiveBaseSum = effectiveLinesForCost.reduce((s, l) => s + l.lineTotalPaisa, 0);
  const effectiveAllocations =
    shouldRecalcCosts && effectiveLinesForCost.length > 0 && discountPaisa <= effectiveBaseSum
      ? computePurchaseLineLandedCosts(
          effectiveLinesForCost.map((l) => ({ qtyMicro: l.qtyMicro, baseSubtotalPaisa: l.lineTotalPaisa })),
          discountPaisa,
          newExtraTotalPaisa,
        )
      : null;

  const versionCasSql = hasEditLog
    ? " AND (SELECT COUNT(*) FROM owner_transaction_edit_log WHERE entity_type = 'Purchase' AND entity_id = ?) = ?"
    : '';
  const versionCasBinds = hasEditLog ? [cleanId, currentVersion - 1] : [];
  const noClearedChqUpdSql = hasChequesTbl
    ? " AND NOT EXISTS(SELECT 1 FROM owner_cheques c WHERE c.direction = 'Issued' AND c.reference_text = owner_v2_purchases.purchase_id AND c.status = 'Cleared')"
    : '';
  const advanceCasUpdSql =
    newAdvanceUsedPaisa > 0
      ? oldSupId === resolvedSupplierId
        ? ' AND EXISTS(SELECT 1 FROM owner_supplier_master sm WHERE sm.supplier_id = ? AND (sm.current_due_paisa - ?) <= ?)'
        : ' AND EXISTS(SELECT 1 FROM owner_supplier_master sm WHERE sm.supplier_id = ? AND sm.current_due_paisa <= ?)'
      : '';
  const advanceCasUpdBinds =
    newAdvanceUsedPaisa > 0
      ? oldSupId === resolvedSupplierId
        ? [resolvedSupplierId, oldSupImpactPaisa, -newAdvanceUsedPaisa]
        : [resolvedSupplierId, -newAdvanceUsedPaisa]
      : [];

  // F-02: SQL-time CAS guaranteeing no concurrent sale/return consumed additional units from any lot
  const lotConsumedCasClauses: string[] = [];
  const lotConsumedCasBinds: unknown[] = [];
  if (rawItems && hasV2Lots) {
    for (const lot of oldLots) {
      const consM = Math.max(0, Number(lot.received_micro || 0) - Number(lot.qty_micro || 0));
      lotConsumedCasClauses.push(
        "EXISTS(SELECT 1 FROM owner_v2_stock_lots l WHERE l.sequence = ? AND l.status = 'Active' AND (l.received_micro - l.qty_micro) = ?)",
      );
      lotConsumedCasBinds.push(Number(lot.sequence), consM);
    }
  }
  const lotConsumedCasSql = lotConsumedCasClauses.length > 0 ? ` AND ${lotConsumedCasClauses.join(' AND ')}` : '';

  const updGuard = "EXISTS(SELECT 1 FROM owner_v2_purchases WHERE sequence = ? AND status = 'Posted' AND updated_at_ms = ?)";
  const updGuardBinds = [existing.sequence, casToken];

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_v2_purchases
      SET purchase_date = ?, supplier_id = ?, supplier_name = ?, supplier_bill_ref = ?,
          subtotal_paisa = ?, discount_paisa = ?, total_paisa = ?, paid_paisa = ?, due_paisa = ?,
          payment_method = ?, payments_json = ?, notes_text = ?, updated_at_ms = ?
      WHERE sequence = ? AND status = 'Posted' AND updated_at_ms = ? AND ${auth.sql}${versionCasSql}${noClearedChqUpdSql}${advanceCasUpdSql}${lotConsumedCasSql}
      RETURNING purchase_id
    `).bind(
      purchaseDate, resolvedSupplierId, supplierName, supplierBillRef,
      subtotalPaisa, discountPaisa, totalPaisa, paidPaisa, duePaisa,
      paymentMethod, JSON.stringify(rawLegs), notes, casToken,
      existing.sequence, prevUpdatedAtMs, ...auth.bindings, ...versionCasBinds, ...advanceCasUpdBinds, ...lotConsumedCasBinds,
    ),
  ];

  // Helper to emit immutable COGS variance audit row when sold units had their lot cost edited (P07)
  const remainingReturnedByProdForAudit = new Map(returnedMicroByProd);
  const pushLotCostVarianceAudit = (
    lotSeq: number,
    productId: string,
    oldCostPaisa: number,
    newCostPaisa: number,
    remainingMicro: number,
    consumedMicro: number,
    idxSalt: number,
  ) => {
    if (!hasLotCostAuditTbl || oldCostPaisa === newCostPaisa) return;
    const retForProd = remainingReturnedByProdForAudit.get(productId) || 0;
    const retConsumedHere = Math.min(consumedMicro, retForProd);
    remainingReturnedByProdForAudit.set(productId, retForProd - retConsumedHere);
    const soldMicro = Math.max(0, consumedMicro - retConsumedHere);
    if (soldMicro <= 0) return;
    const cogsVariancePaisa = Math.round((soldMicro / 1_000_000) * (newCostPaisa - oldCostPaisa));
    const lcaId = nextOwnerRecordId('LCA-', effectiveNowMs + idxSalt);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_lot_cost_audit_events(
          audit_id, lot_origin, lot_sequence, product_id, purchase_id,
          old_unit_cost_paisa, new_unit_cost_paisa, remaining_micro, sold_micro,
          cogs_variance_paisa, reason_text, actor_id, created_at_ms
        )
        SELECT ?, 'v2', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${updGuard}
      `).bind(
        lcaId, lotSeq, productId, cleanId,
        oldCostPaisa, newCostPaisa, remainingMicro, soldMicro,
        cogsVariancePaisa, reason || 'Purchase edit landed cost update', actorId, effectiveNowMs,
        ...auth.bindings, ...updGuardBinds,
      ),
    );
  };

  // Reconcile stock deltas, in-place lot updates (preserving lot sequences & sold qty), landed cost allocations, and P11 pricing
  if (rawItems) {
    const remainingConsumedByProd = new Map(consumedByProd);
    const stockDeltaByProd = new Map<string, number>();
    for (const ol of oldLines) {
      if (!ol.product_id) continue;
      stockDeltaByProd.set(String(ol.product_id), (stockDeltaByProd.get(String(ol.product_id)) || 0) - Number(ol.quantity_micro || 0));
    }
    const validProductIds = new Set<string>();
    if (hasProducts) {
      for (const nl of parsedLines) {
        if (!nl.productId) continue;
        const found = await auth.db.prepare(
          'SELECT product_id FROM products WHERE product_id = ? AND is_deleted = 0 LIMIT 1',
        ).bind(nl.productId).first();
        if (found?.product_id) {
          validProductIds.add(String(found.product_id));
          stockDeltaByProd.set(nl.productId, (stockDeltaByProd.get(nl.productId) || 0) + nl.qtyMicro);
        }
      }
    }
    stmts.push(
      auth.db.prepare(`DELETE FROM owner_v2_purchase_lines WHERE purchase_sequence = ? AND ${auth.sql} AND ${updGuard}`)
        .bind(existing.sequence, ...auth.bindings, ...updGuardBinds),
    );
    if (hasLineCostAllocTbl) {
      stmts.push(
        auth.db.prepare(`DELETE FROM owner_v2_purchase_line_cost_allocations WHERE purchase_sequence = ? AND ${auth.sql} AND ${updGuard}`)
          .bind(existing.sequence, ...auth.bindings, ...updGuardBinds),
      );
    }

    // F-02: Pre-assign reused lots (preserving their sequence & line_number) and delete stale/un-reused
    // unsold lots BEFORE inserting new lots to eliminate UNIQUE(purchase_sequence, line_number) collisions.
    const lotPoolByProd = new Map(
      Array.from(oldLotByProdQueue.entries()).map(([k, arr]) => [k, [...arr]]),
    );
    const assignedExistingLotByIdx = new Map<
      number,
      { sequence: number; lineNumber: number; receivedMicro: number; qtyMicro: number; consumedMicro: number; unitCostPaisa: number }
    >();
    const reusedLotSeqs = new Set<number>();
    const usedLotLineNumbers = new Set<number>();
    if (hasV2Lots) {
      for (let i = 0; i < parsedLines.length; i += 1) {
        const nl = parsedLines[i];
        if (!validProductIds.has(nl.productId)) continue;
        const pool = lotPoolByProd.get(nl.productId);
        const existingLot = pool && pool.length > 0 ? pool.shift() : null;
        if (existingLot) {
          assignedExistingLotByIdx.set(i, existingLot);
          reusedLotSeqs.add(existingLot.sequence);
          usedLotLineNumbers.add(existingLot.lineNumber);
        }
      }
      stmts.push(
        auth.db.prepare(`
          DELETE FROM owner_v2_stock_lots
          WHERE purchase_sequence = ? AND status = 'Voided' AND qty_micro = 0 AND ${auth.sql} AND ${updGuard}
        `).bind(existing.sequence, ...auth.bindings, ...updGuardBinds),
      );
      for (const lot of oldLots) {
        const seqNum = Number(lot.sequence);
        if (reusedLotSeqs.has(seqNum)) continue;
        stmts.push(
          auth.db.prepare(`
            DELETE FROM owner_v2_stock_lots
            WHERE sequence = ? AND status = 'Active' AND qty_micro = received_micro AND ${auth.sql} AND ${updGuard}
          `).bind(seqNum, ...auth.bindings, ...updGuardBinds),
        );
      }
    }

    const allocFreeLotLineNumber = (): number => {
      for (let ln = 1; ln <= 100; ln += 1) {
        if (!usedLotLineNumbers.has(ln)) {
          usedLotLineNumbers.add(ln);
          return ln;
        }
      }
      return 100;
    };

    for (let i = 0; i < parsedLines.length; i += 1) {
      const nl = parsedLines[i];
      const alloc = effectiveAllocations?.[i];
      const effectiveUnitCostPaisa = alloc ? alloc.effectiveUnitCostPaisa : nl.unitCostPaisa;
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_purchase_lines(
            purchase_sequence, line_number, product_id, product_name, unit_name,
            quantity_micro, unit_cost_paisa, unit_sell_paisa, line_total_paisa
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${updGuard}
        `).bind(
          existing.sequence, nl.lineNumber, nl.productId, nl.productName, nl.unitName,
          nl.qtyMicro, nl.unitCostPaisa, nl.unitSellPaisa, nl.lineTotalPaisa,
          ...auth.bindings, ...updGuardBinds,
        ),
      );
      if (hasLineCostAllocTbl && alloc && nl.productId) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_v2_purchase_line_cost_allocations(
              purchase_sequence, line_number, product_id, qty_micro,
              base_subtotal_paisa, bill_discount_paisa, allocated_extra_cost_paisa,
              landed_total_paisa, net_invoice_unit_paisa, effective_unit_cost_paisa
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${updGuard}
          `).bind(
            existing.sequence, nl.lineNumber, nl.productId, nl.qtyMicro,
            alloc.baseSubtotalPaisa, alloc.billDiscountPaisa, alloc.allocatedExtraCostPaisa,
            alloc.landedLineTotalPaisa, alloc.netInvoiceUnitPaisa, alloc.effectiveUnitCostPaisa,
            ...auth.bindings, ...updGuardBinds,
          ),
        );
      }

      if (hasV2Lots && validProductIds.has(nl.productId)) {
        const prevConsumed = remainingConsumedByProd.get(nl.productId) || 0;
        const consumeHere = Math.min(nl.qtyMicro, prevConsumed);
        const preservedQtyMicro = nl.qtyMicro - consumeHere;
        remainingConsumedByProd.set(nl.productId, prevConsumed - consumeHere);

        const existingLot = assignedExistingLotByIdx.get(i) || null;
        let targetLotLineNumber = nl.lineNumber;
        if (existingLot) {
          targetLotLineNumber = existingLot.lineNumber;
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_v2_stock_lots
              SET received_micro = ?, qty_micro = ?, unit_cost_paisa = ?, purchased_on = ?
              WHERE sequence = ? AND status = 'Active' AND (received_micro - qty_micro) = ? AND ${auth.sql} AND ${updGuard}
            `).bind(
              nl.qtyMicro, preservedQtyMicro, effectiveUnitCostPaisa, purchaseDate,
              existingLot.sequence, existingLot.consumedMicro, ...auth.bindings, ...updGuardBinds,
            ),
          );
          pushLotCostVarianceAudit(
            existingLot.sequence,
            nl.productId,
            existingLot.unitCostPaisa,
            effectiveUnitCostPaisa,
            preservedQtyMicro,
            existingLot.consumedMicro,
            i,
          );
        } else {
          targetLotLineNumber = allocFreeLotLineNumber();
          stmts.push(
            auth.db.prepare(`
              INSERT INTO owner_v2_stock_lots(
                purchase_sequence, purchase_id, line_number, product_id,
                received_micro, qty_micro, unit_cost_paisa, purchased_on, status, created_at_ms
              )
              SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?
              WHERE ${auth.sql} AND ${updGuard}
            `).bind(
              existing.sequence, cleanId, targetLotLineNumber, nl.productId,
              nl.qtyMicro, preservedQtyMicro, effectiveUnitCostPaisa, purchaseDate, effectiveNowMs,
              ...auth.bindings, ...updGuardBinds,
            ),
          );
        }

        const sellAction = resolveLotSellingPriceAction({
          mode: lotPricingMode,
          enteredSellPaisa: nl.unitSellPaisa,
          updateMasterSellingPrice: updateMasterSellingPriceFlag,
        });
        if (hasLotPricing && nl.unitSellPaisa > 0) {
          stmts.push(
            auth.db.prepare(`
              INSERT INTO owner_v2_stock_lot_pricing(
                lot_origin, lot_sequence, product_id, unit_sell_paisa, reason_text, actor_id, updated_at_ms
              )
              SELECT 'v2', l.sequence, l.product_id, ?, ?, ?, ?
              FROM owner_v2_stock_lots l
              WHERE l.purchase_sequence = ? AND l.line_number = ? AND l.status = 'Active' AND ${auth.sql} AND ${updGuard}
              ON CONFLICT(lot_origin, lot_sequence) DO UPDATE SET
                unit_sell_paisa = excluded.unit_sell_paisa,
                reason_text = excluded.reason_text,
                actor_id = excluded.actor_id,
                updated_at_ms = excluded.updated_at_ms
              WHERE ${auth.sql} AND ${updGuard}
            `).bind(
              nl.unitSellPaisa, reason, actorId, effectiveNowMs,
              existing.sequence, targetLotLineNumber, ...auth.bindings, ...updGuardBinds,
              ...auth.bindings, ...updGuardBinds,
            ),
          );
        }
        if (hasProducts) {
          if (sellAction.updateMasterSellingPrice && nl.unitSellPaisa > 0) {
            stmts.push(
              auth.db.prepare(`
                UPDATE products
                SET purchase_price_text = ?, selling_price_text = ?
                WHERE product_id = ? AND ${auth.sql} AND ${updGuard}
              `).bind(formatPaisaText(effectiveUnitCostPaisa), formatPaisaText(nl.unitSellPaisa), nl.productId, ...auth.bindings, ...updGuardBinds),
            );
          } else {
            stmts.push(
              auth.db.prepare(`
                UPDATE products
                SET purchase_price_text = ?
                WHERE product_id = ? AND ${auth.sql} AND ${updGuard}
              `).bind(formatPaisaText(effectiveUnitCostPaisa), nl.productId, ...auth.bindings, ...updGuardBinds),
            );
          }
        }
      }
    }
    if (hasStock) {
      for (const [pid, deltaMicro] of stockDeltaByProd.entries()) {
        if (deltaMicro === 0) continue;
        if (deltaMicro > 0) {
          stmts.push(
            auth.db.prepare(`
              INSERT INTO owner_mvp_product_stock(product_id, quantity_micro)
              SELECT ?, ? WHERE ${auth.sql} AND ${updGuard}
              ON CONFLICT(product_id) DO UPDATE SET
                quantity_micro = owner_mvp_product_stock.quantity_micro + excluded.quantity_micro
            `).bind(pid, deltaMicro, ...auth.bindings, ...updGuardBinds),
          );
        } else {
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_mvp_product_stock
              SET quantity_micro = MAX(0, quantity_micro - ?)
              WHERE product_id = ? AND ${auth.sql} AND ${updGuard}
            `).bind(-deltaMicro, pid, ...auth.bindings, ...updGuardBinds),
          );
        }
      }
    }
  } else if (shouldRecalcCosts && effectiveAllocations) {
    // Discount or Extra Costs changed without changing line quantities: recompute lot unit costs & audit COGS variance
    if (hasLineCostAllocTbl) {
      stmts.push(
        auth.db.prepare(`DELETE FROM owner_v2_purchase_line_cost_allocations WHERE purchase_sequence = ? AND ${auth.sql} AND ${updGuard}`)
          .bind(existing.sequence, ...auth.bindings, ...updGuardBinds),
      );
    }
    for (let i = 0; i < effectiveLinesForCost.length; i += 1) {
      const l = effectiveLinesForCost[i];
      const alloc = effectiveAllocations[i];
      if (hasLineCostAllocTbl && l.productId) {
        stmts.push(
          auth.db.prepare(`
            INSERT INTO owner_v2_purchase_line_cost_allocations(
              purchase_sequence, line_number, product_id, qty_micro,
              base_subtotal_paisa, bill_discount_paisa, allocated_extra_cost_paisa,
              landed_total_paisa, net_invoice_unit_paisa, effective_unit_cost_paisa
            )
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${auth.sql} AND ${updGuard}
          `).bind(
            existing.sequence, l.lineNumber, l.productId, l.qtyMicro,
            alloc.baseSubtotalPaisa, alloc.billDiscountPaisa, alloc.allocatedExtraCostPaisa,
            alloc.landedLineTotalPaisa, alloc.netInvoiceUnitPaisa, alloc.effectiveUnitCostPaisa,
            ...auth.bindings, ...updGuardBinds,
          ),
        );
      }
      const matchLot = oldLots.find((ol) => Number(ol.line_number) === l.lineNumber && String(ol.product_id) === l.productId);
      if (hasV2Lots && matchLot) {
        const lotSeq = Number(matchLot.sequence);
        const oldCost = Number(matchLot.unit_cost_paisa || 0);
        const remM = Number(matchLot.qty_micro || 0);
        const consM = Math.max(0, Number(matchLot.received_micro || 0) - remM);
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_v2_stock_lots
            SET unit_cost_paisa = ?, purchased_on = ?
            WHERE sequence = ? AND status = 'Active' AND ${auth.sql} AND ${updGuard}
          `).bind(alloc.effectiveUnitCostPaisa, purchaseDate, lotSeq, ...auth.bindings, ...updGuardBinds),
        );
        pushLotCostVarianceAudit(lotSeq, l.productId, oldCost, alloc.effectiveUnitCostPaisa, remM, consM, i);
      }
      if (hasProducts && l.productId) {
        stmts.push(
          auth.db.prepare(`
            UPDATE products
            SET purchase_price_text = ?
            WHERE product_id = ? AND ${auth.sql} AND ${updGuard}
          `).bind(formatPaisaText(alloc.effectiveUnitCostPaisa), l.productId, ...auth.bindings, ...updGuardBinds),
        );
      }
    }
  } else if (hasV2Lots && purchaseDate !== existing.purchase_date) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_v2_stock_lots
        SET purchased_on = ?
        WHERE purchase_sequence = ? AND status = 'Active' AND ${auth.sql} AND ${updGuard}
      `).bind(purchaseDate, existing.sequence, ...auth.bindings, ...updGuardBinds),
    );
  }

  // Replace extra costs table rows when extraCosts was supplied
  if (extraCostsSpecified && hasExtraCostsTbl) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_v2_purchase_extra_costs
        SET status = 'Voided', updated_at_ms = ?
        WHERE purchase_sequence = ? AND status = 'Active' AND ${auth.sql} AND ${updGuard}
      `).bind(effectiveNowMs, existing.sequence, ...auth.bindings, ...updGuardBinds),
    );
    for (let idx = 0; idx < resolvedNewExtraCosts.length; idx += 1) {
      const ec = resolvedNewExtraCosts[idx];
      const costId = nextOwnerRecordId('PEC-', effectiveNowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_v2_purchase_extra_costs(
            cost_id, purchase_sequence, purchase_id, category, amount_paisa, method,
            bank_account_id, payee_name, notes_text, cash_entry_id, bank_entry_id,
            status, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', 'Active', ?, ?
          WHERE ${auth.sql} AND ${updGuard}
        `).bind(
          costId, existing.sequence, cleanId, ec.category, ec.amountPaisa, ec.method,
          ec.resolvedBankId, ec.payeeName, ec.notes, effectiveNowMs, effectiveNowMs,
          ...auth.bindings, ...updGuardBinds,
        ),
      );
    }
  }

  // Reconcile supplier due & Supplier Advance delta (F-01: oldSupImpactPaisa / newSupImpactPaisa)
  if (oldSupId === resolvedSupplierId) {
    const supDelta = newSupImpactPaisa - oldSupImpactPaisa;
    if (resolvedSupplierId && supDelta !== 0) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa + ?
          WHERE supplier_id = ? AND ${auth.sql} AND ${updGuard}
        `).bind(supDelta, resolvedSupplierId, ...auth.bindings, ...updGuardBinds),
      );
    }
  } else {
    if (oldSupId && oldSupImpactPaisa !== 0) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa - ?
          WHERE supplier_id = ? AND ${auth.sql} AND ${updGuard}
        `).bind(oldSupImpactPaisa, oldSupId, ...auth.bindings, ...updGuardBinds),
      );
    }
    if (resolvedSupplierId && newSupImpactPaisa !== 0) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_supplier_master
          SET current_due_paisa = current_due_paisa + ?
          WHERE supplier_id = ? AND ${auth.sql} AND ${updGuard}
        `).bind(newSupImpactPaisa, resolvedSupplierId, ...auth.bindings, ...updGuardBinds),
      );
    }
  }

  // F-01: Reconcile linked Issued Supplier Cheques whenever payments or supplier change
  if (hasChequesTbl && (paymentInputChanged || oldSupId !== resolvedSupplierId)) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_cheques
        SET status = 'Cancelled', status_reason = ?, updated_at_ms = ?
        WHERE direction = 'Issued' AND reference_text = ? AND status IN ('Issued', 'Presented', 'Bounced', 'Returned')
          AND ${auth.sql} AND ${updGuard}
      `).bind(
        reason || `Purchase ${cleanId} payment edited`,
        effectiveNowMs,
        cleanId,
        ...auth.bindings,
        ...updGuardBinds,
      ),
    );
    for (let idx = 0; idx < newChequeLegs.length; idx += 1) {
      const cLeg = newChequeLegs[idx];
      if (cLeg.amountPaisa <= 0) continue;
      const chqId = nextOwnerRecordId('CHQ-PU-', effectiveNowMs + idx);
      const chqOpId = `upd-pur-chq:${cleanId}:${effectiveNowMs}:${idx}`.slice(0, 64);
      const chqNum = cLeg.chequeNumber || `CHQ-${cleanId}`;
      const chqBank = cLeg.bankName || cLeg.accountLabel || 'Shop Bank';
      const chqDate = cLeg.chequeDate || purchaseDate;
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cheques(
            cheque_id, operation_id, direction, cheque_number, bank_name, branch_name,
            account_holder, amount_paisa, party_id, party_name, issue_date, cheque_date,
            deposit_account_id, deposit_account_name, reference_text, notes_text,
            status, bank_entry_id, status_reason, actor_id, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, 'Issued', ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Issued', '', '', ?, ?, ?
          WHERE ${auth.sql} AND ${updGuard}
        `).bind(
          chqId, chqOpId, chqNum, chqBank, cLeg.amountPaisa,
          resolvedSupplierId || '', supplierName,
          purchaseDate, chqDate, cLeg.resolvedDepositId, cLeg.accountLabel || '',
          cleanId, notes || `Purchase V2 ${cleanId} supplier cheque (edited)`,
          actorId, effectiveNowMs, effectiveNowMs, ...auth.bindings, ...updGuardBinds,
        ),
      );
    }
  }

  // Reconcile exact Cash & per-Bank channel deltas (Purchase payments + Extra Costs, booked into today's open Cash Session)
  const today = dhakaTodayIso(nowMs);
  if (cashDeltaPaisa !== 0 && hasCashBook && openCashSeq !== null) {
    const cashEntryId = nextOwnerRecordId('CSH-UP-', effectiveNowMs);
    const debitPaisa = cashDeltaPaisa > 0 ? cashDeltaPaisa : 0;
    const creditPaisa = cashDeltaPaisa < 0 ? -cashDeltaPaisa : 0;
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${updGuard}
      `).bind(
        cashEntryId, `upd-pur:${cashEntryId}`, openCashSeq, today, cleanId,
        debitPaisa, creditPaisa, `Purchase V2 Edit ${cleanId} (${supplierName})`, reason, actorId, effectiveNowMs,
        ...auth.bindings, ...updGuardBinds,
      ),
    );
  }

  if (hasBankBook) {
    const allBankIds = new Set([
      ...oldChannels.bankByAccount.keys(),
      ...newChannels.bankByAccount.keys(),
      ...oldExtraBankByAccount.keys(),
      ...newExtraBankByAccount.keys(),
    ]);
    let bankIdx = 0;
    for (const bankId of allBankIds) {
      const oldBankAmt = (oldChannels.bankByAccount.get(bankId)?.amountPaisa || 0) + (oldExtraBankByAccount.get(bankId) || 0);
      const newBankAmt = (newChannels.bankByAccount.get(bankId)?.amountPaisa || 0) + (newExtraBankByAccount.get(bankId)?.amountPaisa || 0);
      const bankDeltaPaisa = newBankAmt - oldBankAmt;
      if (bankDeltaPaisa === 0) continue;
      const bankEntryId = nextOwnerRecordId('BKE-UP-', effectiveNowMs + bankIdx);
      bankIdx += 1;
      const debitPaisa = bankDeltaPaisa > 0 ? bankDeltaPaisa : 0;
      const creditPaisa = bankDeltaPaisa < 0 ? -bankDeltaPaisa : 0;
      const methodLabel =
        newChannels.bankByAccount.get(bankId)?.method ||
        newExtraBankByAccount.get(bankId)?.method ||
        oldChannels.bankByAccount.get(bankId)?.method ||
        'Bank';
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Edit Adjustment', ?, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${updGuard}
        `).bind(
          bankEntryId, bankId, today, debitPaisa, creditPaisa, cleanId,
          `Purchase V2 Edit ${cleanId} (${methodLabel})`, reason, actorId, effectiveNowMs,
          ...auth.bindings, ...updGuardBinds,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(creditPaisa - debitPaisa, bankId, ...auth.bindings, bankEntryId),
      );
    }
  }

  const logId = nextOwnerRecordId('LOG-PUR-', effectiveNowMs);
  if (hasEditLog) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_transaction_edit_log(log_id, entity_type, entity_id, action, reason_text, payload_json, actor_id, created_at_ms)
        SELECT ?, 'Purchase', ?, 'UPDATED', ?, ?, ?, ?
        WHERE ${auth.sql} AND ${updGuard}
      `).bind(logId, cleanId, reason, JSON.stringify({ totalPaisa, paidPaisa, duePaisa, extraCostTotalPaisa: newExtraTotalPaisa, reason }), actorId, effectiveNowMs, ...auth.bindings, ...updGuardBinds),
    );
  }
  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-UP-', effectiveNowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'purchases_v2', 'UPDATE_PURCHASE', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${updGuard}
      `).bind(
        audId, cleanId, actorId,
        `Updated Purchase V2 ${cleanId}: ৳${formatPaisaText(totalPaisa)} (Paid ৳${formatPaisaText(paidPaisa)}, Due ৳${formatPaisaText(duePaisa)})${reason ? ` — ${reason}` : ''}`,
        JSON.stringify({ purchaseId: cleanId, totalPaisa, paidPaisa, duePaisa, extraCostTotalPaisa: newExtraTotalPaisa, reason }),
        effectiveNowMs, ...auth.bindings, ...updGuardBinds,
      ),
    );
    if (oldChannels.inactiveBankIds.length > 0) {
      const invAudId = nextOwnerRecordId('AUD-PIBR-', effectiveNowMs + 2);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_audit_events(
            event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
          )
          SELECT ?, 'purchases_v2', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${updGuard}
        `).bind(
          invAudId, cleanId, actorId,
          `Purchase edit ${cleanId} reversed leg(s) on inactive bank(s): ${oldChannels.inactiveBankIds.join(', ')}`,
          JSON.stringify({ purchaseId: cleanId, inactiveBankIds: oldChannels.inactiveBankIds }),
          effectiveNowMs, ...auth.bindings, ...updGuardBinds,
        ),
      );
    }
  }

  stmts.push(
    auth.db.prepare(`
      UPDATE owner_v2_purchases
      SET updated_at_ms = ?
      WHERE sequence = ? AND status = 'Posted' AND updated_at_ms = ? AND ${auth.sql}
    `).bind(effectiveNowMs, existing.sequence, casToken, ...auth.bindings),
  );
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) return { status: 'conflict', code: 'VERSION_CONFLICT', message: 'Purchase was modified concurrently; please reload and retry.' };
    return {
      status: 'updated',
      purchaseId: cleanId,
      logId,
      version: currentVersion + 1,
      extraCostTotal: paisaToTk(newExtraTotalPaisa),
    };
  } catch (err) {
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/i.test((err instanceof Error ? err.message : String(err ?? '')))) {
      return { status: 'insufficient-cash', message: 'Insufficient cash in open drawer for this purchase payment edit.' };
    }
    throw err;
  }
}

/** Voids/deletes a posted V2 Purchase atomically, reversing stock, supplier due, bank/cash book, and recording audit. */
export async function deleteOwnerPurchaseV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, purchaseId, reason = '', nowMs = Date.now() }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly purchaseId?: unknown; readonly reason?: unknown; readonly nowMs?: number } = {},
) {
  const cleanId = clean(purchaseId, 48);
  const cleanReason = clean(reason, 250);
  if (!cleanId || !/^PUR-V2-[A-Za-z0-9_-]{3,40}$/.test(cleanId) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid V2 purchaseId is required.' };
  }
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const [preAuthDel] = await auth.db.batch<D1QueryResultLike<FullTxRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthDel?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_v2_purchases'))) {
    return { status: 'not-found', message: 'V2 purchase table not installed.' };
  }

  const existing = await auth.db.prepare(`
    SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name,
           total_paisa, paid_paisa, due_paisa, payments_json, status
    FROM owner_v2_purchases WHERE purchase_id = ? LIMIT 1
  `).bind(cleanId).first();
  if (!existing) {
    return { status: 'not-found', message: 'Purchase not found.' };
  }
  if (existing.status !== 'Posted') {
    return { status: 'conflict', message: 'Purchase is already deleted or voided.' };
  }

  const hasPurchaseReturns = await hasTable(auth.db, 'owner_purchase_returns');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasCheques = await hasTable(auth.db, 'owner_cheques');
  const hasExtraCostsTbl = await hasTable(auth.db, 'owner_v2_purchase_extra_costs');

  // Rule P08: Hard-block if ANY active Purchase Return references this purchase
  if (hasPurchaseReturns) {
    const activePr = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_purchase_returns pr
      WHERE pr.status = 'Active'
        AND pr.purchase_sequence = ?
        AND (json_extract(pr.items_json, '$[0].purchaseId') = ?
          OR EXISTS(SELECT 1 FROM json_each(pr.items_json) j WHERE json_extract(j.value, '$.purchaseId') = ?))
      LIMIT 1
    `).bind(existing.sequence, cleanId, cleanId).first();
    if (activePr?.ok === 1) {
      return {
        status: 'conflict',
        code: 'ACTIVE_PURCHASE_RETURN_EXISTS',
        message: 'Delete active purchase returns on this purchase before deleting the purchase.',
      };
    }
  }

  // Rule P08: Hard-block if ANY stock from ANY lot in this purchase has already been sold (qty_micro < received_micro)
  if (hasV2Lots) {
    const soldLot = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_v2_stock_lots
      WHERE purchase_sequence = ? AND status = 'Active' AND qty_micro < received_micro
      LIMIT 1
    `).bind(existing.sequence).first();
    if (soldLot?.ok === 1) {
      return {
        status: 'conflict',
        code: 'LOT_ALREADY_SOLD',
        message: 'Cannot delete purchase because stock from one or more lots has already been sold. Void or return the linked sales first.',
      };
    }
  }

  // Rule P08: Hard-block if ANY linked Supplier Cheque is already CLEARED
  if (hasCheques) {
    const clearedChq = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_cheques
      WHERE direction = 'Issued' AND reference_text = ? AND status = 'Cleared'
      LIMIT 1
    `).bind(cleanId).first();
    if (clearedChq?.ok === 1) {
      return {
        status: 'conflict',
        code: 'CLEARED_CHEQUE_EXISTS',
        message: 'Cannot delete purchase while a linked supplier cheque is Cleared. Reverse the cheque first.',
      };
    }
  }

  const linesRes = await auth.db.prepare(
    'SELECT product_id, quantity_micro FROM owner_v2_purchase_lines WHERE purchase_sequence = ?',
  ).bind(existing.sequence).all();
  const extraCostRows = hasExtraCostsTbl
    ? (
        (await auth.db.prepare(`
          SELECT cost_id, category, amount_paisa, method, bank_account_id
          FROM owner_v2_purchase_extra_costs
          WHERE purchase_sequence = ? AND status = 'Active'
        `).bind(existing.sequence).all())?.results || []
      )
    : [];

  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const hasDeleteLog = await hasTable(auth.db, 'owner_delete_log');
  const actorId = formatActorId(ownerSubject, isStaff);
  const delId = nextOwnerRecordId('DEL-', nowMs);
  const today = dhakaTodayIso(nowMs);

  let legs: ParsedPaymentLeg[] = [];
  try { legs = JSON.parse(String(existing.payments_json || '[]')); } catch { legs = []; }
  let cashPaidPaisa = 0;
  let supplierAdvanceUsedPaisa = 0;
  const bankRefunds: Array<{ bankAccountId: string; amountPaisa: number; method: string; label: string }> = [];
  const inactiveBankIds: string[] = [];
  for (const leg of legs) {
    const amt = Number(leg?.amountPaisa) || 0;
    if (amt <= 0) continue;
    if (isCashMethod(leg.method)) {
      cashPaidPaisa += amt;
    } else if (isChequeMethod(leg.method)) {
      // Pending issued cheques have 0 Bank impact and are cancelled below.
      continue;
    } else if (isSupplierAdvanceMethod(leg.method)) {
      supplierAdvanceUsedPaisa += amt;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId || '', leg.accountLabel || leg.method || '', { allowInactive: true });
      if (bankInfo.id) {
        bankRefunds.push({
          bankAccountId: bankInfo.id,
          amountPaisa: amt,
          method: leg.method,
          label: `Void Purchase V2 ${cleanId} (${leg.method})`,
        });
        if (bankInfo.status === 'Inactive' && !inactiveBankIds.includes(bankInfo.id)) {
          inactiveBankIds.push(bankInfo.id);
        }
      }
    }
  }

  let extraCostCashPaisa = 0;
  for (const ec of extraCostRows) {
    const amt = Number(ec.amount_paisa || 0);
    if (amt <= 0) continue;
    if (isCashMethod(ec.method)) {
      extraCostCashPaisa += amt;
    } else if (typeof ec.bank_account_id === 'string' && ec.bank_account_id) {
      const ecBankInfo = await resolveBankAccountInfo(auth.db, ec.bank_account_id, '', { allowInactive: true });
      if (ecBankInfo.status === 'Inactive' && !inactiveBankIds.includes(ecBankInfo.id)) {
        inactiveBankIds.push(ecBankInfo.id);
      }
      bankRefunds.push({
        bankAccountId: ec.bank_account_id,
        amountPaisa: amt,
        method: String(ec.method || 'Bank'),
        label: `Void Purchase Extra Cost (${String(ec.category || 'Other')}) ${cleanId}`,
      });
    }
  }

  const totalCashRefundPaisa = cashPaidPaisa + extraCostCashPaisa;
  const openCashSeq = totalCashRefundPaisa > 0 ? await getOpenCashSessionSeq(auth.db) : null;
  if (totalCashRefundPaisa > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before deleting a cash-paid purchase or cash extra cost.' };
  }

  const audId = nextOwnerRecordId('AUD-VP-', nowMs);
  const voidGuard = hasAudit
    ? 'EXISTS(SELECT 1 FROM owner_audit_events WHERE event_id = ?)'
    : "EXISTS(SELECT 1 FROM owner_v2_purchases WHERE sequence = ? AND status = 'Voided' AND updated_at_ms = ?)";
  const voidGuardBinds = hasAudit ? [audId] : [existing.sequence, nowMs];

  const noActivePrSql = hasPurchaseReturns
    ? `AND NOT EXISTS(SELECT 1 FROM owner_purchase_returns pr WHERE pr.status = 'Active' AND pr.purchase_sequence = owner_v2_purchases.sequence AND (json_extract(pr.items_json, '$[0].purchaseId') = ? OR EXISTS(SELECT 1 FROM json_each(pr.items_json) j WHERE json_extract(j.value, '$.purchaseId') = ?)))`
    : '';
  const noActivePrBinds = hasPurchaseReturns ? [cleanId, cleanId] : [];
  const noSoldLotsSql = hasV2Lots
    ? "AND NOT EXISTS(SELECT 1 FROM owner_v2_stock_lots l WHERE l.purchase_sequence = owner_v2_purchases.sequence AND l.status = 'Active' AND l.qty_micro < l.received_micro)"
    : '';
  const noClearedChqSql = hasCheques
    ? "AND NOT EXISTS(SELECT 1 FROM owner_cheques c WHERE c.direction = 'Issued' AND c.reference_text = owner_v2_purchases.purchase_id AND c.status = 'Cleared')"
    : '';

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_v2_purchases SET status = 'Voided', updated_at_ms = ?
      WHERE sequence = ? AND status = 'Posted' AND ${auth.sql} ${noActivePrSql} ${noSoldLotsSql} ${noClearedChqSql}
      RETURNING purchase_id
    `).bind(nowMs, existing.sequence, ...auth.bindings, ...noActivePrBinds),
  ];

  if (hasAudit) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'purchases_v2', 'VOID_PURCHASE', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_v2_purchases WHERE sequence = ? AND status = 'Voided')
          AND NOT EXISTS(SELECT 1 FROM owner_audit_events WHERE source_module = 'purchases_v2' AND action = 'VOID_PURCHASE' AND reference_id = ?)
      `).bind(
        audId, cleanId, actorId,
        `Deleted Purchase V2 ${cleanId} (${existing.supplier_name})${cleanReason ? ` — ${cleanReason}` : ''}`,
        JSON.stringify({ purchaseId: cleanId, reason: cleanReason, extraCostReversedPaisa: extraCostCashPaisa }), nowMs, ...auth.bindings,
        existing.sequence, cleanId,
      ),
    );
  }

  if (hasStock) {
    for (const l of linesRes?.results || []) {
      if (!l.product_id || !l.quantity_micro) continue;
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_mvp_product_stock
          SET quantity_micro = quantity_micro - ?
          WHERE product_id = ? AND ${auth.sql} AND ${voidGuard}
        `).bind(l.quantity_micro, l.product_id, ...auth.bindings, ...voidGuardBinds),
      );
    }
  }
  if (hasV2Lots) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_v2_stock_lots
        SET status = 'Voided', qty_micro = 0
        WHERE purchase_sequence = ? AND ${auth.sql} AND ${voidGuard}
      `).bind(existing.sequence, ...auth.bindings, ...voidGuardBinds),
    );
  }
  if (hasExtraCostsTbl && extraCostRows.length > 0) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_v2_purchase_extra_costs
        SET status = 'Voided', updated_at_ms = ?
        WHERE purchase_sequence = ? AND status = 'Active' AND ${auth.sql} AND ${voidGuard}
      `).bind(nowMs, existing.sequence, ...auth.bindings, ...voidGuardBinds),
    );
  }
  if (hasCheques) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_cheques
        SET status = 'Cancelled', status_reason = ?, updated_at_ms = ?
        WHERE direction = 'Issued' AND reference_text = ? AND status IN ('Issued', 'Presented', 'Bounced', 'Returned')
          AND ${auth.sql} AND ${voidGuard}
      `).bind(
        cleanReason || `Purchase ${cleanId} voided`,
        nowMs,
        cleanId,
        ...auth.bindings,
        ...voidGuardBinds,
      ),
    );
  }

  const totalSupplierDueReversePaisa = (Number(existing.due_paisa) || 0) + supplierAdvanceUsedPaisa;
  if (existing.supplier_id && totalSupplierDueReversePaisa > 0) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa - ?
        WHERE supplier_id = ? AND ${auth.sql} AND ${voidGuard}
      `).bind(totalSupplierDueReversePaisa, existing.supplier_id, ...auth.bindings, ...voidGuardBinds),
    );
  }

  if (totalCashRefundPaisa > 0 && hasCashBook && openCashSeq !== null) {
    const cashEntryId = nextOwnerRecordId('CSH-VP-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, 0, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        cashEntryId, `void-pur:${delId}`, openCashSeq, today, cleanId,
        totalCashRefundPaisa,
        `Void Purchase V2 ${cleanId} (${existing.supplier_name})${extraCostCashPaisa > 0 ? ' + Extra Costs' : ''}`,
        cleanReason, actorId, nowMs,
        ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  if (hasBankBook) {
    for (let idx = 0; idx < bankRefunds.length; idx += 1) {
      const br = bankRefunds[idx];
      const bankEntryId = nextOwnerRecordId('BKE-VP-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Purchase Reversal', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidGuard}
        `).bind(
          bankEntryId, br.bankAccountId, today, br.amountPaisa, cleanId,
          br.label, cleanReason, actorId, nowMs,
          ...auth.bindings, ...voidGuardBinds,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(br.amountPaisa, br.bankAccountId, ...auth.bindings, bankEntryId),
      );
    }
  }

  if (hasAudit && inactiveBankIds.length > 0) {
    const invAudId = nextOwnerRecordId('AUD-VPIBR-', nowMs + 2);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'purchases_v2', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        invAudId, cleanId, actorId,
        `Void Purchase V2 ${cleanId} reversed leg(s) on inactive bank(s): ${inactiveBankIds.join(', ')}`,
        JSON.stringify({ purchaseId: cleanId, inactiveBankIds }),
        nowMs, ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  if (hasDeleteLog) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'purchase', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        delId, cleanId, existing.purchase_date || today, Number(existing.total_paisa) || 0,
        `${cleanId} · ${existing.supplier_name}`, cleanReason, JSON.stringify(existing), actorId, nowMs,
        ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Purchase could not be deleted (already voided, lot sold, cleared cheque, or active purchase returns).' };
  }
  return { status: 'deleted', deleteId: delId, recordId: cleanId, moduleKey: 'purchase' };
}

/**
 * Posts a multi-method Supplier Payment (Cash, Bank, bKash, Nagad, Split, Discount & Backdating).
 */
export async function postOwnerSupplierPaymentV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, payload: rawPayload, nowMs = Date.now() }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly payload?: unknown; readonly nowMs?: number } = {},
) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { status: 'invalid', message: 'Valid supplier payment payload is required.' };
  }
  const payload = rawPayload as Record<string, unknown>;
  const operationId = clean(payload.operationId ?? '', 64) || crypto.randomUUID();
  const rawSupplierId = clean(payload.supplierId ?? payload.partyId ?? '', 64);
  const paidDate = clean(payload.date ?? payload.paidDate ?? '', 10) || dhakaTodayIso(nowMs);
  const amountPaisa = toPaisa(payload.amount ?? payload.paidAmount, { allowZero: false });
  const discountPaisa = toPaisa(payload.discount ?? 0, { allowZero: true });
  const reference = clean(payload.reference ?? '', 80);
  const notes = clean(payload.notes ?? '', 500);

  if (!OP_RE.test(operationId) || !rawSupplierId || !DATE_RE.test(paidDate) ||
      amountPaisa === null || discountPaisa === null || reference === null || notes === null) {
    return { status: 'invalid', message: 'Valid supplierId, positive amount, and YYYY-MM-DD date are required.' };
  }

  const rawLegs = parsePaymentLegs(
    payload.payments,
    payload.paymentMethod ?? 'Cash',
    payload.bankAccountId ?? '',
    amountPaisa,
  );
  if (!rawLegs || rawLegs.length === 0) {
    return { status: 'invalid', message: 'Valid payment method breakdown is required.' };
  }

  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  const existing = await auth.db.prepare(
    'SELECT payment_id, amount_paisa, discount_paisa FROM owner_v2_supplier_payments WHERE operation_id = ? LIMIT 1',
  ).bind(operationId).first();
  if (existing) {
    return {
      status: 'replayed',
      paymentId: existing.payment_id,
      amount: paisaToTk(existing.amount_paisa),
      discount: paisaToTk(existing.discount_paisa),
    };
  }

  const resolvedSupplierId = await resolveSupplierId(auth.db, rawSupplierId);
  if (!resolvedSupplierId) {
    return { status: 'not-found', message: 'Supplier not found.' };
  }
  const supRow = await auth.db.prepare(`
    SELECT p.display_name AS supplier_name
    FROM owner_supplier_master s
    LEFT JOIN parties p ON p.party_id = s.party_id
    WHERE s.supplier_id = ? LIMIT 1
  `).bind(resolvedSupplierId).first();
  const supplierName = supRow?.supplier_name || clean(payload.supplierName ?? '', 180) || resolvedSupplierId;

  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  let cashPaidPaisa = 0;
  const bankLegs = [];
  let remainingApplied = amountPaisa;
  for (const leg of rawLegs) {
    if (remainingApplied <= 0) break;
    const applied = Math.min(remainingApplied, leg.amountPaisa);
    remainingApplied -= applied;
    if (isCashMethod(leg.method)) {
      cashPaidPaisa += applied;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId, leg.accountLabel || leg.method, { allowInactive: false });
      if (!bankInfo.id) {
        return {
          status: 'conflict',
          code: 'ACTIVE_BANK_ACCOUNT_REQUIRED',
          message: 'Active bank/MFS account is required for non-cash supplier payments.',
        };
      }
      bankLegs.push({ ...leg, bankAccountId: bankInfo.id, amountPaisa: applied });
    }
  }

  if (cashPaidPaisa > 0 && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    return { status: 'session-required', message: 'Open a Cash Session before posting cash supplier payments.' };
  }

  const paymentMethod = rawLegs.length > 1 ? 'Split' : (rawLegs[0]?.method || 'Cash');
  const primaryBankId = bankLegs.find(l => l.bankAccountId)?.bankAccountId || '';
  const paymentId = nextOwnerRecordId('SPV-', nowMs);
  const actorId = formatActorId(ownerSubject, isStaff);

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_v2_supplier_payments(
        payment_id, operation_id, supplier_id, supplier_name, paid_date,
        amount_paisa, discount_paisa, payment_method, bank_account_id, payments_json,
        reference_text, notes_text, status, actor_id, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Posted', ?, ?
      WHERE ${auth.sql}
      RETURNING payment_id
    `).bind(
      paymentId, operationId, resolvedSupplierId, supplierName, paidDate,
      amountPaisa, discountPaisa, paymentMethod, primaryBankId, JSON.stringify(rawLegs),
      reference, notes, actorId, nowMs, ...auth.bindings,
    ),
    auth.db.prepare(`
      UPDATE owner_supplier_master
      SET current_due_paisa = MAX(0, current_due_paisa - ?)
      WHERE supplier_id = ? AND ${auth.sql}
    `).bind(amountPaisa + discountPaisa, resolvedSupplierId, ...auth.bindings),
  ];

  if (cashPaidPaisa > 0 && openCashSeq !== null && hasCashBook) {
    const cashEntryId = nextOwnerRecordId('CSH-SP-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?
        WHERE ${auth.sql}
      `).bind(
        cashEntryId, `spay:${operationId}`, openCashSeq, paidDate, paymentId,
        cashPaidPaisa, `Supplier Payment ${paymentId} (${supplierName})`, notes, actorId, nowMs,
        ...auth.bindings,
      ),
    );
  }

  if (hasBankBook) {
    for (let idx = 0; idx < bankLegs.length; idx += 1) {
      const leg = bankLegs[idx];
      if (!leg.bankAccountId || leg.amountPaisa <= 0) continue;
      const bankEntryId = nextOwnerRecordId('BKE-SP-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Supplier Payment', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql}
        `).bind(
          bankEntryId, leg.bankAccountId, paidDate, leg.amountPaisa, paymentId,
          `Supplier Payment ${paymentId} (${supplierName} · ${leg.method})`, notes, actorId, nowMs,
          ...auth.bindings,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id = ? AND ${auth.sql}
        `).bind(leg.amountPaisa, leg.bankAccountId, ...auth.bindings),
      );
    }
  }

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-SP-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'supplier_payment_v2', 'PAY_SUPPLIER', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
      `).bind(
        audId, paymentId, actorId,
        `Supplier Payment ${paymentId}: ${supplierName} · ৳${formatPaisaText(amountPaisa)} (${paymentMethod})`,
        JSON.stringify({ paymentId, supplierId: resolvedSupplierId, amountPaisa, discountPaisa, paymentMethod }),
        nowMs, ...auth.bindings,
      ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) return { status: 'unavailable' };
    return {
      status: 'created',
      paymentId,
      supplierId: resolvedSupplierId,
      amount: paisaToTk(amountPaisa),
      discount: paisaToTk(discountPaisa),
      paymentMethod,
      paidDate,
    };
  } catch (err) {
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/i.test((err instanceof Error ? err.message : String(err ?? '')))) {
      return { status: 'insufficient-cash', message: 'Insufficient cash in open drawer for this supplier payment.' };
    }
    throw err;
  }
}

/** Voids a posted V2 Sale and safely reverses stock, FIFO stock lots, cash, bank, serials, customer due, delivery expense, delete log & audit trail. */
export async function voidOwnerSaleV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject,
    isStaff = false,
    invoiceId,
    reason = '',
    damagedSerials = [],
    postSaleCollectionPolicy = 'convert_advance',
    nowMs = Date.now(),
  }: {
    readonly token?: unknown;
    readonly ownerSubject?: unknown;
    readonly isStaff?: boolean;
    readonly invoiceId?: unknown;
    readonly reason?: unknown;
    readonly damagedSerials?: readonly unknown[];
    readonly postSaleCollectionPolicy?: unknown;
    readonly nowMs?: number;
  } = {},
) {
  const cleanId = clean(invoiceId, 48);
  const cleanReason = clean(reason, 250);
  if (!cleanId || cleanReason === null) return { status: 'invalid', message: 'Valid invoiceId is required.' };
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };
  const [preAuthVoid] = await auth.db.batch<D1QueryResultLike<FullTxRow>>([
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (preAuthVoid?.results?.[0]?.allowed !== 1) return { status: 'denied' };

  const sale = await auth.db.prepare(
    "SELECT sequence, invoice_id, sale_date, customer_id, customer_name, total_paisa, paid_paisa, due_paisa, payments_json, status FROM owner_v2_sales WHERE invoice_id = ? LIMIT 1",
  ).bind(cleanId).first();
  if (!sale) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found', message: 'Sale invoice not found.' } : { status: 'denied' };
  }
  if (sale.status === 'Voided') return { status: 'conflict', message: 'Invoice is already voided.' };

  const hasReturnBatches = await hasTable(auth.db, 'owner_return_batches');
  if (hasReturnBatches) {
    const activeRet = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_return_batches rb
      WHERE rb.status = 'Active'
        AND (rb.invoice_id = ?
          OR EXISTS(SELECT 1 FROM json_each(rb.items_json) j WHERE json_extract(j.value, '$.invoiceId') = ?))
      LIMIT 1
    `).bind(cleanId, cleanId).first();
    if (activeRet?.ok === 1) {
      return { status: 'conflict', message: 'Delete active sales returns on this invoice before voiding the sale.' };
    }
  }

  // Rule S04: Block Sale Void while active (unreversed) Installment receipts exist on this invoice
  const hasInstAgreements = await hasTable(auth.db, 'owner_installment_agreements');
  const hasInstSchedules = hasInstAgreements && (await hasTable(auth.db, 'owner_installment_schedules'));
  const hasInstReceipts = hasInstAgreements && (await hasTable(auth.db, 'owner_installment_receipts'));
  if (hasInstReceipts) {
    const activeInstRcpt = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_installment_agreements a
      JOIN owner_installment_receipts r ON r.agreement_id = a.agreement_id
      WHERE a.invoice_id = ? AND r.status = 'Active'
      LIMIT 1
    `).bind(cleanId).first();
    if (activeInstRcpt?.ok === 1) {
      return {
        status: 'conflict',
        code: 'ACTIVE_INSTALLMENT_RECEIPTS',
        message: 'Reverse active installment receipts on this invoice before voiding the sale.',
      };
    }
  }

  // Rule S02 (F-02): Block Sale Void if a linked cheque on this invoice is already Cleared
  const hasChequesTable = await hasTable(auth.db, 'owner_cheques');
  if (hasChequesTable) {
    const clearedChq = await auth.db.prepare(`
      SELECT 1 AS ok
      FROM owner_cheques
      WHERE reference_text = ? AND direction = 'Received' AND status = 'Cleared'
      LIMIT 1
    `).bind(cleanId).first();
    if (clearedChq?.ok === 1) {
      return {
        status: 'conflict',
        code: 'CLEARED_CHEQUE_EXISTS',
        message: 'A linked cheque on this invoice is already Cleared. Bounce/reverse the cheque before voiding the sale.',
      };
    }
  }

  const linesRes = await auth.db.prepare(
    'SELECT product_id, quantity_micro, serial_number FROM owner_v2_sale_lines WHERE sale_sequence = ?',
  ).bind(sale.sequence).all();
  const hasStock = await hasTable(auth.db, 'owner_mvp_product_stock');
  const hasV2Lots = await hasTable(auth.db, 'owner_v2_stock_lots');
  const hasV1Lots = await hasTable(auth.db, 'owner_mvp_stock_lots');
  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasSerials = await hasTable(auth.db, 'owner_product_serials');
  const hasCustomerLedger = await hasTable(auth.db, 'owner_customer_ledger');
  const hasDeleteLog = await hasTable(auth.db, 'owner_delete_log');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const hasDeliveryTable = await hasTable(auth.db, 'owner_v2_sale_delivery_info');
  const hasExpenses = await hasTable(auth.db, 'owner_expenses');

  // S05: Post-sale collections allocated to this invoice (never drop collected money silently)
  let postSaleCollectedPaisa = 0;
  if (sale.customer_id && hasCustomerLedger) {
    const collRow = await auth.db.prepare(`
      SELECT COALESCE(SUM(credit_paisa), 0) AS paid_paisa
      FROM owner_customer_ledger
      WHERE customer_id = ? AND invoice_id = ? AND entry_type = 'Payment'
        AND entry_id NOT LIKE 'CLD-SA-%' AND payment_method <> 'Store Credit' AND status = 'Active'
    `).bind(sale.customer_id, cleanId).first();
    postSaleCollectedPaisa = Number(collRow?.paid_paisa || 0);
    if (postSaleCollectedPaisa > 0 && postSaleCollectionPolicy === 'block') {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return {
        status: 'conflict',
        code: 'POST_SALE_COLLECTIONS_EXIST',
        preservedAdvanceAmount: paisaToTk(postSaleCollectedPaisa),
        message: `৳${formatPaisaText(postSaleCollectedPaisa)} post-sale collection exists on ${cleanId}. Convert to Customer Advance or reverse collection first.`,
      };
    }
  }

  // S33: Check linked Shop Owner Delivery Cash Expense to reverse atomically
  let linkedDeliveryExpense: { readonly expenseId: string; readonly amountPaisa: number } | null = null;
  if (hasDeliveryTable && hasExpenses) {
    const delRow = await auth.db.prepare(
      'SELECT delivery_expense_id FROM owner_v2_sale_delivery_info WHERE invoice_id = ? LIMIT 1',
    ).bind(cleanId).first();
    const expId = typeof delRow?.delivery_expense_id === 'string' ? delRow.delivery_expense_id.trim() : '';
    if (expId) {
      const expRow = await auth.db.prepare(
        "SELECT expense_id, amount_paisa FROM owner_expenses WHERE expense_id = ? AND status = 'Active' LIMIT 1",
      ).bind(expId).first();
      if (expRow?.expense_id && Number(expRow.amount_paisa || 0) > 0) {
        linkedDeliveryExpense = {
          expenseId: String(expRow.expense_id),
          amountPaisa: Number(expRow.amount_paisa),
        };
      }
    }
  }

  // Pre-compute Cash/Bank payment reversals so closed-session S06 gate runs cleanly before batch
  let legs = [];
  try { legs = JSON.parse(String(sale.payments_json || '[]')); } catch { legs = []; }
  let saleExcessAdvancePaisa = 0;
  if (sale.customer_id && hasCustomerLedger) {
    const advRow = await auth.db.prepare(`
      SELECT COALESCE(SUM(credit_paisa), 0) AS paid_paisa
      FROM owner_customer_ledger
      WHERE customer_id = ? AND invoice_id = ? AND entry_id LIKE 'CLD-SA-%' AND status = 'Active'
    `).bind(sale.customer_id, cleanId).first();
    saleExcessAdvancePaisa = Number(advRow?.paid_paisa || 0);
  }
  let cashPaidPaisa = 0;
  const bankReversals: Array<{ bankAccountId: string; amountPaisa: number; method: string }> = [];
  const inactiveBankIds: string[] = [];
  let remainingApplied = (Number(sale.paid_paisa) || 0) + saleExcessAdvancePaisa;
  for (const leg of legs) {
    if (remainingApplied <= 0) break;
    const applied = Math.min(remainingApplied, Number(leg?.amountPaisa) || 0);
    if (applied <= 0) continue;
    remainingApplied -= applied;
    if (isCustomerCreditMethod(leg.method) || isChequeMethod(leg.method)) {
      continue;
    } else if (isCashMethod(leg.method)) {
      cashPaidPaisa += applied;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId || '', leg.accountLabel || leg.method || '', { allowInactive: true });
      if (bankInfo.id) {
        bankReversals.push({ bankAccountId: bankInfo.id, amountPaisa: applied, method: leg.method });
        if (bankInfo.status === 'Inactive' && !inactiveBankIds.includes(bankInfo.id)) {
          inactiveBankIds.push(bankInfo.id);
        }
      }
    }
  }

  const openCashSeq = await getOpenCashSessionSeq(auth.db);
  const needsCashReversal = (cashPaidPaisa > 0 || Boolean(linkedDeliveryExpense)) && hasCashBook;
  if (needsCashReversal && openCashSeq === null && (await isCashSessionRequired(auth.db))) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    if (gate?.allowed !== 1) return { status: 'denied' };
    return { status: 'session-required', message: 'Open a Cash Session before voiding a Cash sale.' };
  }

  const damagedSerialSet = new Set(
    Array.isArray(damagedSerials)
      ? damagedSerials.map((s) => String(s ?? '').trim()).filter(Boolean)
      : [],
  );

  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const audId = nextOwnerRecordId('AUD-VS-', nowMs);
  const delId = nextOwnerRecordId('DEL-VS-', nowMs);
  const voidGuard = hasAudit
    ? 'EXISTS(SELECT 1 FROM owner_audit_events WHERE event_id = ?)'
    : "EXISTS(SELECT 1 FROM owner_v2_sales WHERE sequence = ? AND status = 'Voided' AND updated_at_ms = ?)";
  const voidGuardBinds = hasAudit ? [audId] : [sale.sequence, nowMs];

  const noActiveRetSql = hasReturnBatches
    ? `AND NOT EXISTS(SELECT 1 FROM owner_return_batches rb WHERE rb.status = 'Active' AND (rb.invoice_id = ? OR EXISTS(SELECT 1 FROM json_each(rb.items_json) j WHERE json_extract(j.value, '$.invoiceId') = ?)))`
    : '';
  const noActiveRetBinds = hasReturnBatches ? [cleanId, cleanId] : [];
  const noActiveInstRcptSql = hasInstReceipts
    ? `AND NOT EXISTS(SELECT 1 FROM owner_installment_agreements a JOIN owner_installment_receipts r ON r.agreement_id = a.agreement_id WHERE a.invoice_id = ? AND r.status = 'Active')`
    : '';
  const noActiveInstRcptBinds = hasInstReceipts ? [cleanId] : [];
  const noClearedChqSql = hasChequesTable
    ? `AND NOT EXISTS(SELECT 1 FROM owner_cheques WHERE reference_text = ? AND direction = 'Received' AND status = 'Cleared')`
    : '';
  const noClearedChqBinds = hasChequesTable ? [cleanId] : [];

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_v2_sales SET status = 'Voided', updated_at_ms = ?
      WHERE sequence = ? AND status = 'Posted' AND ${auth.sql} ${noActiveRetSql} ${noActiveInstRcptSql} ${noClearedChqSql}
      RETURNING invoice_id
    `).bind(nowMs, sale.sequence, ...auth.bindings, ...noActiveRetBinds, ...noActiveInstRcptBinds, ...noClearedChqBinds),
  ];

  if (hasAudit) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'pos_v2', 'VOID_SALE', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_v2_sales WHERE sequence = ? AND status = 'Voided')
          AND NOT EXISTS(SELECT 1 FROM owner_audit_events WHERE source_module = 'pos_v2' AND action = 'VOID_SALE' AND reference_id = ?)
      `).bind(
        audId, cleanId, actorId,
        `Voided POS V2 Sale ${cleanId}${cleanReason ? ` — ${cleanReason}` : ''}`,
        JSON.stringify({ invoiceId: cleanId, reason: cleanReason, preservedAdvancePaisa: postSaleCollectedPaisa }), nowMs, ...auth.bindings,
        sale.sequence, cleanId,
      ),
    );
  }

  if (hasInstAgreements) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_installment_agreements
        SET status = 'Voided', updated_at_ms = ?
        WHERE invoice_id = ? AND status <> 'Voided' AND ${auth.sql} AND ${voidGuard}
      `).bind(nowMs, cleanId, ...auth.bindings, ...voidGuardBinds),
    );
    if (hasInstSchedules) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_installment_schedules
          SET status = 'Voided', updated_at_ms = ?
          WHERE agreement_id IN (SELECT agreement_id FROM owner_installment_agreements WHERE invoice_id = ?)
            AND status <> 'Voided' AND ${auth.sql} AND ${voidGuard}
        `).bind(nowMs, cleanId, ...auth.bindings, ...voidGuardBinds),
      );
    }
  }

  // Rule S02 (F-02): Cancel any pending linked cheques on the voided sale so they cannot clear later
  if (hasChequesTable) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_cheques
        SET status = 'Cancelled', status_reason = ?, updated_at_ms = ?
        WHERE reference_text = ? AND direction = 'Received' AND status IN ('Received', 'Deposited')
          AND ${auth.sql} AND ${voidGuard}
      `).bind(cleanReason || `Sale ${cleanId} voided`, nowMs, cleanId, ...auth.bindings, ...voidGuardBinds),
    );
  }

  const restoreByProd = new Map();
  for (const l of linesRes?.results || []) {
    if (l.product_id && Number(l.quantity_micro || 0) > 0) {
      restoreByProd.set(l.product_id, (restoreByProd.get(l.product_id) || 0) + Number(l.quantity_micro || 0));
    }
    if (hasStock && l.product_id) {
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_mvp_product_stock
          SET quantity_micro = quantity_micro + ?
          WHERE product_id = ? AND ${auth.sql} AND ${voidGuard}
        `).bind(l.quantity_micro, l.product_id, ...auth.bindings, ...voidGuardBinds),
      );
    }
    if (hasSerials && l.serial_number) {
      const targetSerialStatus = damagedSerialSet.has(String(l.serial_number)) ? 'Defective' : 'In Stock';
      stmts.push(
        auth.db.prepare(`
          UPDATE owner_product_serials
          SET status = ?, sale_invoice_id = '', customer_name = '', customer_phone = ?,
              actor_id = ?, updated_at_ms = ?
          WHERE serial_number = ? AND sale_invoice_id = ? AND ${auth.sql} AND ${voidGuard}
        `).bind(targetSerialStatus, '', actorId, nowMs, l.serial_number, cleanId, ...auth.bindings, ...voidGuardBinds),
      );
    }
  }

  // Restore FIFO stock lots: prefer exact `owner_v2_sale_lot_draws` when present, else reverse-FIFO for legacy pre-0039 sales
  const hasSaleLotDraws = await hasTable(auth.db, 'owner_v2_sale_lot_draws');
  const exactVoidDraws = hasSaleLotDraws
    ? (await auth.db.prepare(`
        SELECT lot_origin, lot_sequence, qty_micro, returned_micro
        FROM owner_v2_sale_lot_draws
        WHERE sale_sequence = ?
        ORDER BY sequence DESC
      `).bind(sale.sequence).all())?.results || []
    : [];

  if ((hasV2Lots || hasV1Lots) && exactVoidDraws.length > 0) {
    for (const draw of exactVoidDraws) {
      const addMicro = Math.max(0, Number(draw.qty_micro || 0) - Number(draw.returned_micro || 0));
      if (addMicro <= 0) continue;
      if (draw.lot_origin === 'v2' && hasV2Lots) {
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_v2_stock_lots
            SET qty_micro = MIN(received_micro, qty_micro + ?)
            WHERE sequence = ? AND status = 'Active' AND ${auth.sql} AND ${voidGuard}
          `).bind(addMicro, draw.lot_sequence, ...auth.bindings, ...voidGuardBinds),
        );
      } else if (draw.lot_origin === 'v1' && hasV1Lots) {
        stmts.push(
          auth.db.prepare(`
            UPDATE owner_mvp_stock_lots
            SET qty_micro = MIN(received_micro, qty_micro + ?)
            WHERE sequence = ? AND ${auth.sql} AND ${voidGuard}
          `).bind(addMicro, draw.lot_sequence, ...auth.bindings, ...voidGuardBinds),
        );
      }
    }
  } else if ((hasV2Lots || hasV1Lots) && restoreByProd.size > 0) {
    for (const [prodId, restoreMicro] of restoreByProd.entries()) {
      const candidates: (FullTxRow & { readonly origin: 'v1' | 'v2' })[] = [];
      if (hasV2Lots) {
        const v2Res = await auth.db.prepare(`
          SELECT sequence, received_micro, qty_micro, purchased_on
          FROM owner_v2_stock_lots
          WHERE product_id = ? AND status = 'Active' AND qty_micro < received_micro
          ORDER BY purchased_on DESC, sequence DESC LIMIT 50
        `).bind(prodId).all();
        for (const r of v2Res?.results || []) candidates.push({ ...r, origin: 'v2' });
      }
      if (hasV1Lots) {
        const v1Res = await auth.db.prepare(`
          SELECT sequence, received_micro, qty_micro, purchased_on
          FROM owner_mvp_stock_lots
          WHERE product_id = ? AND qty_micro < received_micro
          ORDER BY purchased_on DESC, sequence DESC LIMIT 50
        `).bind(prodId).all();
        for (const r of v1Res?.results || []) candidates.push({ ...r, origin: 'v1' });
      }
      candidates.sort((a, b) => {
        const d = String(b.purchased_on || '').localeCompare(String(a.purchased_on || ''));
        if (d !== 0) return d;
        if (a.origin !== b.origin) return a.origin === 'v2' ? -1 : 1;
        return Number(b.sequence || 0) - Number(a.sequence || 0);
      });
      let remaining = restoreMicro;
      for (const lot of candidates) {
        if (remaining <= 0) break;
        const capacity = Math.max(0, Number(lot.received_micro || 0) - Number(lot.qty_micro || 0));
        const addMicro = Math.min(remaining, capacity);
        if (addMicro <= 0) continue;
        remaining -= addMicro;
        if (lot.origin === 'v2') {
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_v2_stock_lots
              SET qty_micro = MIN(received_micro, qty_micro + ?)
              WHERE sequence = ? AND status = 'Active' AND ${auth.sql} AND ${voidGuard}
            `).bind(addMicro, lot.sequence, ...auth.bindings, ...voidGuardBinds),
          );
        } else {
          stmts.push(
            auth.db.prepare(`
              UPDATE owner_mvp_stock_lots
              SET qty_micro = MIN(received_micro, qty_micro + ?)
              WHERE sequence = ? AND ${auth.sql} AND ${voidGuard}
            `).bind(addMicro, lot.sequence, ...auth.bindings, ...voidGuardBinds),
          );
        }
      }
    }
  }

  // Reverse linked Shop Owner Delivery Cash Expense first so drawer includes returned expense cash (S33)
  if (linkedDeliveryExpense && hasExpenses) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_expenses
        SET status = 'Cancelled', updated_at_ms = ?
        WHERE expense_id = ? AND status = 'Active' AND ${auth.sql} AND ${voidGuard}
      `).bind(nowMs, linkedDeliveryExpense.expenseId, ...auth.bindings, ...voidGuardBinds),
    );
    if (openCashSeq !== null && hasCashBook) {
      const expRevCashId = nextOwnerRecordId('CSH-VDE-', nowMs);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Expense Delete', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidGuard}
        `).bind(
          expRevCashId, `void-del-exp:${audId}`.slice(0, 64), openCashSeq, today,
          linkedDeliveryExpense.expenseId, linkedDeliveryExpense.amountPaisa,
          `Reverse Local Delivery Expense on Void ${cleanId}`, cleanReason, actorId, nowMs,
          ...auth.bindings, ...voidGuardBinds,
        ),
      );
    }
  }

  // Reverse Cash & Bank receipts from the voided sale (S06: books into today's open session)
  if (cashPaidPaisa > 0 && hasCashBook && openCashSeq !== null) {
    const cashEntryId = nextOwnerRecordId('CSH-VS-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_cash_book(
          entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
          debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
        )
        SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, ?, 0, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        cashEntryId, `void-sale:${audId}`, openCashSeq, today, cleanId,
        cashPaidPaisa, `Void POS V2 Sale ${cleanId} (${sale.customer_name || ''})`, cleanReason, actorId, nowMs,
        ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  if (hasBankBook) {
    for (let idx = 0; idx < bankReversals.length; idx += 1) {
      const br = bankReversals[idx];
      const bankEntryId = nextOwnerRecordId('BKE-VS-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Sale Void Reversal', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidGuard}
        `).bind(
          bankEntryId, br.bankAccountId, today, br.amountPaisa, cleanId,
          `Void POS V2 Sale ${cleanId} (${br.method})`, cleanReason, actorId, nowMs,
          ...auth.bindings, ...voidGuardBinds,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa - ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(br.amountPaisa, br.bankAccountId, ...auth.bindings, bankEntryId),
      );
    }
  }

  if (sale.customer_id && hasCustomerLedger) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_customer_ledger
        SET status = 'Cancelled'
        WHERE customer_id = ? AND invoice_id = ? AND (entry_type = 'Sale' OR entry_id LIKE 'CLD-SA-%') AND status = 'Active' AND ${auth.sql} AND ${voidGuard}
      `).bind(sale.customer_id, cleanId, ...auth.bindings, ...voidGuardBinds),
    );
  }

  if (hasAudit && inactiveBankIds.length > 0) {
    const invAudId = nextOwnerRecordId('AUD-VSIBR-', nowMs + 2);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'pos_v2', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        invAudId, cleanId, actorId,
        `Void POS V2 Sale ${cleanId} reversed leg(s) on inactive bank(s): ${inactiveBankIds.join(', ')}`,
        JSON.stringify({ invoiceId: cleanId, inactiveBankIds }),
        nowMs, ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  if (hasDeleteLog) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        delId, cleanId, sale.sale_date || today, Number(sale.total_paisa) || 0,
        `${cleanId} · ${sale.customer_name || 'Walk-in'}`, cleanReason, JSON.stringify(sale), actorId, nowMs,
        ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  try {
    const results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
    if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
    if (results[0]?.results?.length !== 1) {
      return { status: 'conflict', message: 'Invoice could not be voided (already voided or has active returns).' };
    }
    return {
      status: 'voided',
      invoiceId: cleanId,
      deleteId: delId,
      ...(postSaleCollectedPaisa > 0 ? { preservedAdvanceAmount: paisaToTk(postSaleCollectedPaisa) } : {}),
    };
  } catch (err) {
    if (/OWNER_CASH_INSUFFICIENT_DRAWER/i.test((err instanceof Error ? err.message : String(err ?? '')))) {
      return { status: 'insufficient-drawer', message: 'Insufficient cash in open drawer to void this cash sale.' };
    }
    throw err;
  }
}

/** Atomically voids/deletes a posted V2 Supplier Payment (SPV-*), restoring supplier due and reversing Cash/Bank. */
export async function deleteOwnerSupplierPaymentV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, ownerSubject, isStaff = false, paymentId, reason = '', nowMs = Date.now() }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly isStaff?: boolean; readonly paymentId?: unknown; readonly reason?: unknown; readonly nowMs?: number } = {},
) {
  const cleanId = clean(paymentId, 48);
  const cleanReason = clean(reason, 250);
  if (!cleanId || !/^SPV-[A-Za-z0-9_-]{3,40}$/.test(cleanId) || cleanReason === null) {
    return { status: 'invalid', message: 'Valid V2 paymentId (SPV-*) is required.' };
  }
  const auth = await authContext(scope, token, isStaff);
  if (!auth) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_v2_supplier_payments'))) {
    return { status: 'not-found', message: 'V2 supplier payments table not installed.' };
  }

  const existing = await auth.db.prepare(`
    SELECT sequence, payment_id, supplier_id, supplier_name, paid_date,
           amount_paisa, discount_paisa, payment_method, bank_account_id, payments_json, status
    FROM owner_v2_supplier_payments WHERE payment_id = ? LIMIT 1
  `).bind(cleanId).first();
  if (!existing) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'not-found', message: 'Supplier payment not found.' } : { status: 'denied' };
  }
  if (existing.status !== 'Posted') {
    return { status: 'conflict', message: 'Supplier payment is already deleted.' };
  }

  const hasCashBook = await hasTable(auth.db, 'owner_cash_book');
  const hasBankBook = await hasTable(auth.db, 'owner_bank_book');
  const hasDeleteLog = await hasTable(auth.db, 'owner_delete_log');
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const actorId = formatActorId(ownerSubject, isStaff);
  const today = dhakaTodayIso(nowMs);
  const delId = nextOwnerRecordId('DEL-SPV-', nowMs);
  const audId = nextOwnerRecordId('AUD-VSP-', nowMs);
  const voidGuard = hasAudit
    ? 'EXISTS(SELECT 1 FROM owner_audit_events WHERE event_id = ?)'
    : "EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE sequence = ? AND status = 'Voided')";
  const voidGuardBinds = hasAudit ? [audId] : [existing.sequence];

  const stmts = [
    auth.db.prepare(`
      UPDATE owner_v2_supplier_payments SET status = 'Voided'
      WHERE sequence = ? AND status = 'Posted' AND ${auth.sql}
      RETURNING payment_id
    `).bind(existing.sequence, ...auth.bindings),
  ];

  if (hasAudit) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'supplier_payments_v2', 'VOID_SUPPLIER_PAYMENT', ?, ?, ?, ?, ?
        WHERE ${auth.sql}
          AND EXISTS(SELECT 1 FROM owner_v2_supplier_payments WHERE sequence = ? AND status = 'Voided')
          AND NOT EXISTS(SELECT 1 FROM owner_audit_events WHERE source_module = 'supplier_payments_v2' AND action = 'VOID_SUPPLIER_PAYMENT' AND reference_id = ?)
      `).bind(
        audId, cleanId, actorId,
        `Deleted Supplier Payment V2 ${cleanId} (${existing.supplier_name})${cleanReason ? ` — ${cleanReason}` : ''}`,
        JSON.stringify({ paymentId: cleanId, reason: cleanReason }), nowMs, ...auth.bindings,
        existing.sequence, cleanId,
      ),
    );
  }

  const totalDueRestore = Number(existing.amount_paisa || 0) + Number(existing.discount_paisa || 0);
  if (existing.supplier_id && totalDueRestore > 0) {
    stmts.push(
      auth.db.prepare(`
        UPDATE owner_supplier_master
        SET current_due_paisa = current_due_paisa + ?
        WHERE supplier_id = ? AND ${auth.sql} AND ${voidGuard}
      `).bind(totalDueRestore, existing.supplier_id, ...auth.bindings, ...voidGuardBinds),
    );
  }

  let legs = [];
  try { legs = JSON.parse(String(existing.payments_json || '[]')); } catch { legs = []; }
  let cashPaidPaisa = 0;
  const bankRefunds: Array<{ bankAccountId: string; amountPaisa: number; method: string }> = [];
  const inactiveBankIds: string[] = [];
  let remainingApplied = Number(existing.amount_paisa || 0);
  for (const leg of legs) {
    if (remainingApplied <= 0) break;
    const applied = Math.min(remainingApplied, Number(leg?.amountPaisa) || 0);
    if (applied <= 0) continue;
    remainingApplied -= applied;
    if (isCashMethod(leg.method)) {
      cashPaidPaisa += applied;
    } else {
      const bankInfo = await resolveBankAccountInfo(auth.db, leg.bankAccountId || existing.bank_account_id || '', leg.accountLabel || leg.method || '', { allowInactive: true });
      if (bankInfo.id) {
        bankRefunds.push({ bankAccountId: bankInfo.id, amountPaisa: applied, method: leg.method });
        if (bankInfo.status === 'Inactive' && !inactiveBankIds.includes(bankInfo.id)) {
          inactiveBankIds.push(bankInfo.id);
        }
      }
    }
  }

  if (cashPaidPaisa > 0 && hasCashBook) {
    const openCashSeq = await getOpenCashSessionSeq(auth.db);
    if (openCashSeq !== null) {
      const cashEntryId = nextOwnerRecordId('CSH-VSP-', nowMs);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_cash_book(
            entry_id, operation_id, cash_sequence, entry_date, source_module, source_id,
            debit_paisa, credit_paisa, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, ?, 'Manual Adjustment', ?, 0, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidGuard}
        `).bind(
          cashEntryId, `void-spv:${delId}`, openCashSeq, today, cleanId,
          cashPaidPaisa, `Void Supplier Payment V2 ${cleanId} (${existing.supplier_name})`, cleanReason, actorId, nowMs,
          ...auth.bindings, ...voidGuardBinds,
        ),
      );
    }
  }

  if (hasBankBook) {
    for (let idx = 0; idx < bankRefunds.length; idx += 1) {
      const br = bankRefunds[idx];
      const bankEntryId = nextOwnerRecordId('BKE-VSP-', nowMs + idx);
      stmts.push(
        auth.db.prepare(`
          INSERT INTO owner_bank_book(
            entry_id, bank_account_id, entry_date, entry_type, debit_paisa, credit_paisa,
            reference_text, description_text, notes_text, actor_id, created_at_ms
          )
          SELECT ?, ?, ?, 'Supplier Payment Reversal', 0, ?, ?, ?, ?, ?, ?
          WHERE ${auth.sql} AND ${voidGuard}
        `).bind(
          bankEntryId, br.bankAccountId, today, br.amountPaisa, cleanId,
          `Void Supplier Payment V2 ${cleanId} (${br.method})`, cleanReason, actorId, nowMs,
          ...auth.bindings, ...voidGuardBinds,
        ),
        auth.db.prepare(`
          UPDATE owner_bank_accounts
          SET current_balance_paisa = current_balance_paisa + ?
          WHERE account_id = ? AND ${auth.sql} AND EXISTS(SELECT 1 FROM owner_bank_book WHERE entry_id = ?)
        `).bind(br.amountPaisa, br.bankAccountId, ...auth.bindings, bankEntryId),
      );
    }
  }

  if (hasAudit && inactiveBankIds.length > 0) {
    const invAudId = nextOwnerRecordId('AUD-VSPIBR-', nowMs + 2);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'purchases_v2', 'HISTORICAL_INACTIVE_BANK_REVERSAL', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        invAudId, cleanId, actorId,
        `Void Supplier Payment V2 ${cleanId} reversed leg(s) on inactive bank(s): ${inactiveBankIds.join(', ')}`,
        JSON.stringify({ paymentId: cleanId, inactiveBankIds }),
        nowMs, ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  if (hasDeleteLog) {
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_delete_log(
          delete_id, module_key, record_id, record_date, amount_paisa, display_name,
          reason_text, snapshot_json, actor_id, created_at_ms
        )
        SELECT ?, 'supplier-payment', ?, ?, ?, ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND ${voidGuard}
      `).bind(
        delId, cleanId, existing.paid_date || today, Number(existing.amount_paisa || 0),
        `${cleanId} · ${existing.supplier_name}`, cleanReason, JSON.stringify(existing), actorId, nowMs,
        ...auth.bindings, ...voidGuardBinds,
      ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  const results = await auth.db.batch<D1QueryResultLike<FullTxRow>>(stmts);
  if (results.at(-1)?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  if (results[0]?.results?.length !== 1) return { status: 'conflict', message: 'Supplier payment could not be deleted.' };
  return { status: 'deleted', deleteId: delId, recordId: cleanId, moduleKey: 'supplier-payment' };
}

/** Reads V2 Sales with nested line items for HisabIQ UI Sales History & Dashboard. */
export async function readOwnerFullSalesV2(db: D1DatabaseLike, { limit = 200, includeVoided = false }: { readonly limit?: number; readonly includeVoided?: boolean } = {}) {
  if (!(await hasTable(db, 'owner_v2_sales'))) return [];
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 ? limit : 200;
  const salesRes = includeVoided
    ? await db.prepare(`
        SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
               customer_address, subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
               cogs_paisa, payment_method, payments_json, notes_text, origin_mode, status, created_at_ms
        FROM owner_v2_sales ORDER BY sale_date DESC, sequence DESC LIMIT ?
      `).bind(safeLimit).all()
    : await db.prepare(`
        SELECT sequence, invoice_id, sale_date, customer_id, customer_name, customer_phone,
               customer_address, subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
               cogs_paisa, payment_method, payments_json, notes_text, origin_mode, status, created_at_ms
        FROM owner_v2_sales WHERE status = 'Posted' ORDER BY sale_date DESC, sequence DESC LIMIT ?
      `).bind(safeLimit).all();

  const salesRows = salesRes?.results || [];
  if (salesRows.length === 0) return [];

  const [hasSaleLineTiles, deliveryInfoMap] = await Promise.all([
    hasTable(db, 'owner_v2_sale_line_tiles'),
    readOwnerSaleDeliveryInfoMap(db),
  ]);
  const linesRes = hasSaleLineTiles
    ? await db.prepare(`
        SELECT l.sale_sequence, l.line_number, l.product_id, l.product_name, l.unit_name,
               l.quantity_micro, l.unit_price_paisa, l.unit_cost_paisa, l.line_total_paisa, l.serial_number,
               t.tile_snapshot_json
        FROM owner_v2_sale_lines l
        LEFT JOIN owner_v2_sale_line_tiles t
          ON t.sale_sequence = l.sale_sequence AND t.line_number = l.line_number
        ORDER BY l.sale_sequence DESC, l.line_number ASC LIMIT 2000
      `).all()
    : await db.prepare(`
        SELECT sale_sequence, line_number, product_id, product_name, unit_name,
               quantity_micro, unit_price_paisa, unit_cost_paisa, line_total_paisa, serial_number
        FROM owner_v2_sale_lines
        ORDER BY sale_sequence DESC, line_number ASC LIMIT 2000
      `).all();

  const linesBySale = new Map();
  for (const l of linesRes?.results || []) {
    let tileSnapshot = null;
    if (typeof l.tile_snapshot_json === 'string' && l.tile_snapshot_json) {
      try { tileSnapshot = JSON.parse(l.tile_snapshot_json); } catch { tileSnapshot = null; }
    }
    const arr = linesBySale.get(l.sale_sequence) || [];
    arr.push({
      productId: l.product_id,
      name: l.product_name,
      unit: l.unit_name,
      qty: Number(l.quantity_micro) / 1_000_000,
      rate: paisaToTk(l.unit_price_paisa),
      unitCost: paisaToTk(l.unit_cost_paisa),
      lineTotal: paisaToTk(l.line_total_paisa),
      serialNumber: l.serial_number,
      ...(tileSnapshot ? { tileSnapshot } : {}),
    });
    linesBySale.set(l.sale_sequence, arr);
  }

  return (salesRows as readonly FullTxRow[]).map((r) => {
    let payments = [];
    try { payments = JSON.parse(r.payments_json || '[]'); } catch { payments = []; }
    const deliveryInfo = deliveryInfoMap.get(String(r.invoice_id || '')) || null;
    return {
      invoiceId: r.invoice_id,
      date: r.sale_date,
      customerId: r.customer_id,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      customerAddress: r.customer_address,
      subtotal: paisaToTk(r.subtotal_paisa),
      discount: paisaToTk(r.discount_paisa),
      total: paisaToTk(r.total_paisa),
      paid: paisaToTk(r.paid_paisa),
      due: paisaToTk(r.due_paisa),
      cogs: paisaToTk(r.cogs_paisa),
      paymentMethod: r.payment_method,
      payments,
      notes: r.notes_text,
      originMode: r.origin_mode,
      status: r.status,
      ...(deliveryInfo ? { deliveryInfo } : {}),
      items: linesBySale.get(r.sequence) || [],
    };
  });
}

/** Reads V2 Purchases with nested line items for HisabIQ UI Purchases History. */
export async function readOwnerFullPurchasesV2(db: D1DatabaseLike, { limit = 200, includeVoided = false }: { readonly limit?: number; readonly includeVoided?: boolean } = {}) {
  if (!(await hasTable(db, 'owner_v2_purchases'))) return [];
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 ? limit : 200;
  const res = includeVoided
    ? await db.prepare(`
        SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name, supplier_bill_ref,
               subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
               payment_method, payments_json, notes_text, status, created_at_ms
        FROM owner_v2_purchases ORDER BY purchase_date DESC, sequence DESC LIMIT ?
      `).bind(safeLimit).all()
    : await db.prepare(`
        SELECT sequence, purchase_id, purchase_date, supplier_id, supplier_name, supplier_bill_ref,
               subtotal_paisa, discount_paisa, total_paisa, paid_paisa, due_paisa,
               payment_method, payments_json, notes_text, status, created_at_ms
        FROM owner_v2_purchases WHERE status = 'Posted' ORDER BY purchase_date DESC, sequence DESC LIMIT ?
      `).bind(safeLimit).all();

  const rows = res?.results || [];
  if (rows.length === 0) return [];

  const linesRes = await db.prepare(`
    SELECT purchase_sequence, line_number, product_id, product_name, unit_name,
           quantity_micro, unit_cost_paisa, unit_sell_paisa, line_total_paisa
    FROM owner_v2_purchase_lines
    ORDER BY purchase_sequence DESC, line_number ASC LIMIT 2000
  `).all();

  const linesByPur = new Map();
  for (const l of linesRes?.results || []) {
    const arr = linesByPur.get(l.purchase_sequence) || [];
    arr.push({
      productId: l.product_id,
      name: l.product_name,
      unit: l.unit_name,
      qty: Number(l.quantity_micro) / 1_000_000,
      unitCost: paisaToTk(l.unit_cost_paisa),
      sellingPrice: paisaToTk(l.unit_sell_paisa),
      lineTotal: paisaToTk(l.line_total_paisa),
    });
    linesByPur.set(l.purchase_sequence, arr);
  }

  return (rows as readonly FullTxRow[]).map((r) => {
    let payments = [];
    try { payments = JSON.parse(r.payments_json || '[]'); } catch { payments = []; }
    return {
      purchaseId: r.purchase_id,
      date: r.purchase_date,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
      supplierBillRef: r.supplier_bill_ref,
      subtotal: paisaToTk(r.subtotal_paisa),
      discount: paisaToTk(r.discount_paisa),
      total: paisaToTk(r.total_paisa),
      paid: paisaToTk(r.paid_paisa),
      due: paisaToTk(r.due_paisa),
      paymentMethod: r.payment_method,
      payments,
      notes: r.notes_text,
      status: r.status,
      items: linesByPur.get(r.sequence) || [],
    };
  });
}

/** Reads V2 Multi-Method Supplier Payments. */
export async function readOwnerSupplierPaymentsV2(db: D1DatabaseLike, { limit = 200 }: { readonly limit?: number } = {}) {
  if (!(await hasTable(db, 'owner_v2_supplier_payments'))) return [];
  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 ? limit : 200;
  const res = await db.prepare(`
    SELECT payment_id, supplier_id, supplier_name, paid_date, amount_paisa, discount_paisa,
           payment_method, bank_account_id, payments_json, reference_text, notes_text, status, created_at_ms
    FROM owner_v2_supplier_payments
    WHERE status = 'Posted'
    ORDER BY paid_date DESC, sequence DESC LIMIT ?
  `).bind(safeLimit).all();

  return ((res?.results || []) as readonly FullTxRow[]).map((r) => {
    let payments = [];
    try { payments = JSON.parse(r.payments_json || '[]'); } catch { payments = []; }
    return {
      paymentId: r.payment_id,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
      date: r.paid_date,
      amount: paisaToTk(r.amount_paisa),
      discount: paisaToTk(r.discount_paisa),
      paymentMethod: r.payment_method,
      bankAccountId: r.bank_account_id,
      payments,
      reference: r.reference_text,
      notes: r.notes_text,
      status: r.status,
    };
  });
}
