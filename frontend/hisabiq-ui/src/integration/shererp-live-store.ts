/**
 * SherERP_Cloud Live Store Hydrator & Persistence Layer for exact HisabIQ_ui.
 *
 * Pure data-layer bridge — ZERO UI components, ZERO layout modifications.
 * Hydrates HisabIQ_ui's exact `src/data/*` stores from live `/api/owner/*`
 * Cloudflare D1 endpoints (with IndexedDB offline cache and 401 fail-closed),
 * clears hardcoded sample fixtures, and persists mutations back to `/api/owner/*`.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';
import type { SherErpOfflineSyncEngine } from './shererp-offline-sync.ts';
import {
  notifyLiveBundlePersisted,
  type LiveBundlePersistedInput,
} from './local-sqlite-live-bridge.ts';
import {
  cashflow,
  duesToCollect,
  metrics as dashboardMetrics,
  notifications as dashboardNotifications,
  salesTrend,
} from '../data/dashboard.ts';
import { productCategories, products as seedProducts } from '../data/products.ts';
import { stockLots, stockMovements } from '../data/productInventory.ts';
import { productOffers } from '../data/productOffers.ts';
import { ledgerEntries, parties as seedParties } from '../data/parties.ts';
import { sanitizePartyPhotoDataUrl } from '../utils/partyPhotoUpload.ts';
import {
  customerCredits,
  recentSales,
  salesDrafts,
  salesInvoices,
  salesReturns,
  saleTemplates,
  type SalesDraft,
} from '../data/sales.ts';
import {
  expenseCategories,
  expenses as seedExpenses,
  purchases as seedPurchases,
} from '../data/purchases.ts';
import {
  accountTransfers,
  cashSessions,
  financeAccounts,
  financePeople,
  financeTransactions,
  relationshipSummary,
  type AccountTransfer,
  type FinanceAccount,
  type FinancePerson,
} from '../data/financeAccounts.ts';
import {
  CASH_DRAWER_ID,
  getMoneyAccountsSnapshot,
  hydrateMoneyAccounts,
  invalidateSherErpDomains,
  registerSherErpDomainRefresher,
  toD1MoneyAccountType,
  updateCashDrawerBalance,
  type MoneyAccount,
  type SherErpInvalidationDomain,
} from '../data/moneyAccountsStore.ts';
import {
  buildUnifiedExpenseVoucherPayload,
  normalizeMultiLegPaymentPayload,
  type ExpenseVoucherInput,
  type MultiLegPaymentInput,
} from '../utils/wave2WorkflowHelpers.ts';
import {
  aging,
  daybook as financeDaybook,
  expenseBreakdown,
  monthlyProfit,
  profitSummary,
} from '../data/finance.ts';
import { daybookTransactions } from '../data/daybook.ts';
import { cheques, type ChequeDirection, type ChequeRecord, type ChequeStatus } from '../data/cheques.ts';
import { hydrateInstallmentStore } from '../data/installmentPreviewStore.ts';
import { mapServerInstallmentAgreement } from '../utils/installmentLiveAdapter.ts';
import {
  hydrateQuotationsStore,
  markQuotationConverted,
  setQuotationWriteHook,
  type Quotation,
  type QuoteStatus,
} from '../quotations/quotePreviewStore.ts';
import type { ProductTileSpec, TileLineSnapshot, TileStockProjection } from '../utils/tileMath.ts';
import type { InvoiceDesignSettings } from '../settings/magic/invoice/invoiceState.ts';
import {
  normalizeEnabledPaymentMethods,
  sanitizeSettingsForLiveSave,
  type CanonicalPaymentMethod,
} from '../settings/transactionSettings.ts';
import { warrantyCases } from '../data/warranty.ts';
import { accountingSources } from '../data/accounting.ts';
import { auditSourceRecords } from '../data/auditLedger.ts';
import { recoveryStore } from '../recovery/store.ts';
import type { RecoveryRecord } from '../recovery/model.ts';
import type { AuditSourceRecord } from '../types/audit.ts';
import type { PartySourceRecord } from '../types/partyLedger.ts';
import type { CashSession } from '../finance/cashSession.ts';
import {
  hydrateProductImportStore,
  updateStockLotInStore,
  replaceProductPreviewId,
  setProductImportWriteHook,
  setProductWriteHook,
} from '../data/productImportPreviewStore.ts';
import {
  hydratePurchaseDraftsStore,
  setPurchaseDraftWriteHook,
  type PurchaseDraft,
} from '../data/purchaseDraftsPreviewStore.ts';
import {
  getPartyPreviewSnapshot,
  hydratePartyStore,
  replacePartyPreviewId,
  setPartyWriteHook,
  type PartyPreviewCommand,
} from '../data/partyPreviewStore.ts';
import {
  hydrateSalesStore,
  setSalesWriteHook,
} from '../data/salesPreviewStore.ts';
import {
  getFinancePreviewSnapshot,
  hydrateFinanceStore,
  replaceFinancePreviewId,
  restoreFinancePreviewKey,
  setFinanceWriteHook,
  updateFinancePreview,
} from '../data/financePreviewStore.ts';
import {
  hydrateExpenseStore,
  setExpenseWriteHook,
} from '../data/expensePreviewStore.ts';
import { hydrateVendorInventory, setVendorWriteHook } from '../vendor/vendorPreviewStore.ts';
import type { VendorPreviewCommand } from '../vendor/vendorTypes.ts';
import {
  hydratePurchasesStore,
  hydratePurchaseReturnsStore,
  replacePreviewPurchaseEventId,
  setPurchaseMutateHook,
  setPurchaseWriteHook,
  type HydratedPurchaseReturnRow,
} from '../data/erpDemoStore.ts';
import type {
  Expense,
  Party,
  PartyRole,
  PaymentMethod,
  Product,
  Purchase,
  Sale,
  SalesInvoice,
  SalesReturn,
  StockLot,
  WarrantyCase,
  WarrantyRoute,
  WarrantyStatus,
} from '../types/erp.ts';
import type { UnifiedTransaction } from '../types/transactions.ts';

export const LIVE_SNAPSHOT_KEY = 'shererp_exact_ui_live_bundle';

export interface SherErpHydratedUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly roleId: string;
  readonly roleName: string;
  readonly disabled: boolean;
}

export interface SherErpHydratedRole {
  readonly id: string;
  readonly name: string;
  readonly status: 'Active' | 'Inactive';
  readonly permissions: Record<string, unknown>;
  readonly userCount: number;
}

export interface SherErpHydratedTrustedDevice {
  readonly deviceId: string;
  readonly deviceLabel: string;
  readonly mobileKey: string;
  readonly createdAtMs: number;
  readonly lastUsedAtMs: number;
  readonly expiresAtMs: number;
  readonly status: string;
}

export interface SherErpHydratedAuditEvent {
  readonly id: string;
  readonly source: string;
  readonly action: string;
  readonly actor: string;
  readonly reference: string;
  readonly summary: string;
  readonly createdAtMs: number;
  readonly before?: string;
  readonly after?: string;
  readonly device?: string;
}

export interface SherErpHydratedBusinessProfile {
  readonly version: 1;
  readonly businessCategory: string;
  readonly products: {
    readonly defaultUnit: string;
    readonly allocation: 'FIFO' | 'FEFO';
    readonly serial: 'Off' | 'Optional' | 'Required';
    readonly warranty: boolean;
    readonly warrantyMonths: number;
    readonly expiry: boolean;
    readonly expiryDays: number;
    readonly tileByDefault: boolean;
  };
}

const hydratedPartyPhotosById = new Map<string, string>();

export interface SherErpHydratedSettings {
  readonly shopName: string;
  readonly shopNameBn: string;
  readonly businessCategory?: string;
  readonly businessProfile?: SherErpHydratedBusinessProfile;
  readonly phone: string;
  readonly phone2?: string;
  readonly email?: string;
  readonly shopDescription?: string;
  readonly address: string;
  readonly ownerName: string;
  readonly currencySymbol?: string;
  readonly currencyCode?: string;
  readonly timezone?: string;
  readonly taxPercent?: number;
  readonly defaultDiscount?: number;
  readonly posShowPurchasePrice?: boolean;
  readonly autoSaveCustomers?: boolean;
  readonly enableInstallments?: boolean;
  readonly enableLocalDelivery?: boolean;
  readonly enableCourierBookingMemo?: boolean;
  readonly enableDeliveryAddressNote?: boolean;
  readonly lowStockThreshold?: number;
  readonly lotSellingPriceMode?: 'master_price' | 'per_lot_price' | 'latest_lot_price';
  readonly enablePurchaseExtraCosts?: boolean;
  readonly showPurchaseLotSellingPrice?: boolean;
  readonly enablePurchaseChequeAdvance?: boolean;
  readonly showMultiRoleBalanceOnReceipts?: boolean;
  readonly defaultBankAccount?: string;
  readonly defaultBankId?: string;
  readonly defaultMobileId?: string;
  readonly enabledPaymentMethods?: readonly CanonicalPaymentMethod[];
  readonly defaultMfsFeePercent?: number;
  readonly backdateDays?: number;
  readonly requireCustomerForDue?: boolean;
  readonly dayBookEditableDays?: number;
  readonly requireCashSession?: boolean;
  readonly invoiceTemplate: string;
  readonly invoicePaper: 'A4' | '80 mm' | '58 mm' | 'Business Pad';
  readonly invoiceLanguage?: 'English' | 'English + Bangla' | 'Bangla';
  readonly invoiceProfileRevision?: string | null;
  readonly invoiceProfileChecks?: Record<string, boolean>;
  readonly invoiceStudioDesign?: InvoiceDesignSettings;
  readonly premiumInvoiceUnlocked?: boolean;
  readonly partyPhotosUnlocked?: boolean;
  readonly multiRoleReceiptBalanceUnlocked?: boolean;
  readonly premiumInvoiceExpiresAtMs?: number | null;
  readonly invoiceFooter: string;
  readonly invoiceTitle?: string;
  readonly invoiceTerms?: string;
  readonly invoicePaymentTermsText?: string;
  readonly invoiceShowBismillah?: boolean;
  readonly invoiceShowSignature?: boolean;
  readonly invoiceProprietorName?: string;
  readonly invoiceLogo: string;
  readonly showBangla: boolean;
  readonly users: readonly SherErpHydratedUser[];
  readonly roles: readonly SherErpHydratedRole[];
}

export interface HydrateSherErpOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
  readonly syncEngine?: SherErpOfflineSyncEngine | null;
  readonly shopId?: string;
  readonly businessName?: string;
  readonly displayName?: string;
  readonly isStaffSession?: boolean;
  /** Fired as soon as Phase 1 (critical 6 endpoints) completes so UI unblocks early on cold loads. */
  readonly onCriticalReady?: (result: HydrateSherErpResult) => void;
  /** Optional shadow-read mirror hook (defaults to `notifyLiveBundlePersisted`, default-OFF). */
  readonly onShadowMirror?: (input: LiveBundlePersistedInput) => unknown;
}

export interface HydrateSherErpResult {
  readonly status: 'ok' | 'unauthorized';
  readonly source: 'live' | 'offline-cache';
  readonly settings: SherErpHydratedSettings;
}

export interface SherErpHydratedExpenseCategory {
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

export interface SherErpHydratedExpensePayee {
  readonly id: string;
  readonly name: string;
  readonly phone: string;
  readonly active: boolean;
}

export interface SherErpHydratedUnpricedLot {
  readonly lotId: string;
  readonly productId: string;
  readonly productName: string;
  readonly receivedQty: number;
  readonly remainingQty: number;
  readonly purchaseId: string;
  readonly date: string;
}

let hydratedSettings: SherErpHydratedSettings | null = null;
let hydratedCashSession: CashSession | null = null;
let hydratedTrustedDevices: SherErpHydratedTrustedDevice[] = [];
let hydratedAuditEvents: SherErpHydratedAuditEvent[] = [];
let hydratedUnpricedLots: SherErpHydratedUnpricedLot[] = [];
let hydratedExpenseCategories: SherErpHydratedExpenseCategory[] = [];
let hydratedExpensePayees: SherErpHydratedExpensePayee[] = [];
let hydratedNextCashOpening: number | null = null;
let activeSyncEngine: SherErpOfflineSyncEngine | null = null;
let activeFetchImpl: typeof fetch | null = null;
let activeIsOnline: () => boolean = () =>
  typeof navigator === 'undefined' ? true : navigator.onLine !== false;
let liveModeActive = false;
let lastHydratedBundle: RawBundle | null = null;
let lastHydratedBusiness = 'My Business';
let lastHydratedOwner = 'Owner';
const settingsSubscribers = new Set<(settings: SherErpHydratedSettings | null) => void>();
const cashSessionSubscribers = new Set<(session: CashSession | null) => void>();

function notifySettingsSubscribers(): void {
  for (const fn of settingsSubscribers) {
    try { fn(hydratedSettings); } catch { /* isolate listener */ }
  }
}

function notifyCashSessionSubscribers(): void {
  for (const fn of cashSessionSubscribers) {
    try { fn(hydratedCashSession); } catch { /* isolate listener */ }
  }
}

export function subscribeSherErpCashSession(
  listener: (session: CashSession | null) => void,
): () => void {
  cashSessionSubscribers.add(listener);
  return () => { cashSessionSubscribers.delete(listener); };
}

export function subscribeSherErpSettings(
  listener: (settings: SherErpHydratedSettings | null) => void,
): () => void {
  settingsSubscribers.add(listener);
  return () => { settingsSubscribers.delete(listener); };
}

export function getHydratedSherErpSettings(): SherErpHydratedSettings | null {
  return hydratedSettings;
}

export function getHydratedSherErpAuditEvents(): readonly SherErpHydratedAuditEvent[] {
  return hydratedAuditEvents;
}

export function getSherErpOfflineSyncEngine(): SherErpOfflineSyncEngine | null {
  return activeSyncEngine;
}

export async function fetchSherErpAuditLedger(opts?: {
  sourceFilter?: string;
  limit?: number;
}): Promise<SherErpApiResult<SherErpHydratedAuditEvent[]>> {
  const res = opts
    ? await sendOwnerJsonRequest<unknown>('/api/owner/audit/list', {
        sourceFilter: opts.sourceFilter || 'ALL',
        limit: opts.limit ?? 150,
      })
    : await (async (): Promise<SherErpApiResult<unknown>> => {
        try {
          const r = await fetch('/api/owner/audit/ledger', {
            method: 'GET',
            credentials: 'same-origin',
            headers: { Accept: 'application/json' },
          });
          const body = await r.json().catch(() => null) as Record<string, unknown> | null;
          if (!r.ok || body?.success === false) {
            return { ok: false, status: r.status, message: asString(body?.message) || 'Audit ledger unavailable.' };
          }
          return { ok: true, status: r.status, data: body?.data ?? body };
        } catch (err) {
          return { ok: false, status: 0, message: err instanceof Error ? err.message : 'Network error' };
        }
      })();

  if (!res.ok) return { ok: false, status: res.status, message: res.message };
  const rawObj = asRecord(res.data);
  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(rawObj?.events)
      ? rawObj.events
      : Array.isArray(rawObj?.rows)
        ? rawObj.rows
        : Array.isArray(rawObj?.entries)
          ? rawObj.entries
          : [];
  const mapped: SherErpHydratedAuditEvent[] = rawList
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.id);
      if (!id) return null;
      return {
        id,
        source: asString(r.source) || 'SYSTEM',
        action: asString(r.action) || 'EVENT',
        actor: asString(r.actor) || hydratedSettings?.ownerName || 'Owner',
        reference: asString(r.reference) || id,
        summary: asString(r.summary) || `${asString(r.source)} · ${asString(r.action)}`,
        createdAtMs: num(r.createdAtMs ?? r.created_at_ms, Date.now()),
        before: asString(r.before) || undefined,
        after: asString(r.after) || undefined,
        device: asString(r.device) || undefined,
      } as SherErpHydratedAuditEvent;
    })
    .filter((x): x is SherErpHydratedAuditEvent => x !== null);
  hydratedAuditEvents = mapped;
  return { ok: true, status: res.status, data: mapped };
}

export function getHydratedSherErpTrustedDevices(): readonly SherErpHydratedTrustedDevice[] {
  return hydratedTrustedDevices;
}

export function getHydratedSherErpUnpricedLots(): readonly SherErpHydratedUnpricedLot[] {
  return hydratedUnpricedLots;
}

export function getHydratedSherErpExpenseSettings(): {
  readonly categories: readonly SherErpHydratedExpenseCategory[];
  readonly payees: readonly SherErpHydratedExpensePayee[];
} {
  return { categories: hydratedExpenseCategories, payees: hydratedExpensePayees };
}

export function getHydratedSherErpNextCashOpening(): number | null {
  return hydratedNextCashOpening;
}

export function getHydratedSherErpCashSession(): CashSession | null {
  return hydratedCashSession;
}

export function persistSherErpCashSessionStart(
  operationId: string,
  openingCash: number,
  notes: string,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/cash-session/start', {
    operationId,
    openingCash,
    notes: notes.trim(),
  });
}

export function persistSherErpCashSessionClose(
  operationId: string,
  countedCash: number,
  notes: string,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/cash-session/close', {
    operationId,
    countedCash,
    notes: notes.trim(),
  });
}

export function isSherErpLiveModeActive(): boolean {
  return liveModeActive;
}

function replaceArray<T>(target: T[], next: readonly T[]): void {
  target.splice(0, target.length, ...next);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDisplayDate(raw: unknown): string {
  const s = asString(raw);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) {
    const monthIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
    return `${m[3]} ${MONTHS_SHORT[monthIdx]} ${m[1]}`;
  }
  if (s) return s;
  const now = new Date();
  return `${String(now.getDate()).padStart(2, '0')} ${MONTHS_SHORT[now.getMonth()]} ${now.getFullYear()}`;
}

function toIso(raw: unknown): string {
  const s = asString(raw);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

function mapPaymentMethod(raw: unknown): PaymentMethod {
  const s = asString(raw).toLowerCase();
  if (s.includes('bkash')) return 'bKash';
  if (s.includes('nagad')) return 'Nagad';
  if (s.includes('bank')) return 'Bank';
  if (s.includes('card')) return 'Card';
  if (s.includes('mfs') || s.includes('mobile')) return 'Mobile Banking';
  if (s.includes('credit') || s.includes('due')) return 'Customer Credit';
  return 'Cash';
}

const AVATAR_COLORS = ['#0D7C74', '#22364F', '#B45309', '#3A4D66', '#0A625C', '#14998F', '#5A6B80'];
function pickColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

function extractArray(raw: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  const outer = asRecord(raw);
  if (!outer) return [];
  for (const k of keys) {
    if (Array.isArray(outer[k])) return outer[k] as unknown[];
  }
  const data = asRecord(outer.data);
  if (Array.isArray(outer.data)) return outer.data as unknown[];
  if (data) {
    for (const k of keys) {
      if (Array.isArray(data[k])) return data[k] as unknown[];
    }
  }
  return [];
}

interface RawBundle {
  dashboard: Record<string, unknown>;
  catalog: unknown[];
  lots: unknown[];
  parties: unknown[];
  vendors: unknown[];
  sales: unknown[];
  drafts: unknown[];
  returns: unknown[];
  purchases: unknown[];
  purchaseDrafts: unknown[];
  purchaseReturns: unknown[];
  bankAccounts: unknown[];
  bankTransfers: unknown[];
  finance: Record<string, unknown>;
  expenses: Record<string, unknown>;
  settings: Record<string, unknown>;
  invoiceDesign: Record<string, unknown>;
  cashSession: Record<string, unknown>;
  users: unknown[];
  roles: unknown[];
  warrantyCases: unknown[];
  warrantySerials: unknown[];
  auditEvents: unknown[];
  recycleBin: unknown[];
  alerts: unknown[];
  trustedDevices: unknown[];
  stockHistory?: unknown[];
  unpricedLots?: unknown[];
  expenseSettings?: Record<string, unknown>;
  expensePayees?: unknown[];
  nextCashOpening?: Record<string, unknown>;
  quotations?: unknown[];
  cheques?: unknown[];
}

const EMPTY_BUNDLE: RawBundle = {
  dashboard: {},
  catalog: [],
  lots: [],
  parties: [],
  vendors: [],
  sales: [],
  drafts: [],
  returns: [],
  purchases: [],
  purchaseDrafts: [],
  purchaseReturns: [],
  bankAccounts: [],
  bankTransfers: [],
  finance: {},
  expenses: {},
  settings: {},
  invoiceDesign: {},
  cashSession: {},
  users: [],
  roles: [],
  warrantyCases: [],
  warrantySerials: [],
  auditEvents: [],
  recycleBin: [],
  alerts: [],
  trustedDevices: [],
  stockHistory: [],
  unpricedLots: [],
  expenseSettings: {},
  expensePayees: [],
  nextCashOpening: {},
  quotations: [],
  cheques: [],
};

function mapStockMovementRecord(entry: unknown, fallbackIndex: number): StockMovement | null {
  const r = asRecord(entry);
  if (!r) return null;
  const productId = asString(r.productId ?? r.product_id);
  if (!productId) return null;
  const rawType = asString(r.type ?? r.movementType ?? r.movement_type).toLowerCase();
  const type: StockMovement['type'] =
    rawType.includes('return') ? 'Return'
      : rawType.includes('sale') ? 'Sale'
        : rawType.includes('purchase') ? 'Purchase'
          : rawType.includes('open') ? 'Opening'
            : 'Adjustment';
  const rawMovUnitCost = r.unitCost ?? r.unit_cost;
  const parsedMovUnitCost =
    rawMovUnitCost !== undefined && rawMovUnitCost !== null && rawMovUnitCost !== ''
      ? num(rawMovUnitCost, NaN)
      : NaN;
  const createdAtMs = num(r.createdAtMs ?? r.created_at_ms, 0) || undefined;
  return {
    id: asString(r.movementId ?? r.id ?? r.referenceId) || `mov-${productId}-${fallbackIndex}`,
    productId,
    date: toIso(r.date ?? r.createdAt ?? r.created_at),
    type,
    quantity: num(r.qtyDelta ?? r.qty_delta ?? r.delta ?? r.quantity ?? r.qty, 0),
    balance: num(r.balanceAfter ?? r.balance_after ?? r.balance ?? r.afterStock ?? r.runningBalance, 0),
    reference: asString(r.reference ?? r.referenceId) || undefined,
    lotId: asString(r.lotId ?? r.lot_id) || undefined,
    unitCost: Number.isFinite(parsedMovUnitCost) && parsedMovUnitCost >= 0 ? parsedMovUnitCost : undefined,
    note: asString(r.note ?? r.reason) || undefined,
    createdAtMs,
  };
}

function applyLiveBundle(
  bundle: RawBundle,
  fallbackBusiness: string,
  fallbackOwner: string,
  options: { readonly preserveSessionSources?: boolean } = {},
): SherErpHydratedSettings {
  lastHydratedBundle = bundle;
  lastHydratedBusiness = fallbackBusiness;
  lastHydratedOwner = fallbackOwner;
  // 1. Products & Stock Lots
  const mappedProducts: Product[] = [];
  const catSet = new Set<string>(['All']);
  for (const entry of bundle.catalog) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.productId ?? r.product_id ?? r.id);
    const name = asString(r.name ?? r.productName);
    if (!id || !name) continue;
    const category = asString(r.category ?? r.categoryName) || 'General';
    catSet.add(category);
    const active = asString(r.status).toUpperCase() !== 'INACTIVE' && asString(r.status).toUpperCase() !== 'ARCHIVED';
    const createdAtMs = num(r.createdAtMs ?? r.created_at_ms, 0) || undefined;
    const createdAt = asString(r.createdAt ?? r.created_at) || (createdAtMs ? new Date(createdAtMs).toISOString() : undefined);
    mappedProducts.push({
      id,
      name,
      nameBn: asString(r.nameBn ?? r.name_bn) || undefined,
      sku: asString(r.sku) || id,
      category,
      brand: asString(r.brand ?? r.brandName) || undefined,
      unit: asString(r.unit ?? r.baseUnitName) || 'Pcs',
      stock: num(r.stock ?? r.currentStock ?? r.stockQty, 0),
      minStock: num(r.minStock ?? r.minStockQty, 0),
      sellPrice: num(r.listedPrice ?? r.sellPrice ?? r.sellingPrice, 0),
      purchasePrice: num(r.savedPurchasePrice ?? r.purchasePrice ?? r.costPrice, 0),
      tileSpec: r.tileSpec && typeof r.tileSpec === 'object' ? (r.tileSpec as ProductTileSpec) : undefined,
      tileStock: r.tileStock && typeof r.tileStock === 'object' ? (r.tileStock as TileStockProjection) : undefined,
      createdAt,
      createdAtMs,
      active,
    });
  }

  const mappedLots: StockLot[] = [];
  for (const entry of bundle.lots) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.lotId ?? r.lot_id ?? r.id);
    const productId = asString(r.productId ?? r.product_id);
    if (!id || !productId) continue;
    const purchaseId = asString(r.purchaseId ?? r.purchase_id) || undefined;
    const rawLotSell = r.unitSell ?? r.unit_sell ?? r.sellPrice ?? r.sellingPrice;
    const parsedLotSell = rawLotSell !== undefined && rawLotSell !== null && rawLotSell !== ''
      ? num(rawLotSell, 0)
      : 0;
    mappedLots.push({
      id,
      productId,
      label: purchaseId || id,
      receivedAt: formatDisplayDate(r.purchasedOn ?? r.purchased_on ?? r.date),
      quantity: num(r.receivedQty ?? r.received_qty, 0),
      available: num(r.remainingQty ?? r.remaining_qty, 0),
      unitCost: num(r.unitCost ?? r.unit_cost, 0),
      sellingPrice: parsedLotSell > 0 ? parsedLotSell : undefined,
      source: purchaseId ? 'Purchase' : 'Opening',
      reference: purchaseId,
    });
  }

  const mappedMovements: StockMovement[] = [];
  for (const entry of bundle.stockHistory || []) {
    const mapped = mapStockMovementRecord(entry, mappedMovements.length);
    if (mapped) mappedMovements.push(mapped);
  }

  const mappedUnpriced: SherErpHydratedUnpricedLot[] = [];
  for (const entry of bundle.unpricedLots || []) {
    const r = asRecord(entry);
    if (!r) continue;
    const lotId = asString(r.lotId ?? r.lot_id ?? r.id);
    const productId = asString(r.productId ?? r.product_id);
    if (!lotId || !productId) continue;
    mappedUnpriced.push({
      lotId,
      productId,
      productName: asString(r.productName ?? r.name) || productId,
      receivedQty: num(r.receivedQty ?? r.received_qty, 0),
      remainingQty: num(r.remainingQty ?? r.remaining_qty, 0),
      purchaseId: asString(r.purchaseId ?? r.purchase_id),
      date: toIso(r.purchasedOn ?? r.purchased_on ?? r.date),
    });
  }
  hydratedUnpricedLots = mappedUnpriced;

  const expSettingsObj = asRecord(bundle.expenseSettings) ?? {};
  const rawExpCats = Array.isArray(expSettingsObj.categories) ? expSettingsObj.categories : [];
  hydratedExpenseCategories = rawExpCats
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.categoryId ?? r.id);
      const name = asString(r.name ?? r.categoryName);
      if (!id || !name) return null;
      return { id, name, active: asString(r.status).toLowerCase() !== 'inactive' };
    })
    .filter((x): x is SherErpHydratedExpenseCategory => x !== null);
  hydratedExpensePayees = (bundle.expensePayees || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.payeeId ?? r.id);
      const name = asString(r.name ?? r.payeeName);
      if (!id || !name) return null;
      return { id, name, phone: asString(r.phone), active: asString(r.status).toLowerCase() !== 'inactive' };
    })
    .filter((x): x is SherErpHydratedExpensePayee => x !== null);

  const nextOpeningObj = asRecord(bundle.nextCashOpening) ?? {};
  hydratedNextCashOpening =
    nextOpeningObj.suggestedOpening !== undefined
      ? num(nextOpeningObj.suggestedOpening, 0)
      : nextOpeningObj.suggestedOpeningPaisa !== undefined
        ? num(nextOpeningObj.suggestedOpeningPaisa, 0) / 100
        : null;

  replaceArray(productCategories, Array.from(catSet));
  replaceArray(seedProducts, mappedProducts);
  replaceArray(stockLots, mappedLots);
  replaceArray(stockMovements, mappedMovements);
  replaceArray(productOffers, []);
  hydrateProductImportStore(mappedProducts, mappedLots, mappedMovements);
  hydrateVendorInventory(
    Object.fromEntries(mappedProducts.map(p => [p.id, Math.max(0, p.stock)])),
  );

  // 2. Parties (multi-role, non-netting summary preserved)
  const VALID_ROLES = new Set<PartyRole>(['Customer', 'Supplier', 'Vendor', 'Lender', 'Borrower', 'Payee', 'Owner']);
  const mappedParties: Party[] = [];
  let receivablePartiesCount = 0;
  let payablePartiesCount = 0;
  const dueRows: Array<{ partyId: string; name: string; amount: number; overdueDays: number }> = [];
  const mappedPartySources: PartySourceRecord[] = [];
  let partySourceSeq = 1;
  const openingDateFallback = new Date().toISOString().slice(0, 10);

  for (const entry of bundle.parties) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.partyId ?? r.party_id ?? r.id);
    const name = asString(r.displayName ?? r.name);
    if (!id || !name) continue;
    const rawRoles = Array.isArray(r.roles) ? r.roles.map(x => asString(x)) : [];
    const roles: PartyRole[] = [];
    for (const rr of rawRoles) {
      const cap = (rr.charAt(0).toUpperCase() + rr.slice(1).toLowerCase()) as PartyRole;
      if (VALID_ROLES.has(cap) && !roles.includes(cap)) roles.push(cap);
    }
    if (roles.length === 0) roles.push('Customer');

    let customerRec = 0;
    let supplierPay = 0;
    let netDisplay = 0;
    if (Array.isArray(r.roleBalances)) {
      for (const rb of r.roleBalances) {
        const b = asRecord(rb);
        if (!b) continue;
        const roleRaw = asString(b.role);
        const roleLower = roleRaw.toLowerCase();
        const roleCap = (roleRaw.charAt(0).toUpperCase() + roleRaw.slice(1).toLowerCase()) as PartyRole;
        const recTk = num(b.receivablePaisa ?? b.receivable_paisa, 0) / 100;
        const payTk = num(b.payablePaisa ?? b.payable_paisa, 0) / 100;
        if (roleLower === 'customer') customerRec += recTk;
        if (roleLower === 'supplier') supplierPay += payTk;
        netDisplay += recTk - payTk;
        if (VALID_ROLES.has(roleCap) && (recTk > 0 || payTk > 0)) {
          const debit = recTk > 0 ? Math.round(recTk * 100) / 100 : 0;
          const credit = payTk > 0 ? Math.round(payTk * 100) / 100 : 0;
          mappedPartySources.push({
            id: `party-opening:${id}:${roleCap}`,
            partyId: id,
            relationship: roleCap,
            kind: 'opening',
            date: toIso(b.asOfDate ?? b.as_of_date ?? r.createdAt ?? r.updatedAt) || openingDateFallback,
            sequence: partySourceSeq++,
            reference: `OPEN-${roleCap.toUpperCase()}`,
            description: 'Opening balance · প্রারম্ভিক জের',
            debit,
            credit,
            amountPaid: 0,
            paymentSplits: [],
            provenance: 'server-verified',
            status: 'Active',
          });
        }
      }
    }
    if (customerRec > 0) {
      receivablePartiesCount += 1;
      dueRows.push({ partyId: id, name, amount: customerRec, overdueDays: 0 });
    }
    if (supplierPay > 0) payablePartiesCount += 1;

    const photoDataUrl = sanitizePartyPhotoDataUrl(asString(r.photoDataUrl ?? r.photo_data_url));
    hydratedPartyPhotosById.set(id, photoDataUrl);
    const rawSourceIds = asRecord(r.sourceIds ?? r.source_ids) ?? {};
    const sourceIds: Partial<Record<PartyRole, string>> = {};
    for (const [k, v] of Object.entries(rawSourceIds)) {
      const roleCap = (k.charAt(0).toUpperCase() + k.slice(1).toLowerCase()) as PartyRole;
      const sval = asString(v);
      if (VALID_ROLES.has(roleCap) && sval) sourceIds[roleCap] = sval;
    }
    const roleBalancesMap: Partial<Record<PartyRole, number>> = {};
    if (Array.isArray(r.roleBalances)) {
      for (const rb of r.roleBalances) {
        const b = asRecord(rb);
        if (!b) continue;
        const roleRaw = asString(b.role);
        const roleCap = (roleRaw.charAt(0).toUpperCase() + roleRaw.slice(1).toLowerCase()) as PartyRole;
        if (!VALID_ROLES.has(roleCap)) continue;
        const recTk = num(b.receivablePaisa ?? b.receivable_paisa, 0) / 100;
        const payTk = num(b.payablePaisa ?? b.payable_paisa, 0) / 100;
        roleBalancesMap[roleCap] = Math.round((recTk - payTk) * 100) / 100;
      }
    }
    mappedParties.push({
      id,
      name,
      nameBn: asString(r.nameBn ?? r.name_bn) || undefined,
      roles,
      phone: asString(r.phone),
      area: asString(r.address ?? r.area),
      balance: Math.round(netDisplay * 100) / 100,
      lastActivity: asString(r.updatedAt) ? formatDisplayDate(r.updatedAt) : 'Active',
      avatarColor: pickColor(id + name),
      image: photoDataUrl || undefined,
      status: asString(r.status).toUpperCase() === 'INACTIVE' ? 'Inactive' : 'Active',
      ...(Object.keys(sourceIds).length > 0 ? { sourceIds } : {}),
      ...(Object.keys(roleBalancesMap).length > 0 ? { roleBalances: roleBalancesMap } : {}),
    });
  }

  // Merge /api/owner/vendors into parties if not already listed
  const partyById = new Map(mappedParties.map(p => [p.id, p]));
  for (const entry of bundle.vendors || []) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.vendorId ?? r.partyId ?? r.id);
    const name = asString(r.displayName ?? r.name);
    if (!id || !name) continue;
    const existing = partyById.get(id);
    if (existing) {
      if (!existing.roles.includes('Vendor')) existing.roles.push('Vendor');
    } else {
      const created: Party = {
        id,
        name,
        phone: asString(r.phone),
        area: asString(r.address ?? r.area),
        roles: ['Vendor'],
        balance: -Math.abs(num(r.payable ?? r.balance, 0)),
        lastActivity: 'Active',
        avatarColor: pickColor(id + name),
        status: asString(r.status).toUpperCase() === 'INACTIVE' ? 'Inactive' : 'Active',
      };
      mappedParties.push(created);
      partyById.set(id, created);
    }
  }

  replaceArray(seedParties, mappedParties);
  replaceArray(ledgerEntries, []);
  const preservedPartySources = options.preserveSessionSources
    ? getPartyPreviewSnapshot().sources.filter(
        (s) =>
          !String(s.id || '').startsWith('party-opening:') &&
          !String(s.id || '').startsWith('live-open-') &&
          partyById.has(s.partyId),
      )
    : [];
  const mergedPartySources = preservedPartySources.length > 0
    ? [
        ...mappedPartySources,
        ...preservedPartySources.filter((s) => !mappedPartySources.some((m) => m.id === s.id)),
      ]
    : mappedPartySources;
  hydratePartyStore(mappedParties, [], mergedPartySources);

  // 3. Sales, Drafts & Returns
  const mappedSales: SalesInvoice[] = [];
  for (const entry of bundle.sales) {
    const r = asRecord(entry);
    if (!r) continue;
    const inv = asString(r.invoiceId ?? r.invoice_id ?? r.invoice ?? r.id);
    if (!inv) continue;
    const total = num(r.total ?? r.grandTotal, 0);
    const paid = num(r.paid ?? r.paidAmount, 0);
    const due = r.due !== undefined ? num(r.due, 0) : Math.max(0, total - paid);
    const discount = num(r.discount, 0);
    const method = mapPaymentMethod(r.paymentMethod);
    const rawItems = Array.isArray(r.items) ? r.items : Array.isArray(r.lines) ? r.lines : [];
    const lines = rawItems
      .map((item, idx) => {
        const l = asRecord(item);
        if (!l) return null;
        const qtyNum = num(l.qty ?? l.quantity, 1);
        const price = num(l.rate ?? l.unitPrice ?? l.price, 0);
        const lineTotal = num(l.lineTotal ?? l.total, qtyNum * price);
        return {
          id: `${inv}-${idx + 1}`,
          productId: asString(l.productId ?? l.product_id) || `item-${idx + 1}`,
          name: asString(l.name ?? l.productName) || 'Item',
          quantity: String(qtyNum),
          unit: asString(l.unit) || 'Pcs',
          returnableQuantity: qtyNum,
          soldBaseQuantity: qtyNum,
          price,
          total: lineTotal,
          ...(l.tileSnapshot && typeof l.tileSnapshot === 'object' ? { tileSnapshot: l.tileSnapshot as TileLineSnapshot } : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const rawDelivery = asRecord(r.deliveryInfo ?? r.delivery) ?? {};
    const deliveryManName = asString(rawDelivery.deliveryManName ?? r.deliveryManName ?? r.delivery_man_name);
    const deliveryManPhone = asString(rawDelivery.deliveryManPhone ?? r.deliveryManPhone ?? r.delivery_man_phone);
    const deliveryManPayeeId = asString(rawDelivery.deliveryManPayeeId ?? r.deliveryManPayeeId ?? r.delivery_man_payee_id);
    const deliveryCost = num(rawDelivery.deliveryCost ?? r.deliveryCost ?? r.delivery_cost, 0);
    const rawDeliveryMode = asString(rawDelivery.deliveryCostMode ?? r.deliveryCostMode ?? r.delivery_cost_mode);
    const deliveryCostMode =
      rawDeliveryMode === 'customer_add' || rawDeliveryMode === 'customer_direct' || rawDeliveryMode === 'shop_owner'
        ? rawDeliveryMode
        : undefined;
    const courierName = asString(rawDelivery.courierName ?? r.courierName ?? r.courier_name);
    const bookingMemoNo = asString(rawDelivery.bookingMemoNo ?? r.bookingMemoNo ?? r.booking_memo_no);
    const deliveryAddress = asString(rawDelivery.deliveryAddress ?? r.deliveryAddress ?? r.delivery_address);
    const invoiceNote = asString(rawDelivery.invoiceNote ?? r.invoiceNote ?? r.invoice_note);
    const saleVersion = num(rawDelivery.version ?? r.version, 0) || undefined;
    const hasDeliveryInfo = Boolean(
      deliveryManName || deliveryManPhone || deliveryManPayeeId || deliveryCost > 0 || courierName || bookingMemoNo || deliveryAddress || invoiceNote,
    );

    mappedSales.push({
      id: inv,
      invoice: inv,
      date: formatDisplayDate(r.date ?? r.saleDate ?? r.createdAt),
      time: asString(r.time) || '',
      party: asString(r.customerName ?? r.customer_name) || 'Walk-in customer',
      partyId: asString(r.customerId ?? r.partyId) || undefined,
      phone: asString(r.customerPhone ?? r.phone) || undefined,
      address: asString(r.customerAddress) || undefined,
      items: lines.length || 1,
      subtotal: total + discount,
      discount,
      rounding: 0,
      total,
      paid,
      due,
      method,
      status: due === 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Due',
      payments: paid > 0 ? [{ id: `${inv}-p1`, method, amount: paid }] : [],
      salesperson: fallbackOwner,
      lines,
      transactionDate: toIso(r.date ?? r.saleDate ?? r.createdAt),
      ...(hasDeliveryInfo
        ? {
            deliveryInfo: {
              ...(deliveryManPayeeId ? { deliveryManPayeeId } : {}),
              ...(deliveryManName ? { deliveryManName } : {}),
              ...(deliveryManPhone ? { deliveryManPhone } : {}),
              ...(deliveryCost > 0 ? { deliveryCost } : {}),
              ...(deliveryCostMode ? { deliveryCostMode } : {}),
              ...(courierName ? { courierName } : {}),
              ...(bookingMemoNo ? { bookingMemoNo } : {}),
              ...(deliveryAddress ? { deliveryAddress } : {}),
              ...(invoiceNote ? { invoiceNote } : {}),
              ...(saleVersion ? { version: saleVersion } : {}),
            },
          }
        : {}),
    });
  }

  const mappedRecent: Sale[] = mappedSales.slice(0, 10).map(
    ({ id, invoice, date, time, party, items, total, paid, method }) => ({
      id,
      invoice,
      date,
      time,
      party,
      items,
      total,
      paid,
      method,
    }),
  );

  const mappedDrafts: SalesDraft[] = [];
  for (const entry of bundle.drafts) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.draftId ?? r.id);
    if (!id) continue;
    mappedDrafts.push({
      id,
      label: asString(r.label ?? r.customerName) || id,
      customer: asString(r.customerName) || undefined,
      savedAt: formatDisplayDate(r.savedAt ?? r.updatedAt ?? r.createdAt),
      items: num(r.itemCount, 0),
      total: num(r.total ?? r.grandTotal, 0),
      lines: [],
    });
  }

  const mappedReturns: SalesReturn[] = [];
  for (const entry of bundle.returns) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.returnId ?? r.id);
    if (!id) continue;
    mappedReturns.push({
      id,
      date: formatDisplayDate(r.date ?? r.createdAt),
      customer: asString(r.customerName) || 'Walk-in customer',
      invoices: asString(r.invoiceId) ? [asString(r.invoiceId)] : [],
      items: asString(r.itemsSummary ?? r.note) || 'Return',
      amount: num(r.amount ?? r.total, 0),
      settlement: asString(r.refundMethod) ? 'Cash refund' : 'Adjust due',
    });
  }

  replaceArray(salesInvoices, mappedSales);
  replaceArray(recentSales, mappedRecent);
  replaceArray(salesDrafts, mappedDrafts);
  replaceArray(saleTemplates, []);
  replaceArray(salesReturns, mappedReturns);
  replaceArray(customerCredits, []);
  hydrateSalesStore({
    invoices: mappedSales,
    returns: mappedReturns,
    credits: [],
    templates: [],
    drafts: mappedDrafts,
  });

  // 4. Purchases & Expenses
  const productById = new Map(mappedProducts.map(p => [p.id, p]));
  const mappedPurchases: Purchase[] = [];
  for (const entry of bundle.purchases) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.purchaseId ?? r.purchase_id ?? r.id);
    if (!id) continue;
    const rawItems = Array.isArray(r.items) ? r.items : [];
    const itemsSummary =
      rawItems.length > 0
        ? rawItems
            .map(i => {
              const rec = asRecord(i);
              return rec ? `${asString(rec.name)} × ${num(rec.qty, 0)}` : '';
            })
            .filter(Boolean)
            .join(', ')
        : asString(r.itemsSummary) || 'Purchase bill';
    const inventoryLines: NonNullable<Purchase['inventoryLines']> = [];
    const cartSnapshot: NonNullable<Purchase['cartSnapshot']> = [];
    for (let idx = 0; idx < rawItems.length; idx += 1) {
      const rec = asRecord(rawItems[idx]);
      if (!rec) continue;
      const productId = asString(rec.productId ?? rec.product_id);
      const name = asString(rec.name) || productId || `Item ${idx + 1}`;
      const qty = num(rec.qty ?? rec.quantity, 0);
      const unit = asString(rec.unit) || 'Pcs';
      const unitCost = num(rec.unitCost ?? rec.cost, 0);
      const effectiveLandedUnitCost = num(rec.effectiveLandedUnitCost ?? rec.landedUnitCost, 0);
      const allocatedExtraCost = num(rec.allocatedExtraCost, 0);
      const lotSellingPrice = num(rec.sellingPrice ?? rec.sellPrice, 0);
      if (!productId || qty <= 0) continue;
      inventoryLines.push({
        productId,
        quantity: qty,
        unitCost,
        ...(effectiveLandedUnitCost > 0 ? { effectiveLandedUnitCost } : {}),
        ...(allocatedExtraCost > 0 ? { allocatedExtraCost } : {}),
        ...(lotSellingPrice > 0 ? { lotSellingPrice } : {}),
      });
      const existingProd = productById.get(productId);
      const prod: Product = existingProd ?? {
        id: productId,
        name,
        sku: productId,
        category: 'General',
        unit,
        stock: 0,
        minStock: 0,
        purchasePrice: unitCost,
        sellPrice: lotSellingPrice,
        active: true,
      };
      cartSnapshot.push({
        id: `${id}-line-${idx + 1}`,
        product: prod,
        bigQty: '',
        smallQty: String(qty),
        cost: String(unitCost),
        costUnit: prod.unit || unit,
        lotSellPrice: lotSellingPrice > 0 ? String(lotSellingPrice) : '',
        lotSellUnit: prod.unit || unit,
        detailsOpen: false,
        serialText: '',
        batchNumber: '',
        manufactureDate: '',
        expiryDate: '',
      });
    }
    const rawPayments = Array.isArray(r.payments) ? r.payments : [];
    const mappedPayments = rawPayments
      .map((p, idx) => {
        const pr = asRecord(p);
        if (!pr) return null;
        const amt = num(pr.amount ?? pr.amountTk ?? (num(pr.amountPaisa, 0) / 100), 0);
        if (amt <= 0) return null;
        const rawMethod = asString(pr.method);
        const method =
          rawMethod === 'Cheque' || rawMethod === 'Supplier Advance'
            ? rawMethod
            : mapPaymentMethod(pr.method);
        return {
          id: `${id}-pay-${idx + 1}`,
          method,
          account: asString(pr.account ?? pr.accountLabel ?? pr.bankAccountId) || (method === 'Cash' ? 'Cash counter' : ''),
          amount: amt,
          ...(asString(pr.bankName) ? { bankName: asString(pr.bankName) } : {}),
          ...(asString(pr.chequeNumber) ? { chequeNumber: asString(pr.chequeNumber) } : {}),
          ...(asString(pr.chequeDate) ? { chequeDate: asString(pr.chequeDate) } : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const rawExtraCosts = Array.isArray(r.extraCosts) ? r.extraCosts : [];
    const mappedExtraCosts = rawExtraCosts
      .map((ec, idx) => {
        const er = asRecord(ec);
        if (!er) return null;
        const amt = num(er.amount ?? (num(er.amountPaisa, 0) / 100), 0);
        if (amt <= 0) return null;
        const cat = asString(er.category);
        const category =
          cat === 'Transport' || cat === 'Labour' || cat === 'Delivery' || cat === 'Other'
            ? cat
            : ('Other' as const);
        const m = asString(er.method);
        const method =
          m === 'Bank' || m === 'Mobile Banking' ? m : ('Cash' as const);
        return {
          id: asString(er.id) || `${id}-ec-${idx + 1}`,
          category,
          amount: amt,
          method,
          ...(asString(er.bankAccountId) ? { bankAccountId: asString(er.bankAccountId) } : {}),
          ...(asString(er.payeeName) ? { payeeName: asString(er.payeeName) } : {}),
          ...(asString(er.notes) ? { notes: asString(er.notes) } : {}),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const isoDate = toIso(r.date ?? r.purchaseDate ?? r.createdAt);
    mappedPurchases.push({
      id,
      ref: id,
      date: formatDisplayDate(r.date ?? r.purchaseDate ?? r.createdAt),
      businessDate: isoDate,
      supplierId: asString(r.supplierId ?? r.supplier_id) || '',
      supplier: asString(r.supplierName ?? r.supplier_name) || 'Supplier',
      items: itemsSummary,
      subtotal: num(r.subtotal, num(r.total ?? r.grandTotal, 0)),
      discount: num(r.discount, 0),
      total: num(r.total ?? r.grandTotal, 0),
      paid: num(r.paid ?? r.paidAmount, 0),
      ...(mappedPayments.length > 0 ? { payments: mappedPayments } : {}),
      ...(mappedExtraCosts.length > 0 ? { extraCosts: mappedExtraCosts } : {}),
      ...(inventoryLines.length > 0 ? { inventoryLines, cartSnapshot } : {}),
      ...(typeof r.version === 'number' ? { version: r.version } : {}),
      ...(asString(r.supplierBillRef) ? { memoNo: asString(r.supplierBillRef) } : {}),
      ...(asString(r.notes) ? { notes: asString(r.notes) } : {}),
      transactionDate: isoDate,
    });
  }

  replaceArray(seedPurchases, []);
  hydratePurchasesStore(mappedPurchases);

  const supplierNameById = new Map<string, string>();
  for (const p of mappedParties) {
    if (p.id) supplierNameById.set(p.id, p.name);
  }
  const purchaseById = new Map<string, Purchase>();
  for (const p of mappedPurchases) {
    purchaseById.set(p.id, p);
    if (p.ref) purchaseById.set(p.ref, p);
  }
  const mappedPurchaseReturns: HydratedPurchaseReturnRow[] = [];
  for (const entry of bundle.purchaseReturns) {
    const r = asRecord(entry);
    if (!r) continue;
    const status = asString(r.status).toLowerCase();
    if (status === 'deleted' || status === 'voided') continue;
    const id = asString(r.returnId ?? r.return_id ?? r.id);
    if (!id) continue;
    const purchaseRef = asString(r.purchaseId ?? r.purchase_id ?? r.purchase) || '';
    const parentPurchase = purchaseRef ? purchaseById.get(purchaseRef) : undefined;
    const supplierId = asString(r.supplierId ?? r.supplier_id);
    const supplier =
      asString(r.supplierName ?? r.supplier_name ?? r.supplier) ||
      (supplierId ? supplierNameById.get(supplierId) : '') ||
      parentPurchase?.supplier ||
      'Supplier';
    const amount = num(r.totalAmount ?? r.total_amount ?? r.amount, 0);
    const rawMethod = asString(r.refundMethod ?? r.refund_method ?? r.method) || 'Supplier Credit';
    const method = /cash/i.test(rawMethod)
      ? 'Cash refund'
      : /bank|bkash|nagad|mobile/i.test(rawMethod)
        ? rawMethod
        : 'Supplier credit';
    const dueReduction = num(r.dueReduced ?? r.due_reduced ?? r.dueReduction, 0);
    const excessRefund = num(r.excessRefund ?? r.excess_refund, 0);
    const proratedLandedCostReversal = num(
      r.landedCostReversed ?? r.landed_cost_reversed ?? r.proratedLandedCostReversal,
      0,
    );
    const itemsSummary =
      asString(r.itemsSummary ?? r.items_summary ?? r.items) ||
      parentPurchase?.items ||
      `Returned items (${purchaseRef || id})`;
    mappedPurchaseReturns.push({
      id,
      date: formatDisplayDate(r.date ?? r.returnDate ?? r.return_date ?? r.createdAt),
      purchase: purchaseRef || id,
      supplier,
      items: itemsSummary,
      amount,
      method,
      ...(asString(r.reason ?? r.reason_text) ? { reason: asString(r.reason ?? r.reason_text) } : {}),
      ...(dueReduction > 0 ? { dueReduction } : {}),
      ...(excessRefund > 0 ? { excessRefund } : {}),
      ...(proratedLandedCostReversal > 0 ? { proratedLandedCostReversal } : {}),
    });
  }
  hydratePurchaseReturnsStore(mappedPurchaseReturns);

  const rawExpenses = extractArray(bundle.expenses, 'expenses', 'rows', 'items');
  const mappedExpenses: Expense[] = [];
  const expCatSet = new Set<string>();
  for (const entry of rawExpenses) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.expenseId ?? r.id);
    if (!id) continue;
    const category = asString(r.categoryName ?? r.category) || 'General';
    expCatSet.add(category);
    const amount = num(r.amount, 0);
    const isCancelled = asString(r.status).toLowerCase() === 'cancelled' || asString(r.status).toLowerCase() === 'deleted';
    mappedExpenses.push({
      id,
      ref: id,
      date: formatDisplayDate(r.date ?? r.createdAt),
      category,
      payee: asString(r.payeeName ?? r.payee) || 'Payee',
      note: asString(r.notes ?? r.note ?? r.description),
      amount,
      paid: r.paid !== undefined ? num(r.paid, amount) : amount,
      method: mapPaymentMethod(r.paymentMethod),
      transactionDate: toIso(r.date ?? r.createdAt),
      recordStatus: isCancelled ? 'Deleted' : 'Posted',
    });
  }
  if (expCatSet.size > 0) replaceArray(expenseCategories, Array.from(expCatSet));
  replaceArray(seedExpenses, mappedExpenses);
  hydrateExpenseStore(mappedExpenses);

  // 5. Finance, Bank Accounts & Cash Sessions (via unified reactive moneyAccountsStore)
  const cashBal = num(bundle.dashboard.cashBalance, 0);
  const moneySnapshot = hydrateMoneyAccounts({
    mode: liveModeActive ? 'shererp' : 'preview',
    rawBankAccounts: bundle.bankAccounts,
    cashDrawerBalance: cashBal,
  });
  const mappedAccounts: FinanceAccount[] = moneySnapshot.accounts.map((acc) => ({
    id: acc.id,
    name: acc.name,
    type: acc.type as FinanceAccount['type'],
    institution: acc.institution,
    number: acc.number,
    balance: acc.balance,
    openingBalance: acc.openingBalance,
    status: acc.status,
    lastActivity: acc.lastActivity || 'Live',
  }));
  const totalBank = moneySnapshot.accounts
    .filter((acc) => acc.id !== CASH_DRAWER_ID && acc.status === 'Active')
    .reduce((sum, acc) => sum + (Number(acc.balance) || 0), 0);

  const finSummary = asRecord(bundle.finance.summary) ?? {};
  relationshipSummary.ownerCapital = num(finSummary.ownerCapital, 0);
  relationshipSummary.outstandingLoan = num(finSummary.outstandingLoan ?? bundle.dashboard.outstandingLoan, 0);
  relationshipSummary.borrowerReceivable = num(finSummary.borrowerReceivable ?? bundle.dashboard.borrowerReceivable, 0);

  const mappedFinancePeople: FinancePerson[] = mappedParties
    .filter(p => p.roles.some(r => r === 'Owner' || r === 'Lender' || r === 'Borrower'))
    .map(p => ({
      id: p.id,
      name: p.name,
      phone: p.phone || undefined,
      roles: p.roles.filter((r): r is 'Owner' | 'Lender' | 'Borrower' =>
        r === 'Owner' || r === 'Lender' || r === 'Borrower',
      ),
      status: p.status === 'Inactive' ? 'Inactive' : 'Active',
    }));

  const mappedTransfers: AccountTransfer[] = [];
  for (const entry of bundle.bankTransfers || []) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.transferId ?? r.id);
    if (!id) continue;
    mappedTransfers.push({
      id,
      date: formatDisplayDate(r.date ?? r.transferDate ?? r.createdAt),
      from: asString(r.fromAccountName ?? r.fromName ?? r.fromAccountId) || 'Cash counter',
      to: asString(r.toAccountName ?? r.toName ?? r.toAccountId) || 'Bank',
      fromAccountId: asString(r.fromAccountId) || undefined,
      toAccountId: asString(r.toAccountId) || undefined,
      amount: num(r.amount, 0),
      reference: asString(r.reference ?? r.note) || undefined,
      status: asString(r.status).toUpperCase() === 'REVERSED' ? 'Reversed' : 'Completed',
    });
  }

  // Hydrate active D1 cash session into CashSessionStore & cashSessions list
  const cs = bundle.cashSession;
  const csId = asString(cs.sessionId ?? cs.session_id ?? cs.id);
  const csStatusRaw = asString(cs.status).toUpperCase();
  if (csId && (csStatusRaw === 'OPEN' || csStatusRaw === 'CLOSED')) {
    const openingMinor =
      cs.openingBalancePaisa !== undefined
        ? Math.round(num(cs.openingBalancePaisa, 0))
        : Math.round(num(cs.openingCash ?? cs.openingBalance, 0) * 100);
    const expectedMinor =
      cs.expectedClosingPaisa !== undefined
        ? Math.round(num(cs.expectedClosingPaisa, openingMinor))
        : Math.round(num(cs.expectedClosing ?? cs.expectedCash, openingMinor / 100) * 100);
    const countedMinor =
      cs.countedClosingPaisa !== undefined
        ? Math.round(num(cs.countedClosingPaisa, 0))
        : cs.countedCash !== undefined
          ? Math.round(num(cs.countedCash, 0) * 100)
          : undefined;
    const bDate = toIso(cs.businessDate ?? cs.business_date ?? cs.date);
    hydratedCashSession = {
      id: csId,
      tenantId: 'shererp',
      businessDate: bDate,
      actorId: 'mahmud',
      openedAt: asString(cs.openedAt ?? cs.opened_at) || `${bDate}T09:00:00Z`,
      closedAt: asString(cs.closedAt ?? cs.closed_at) || undefined,
      status: csStatusRaw === 'OPEN' ? 'Open' : 'Closed',
      openingMinor,
      expectedMinor,
      countedMinor,
      countNote: asString(cs.notes ?? cs.closeNote) || undefined,
      previousClosingMinor: null,
      openingDifferenceMinor: 0,
      counterpart: null,
      counterpartName: null,
      openingNote: asString(cs.notes ?? cs.openingNote),
      movements: [],
    };
    replaceArray(cashSessions, [
      {
        id: csId,
        date: bDate,
        openedAt: hydratedCashSession.openedAt,
        closedAt: hydratedCashSession.closedAt,
        openingCash: openingMinor / 100,
        expectedCash: expectedMinor / 100,
        countedCash: countedMinor !== undefined ? countedMinor / 100 : undefined,
        variance: countedMinor !== undefined ? (countedMinor - expectedMinor) / 100 : undefined,
        status: hydratedCashSession.status,
        note: hydratedCashSession.countNote,
      },
    ]);
  } else {
    hydratedCashSession = null;
    replaceArray(cashSessions, []);
  }
  notifyCashSessionSubscribers();

  const preservedFinTxs = options.preserveSessionSources
    ? [...getFinancePreviewSnapshot().transactions]
    : [];
  replaceArray(financeAccounts, mappedAccounts);
  replaceArray(financePeople, mappedFinancePeople);
  replaceArray(financeTransactions, preservedFinTxs);
  replaceArray(accountTransfers, mappedTransfers);
  hydrateFinanceStore({
    accounts: mappedAccounts,
    transactions: preservedFinTxs,
    people: mappedFinancePeople,
  });

  // 6. Dashboard KPIs, 14-day Sales Trend, 6-month Cashflow & Dues (zero sample numbers)
  const d = bundle.dashboard;
  dashboardMetrics.todaySales = {
    value: num(d.todaySalesTotal, 0),
    change: 0,
    invoices: mappedSales.filter(s => s.transactionDate === toIso(new Date().toISOString())).length,
  };
  dashboardMetrics.receivable = {
    value: num(d.dueReceivable, 0),
    parties: receivablePartiesCount,
  };
  dashboardMetrics.payable = {
    value: num(d.supplierPayable, 0),
    parties: payablePartiesCount,
  };
  dashboardMetrics.cash = {
    value: cashBal,
    bank: totalBank,
  };
  dashboardMetrics.grossProfit = {
    value: num(d.todayProfit ?? d.todayGrossProfit, 0),
    margin:
      num(d.todaySalesTotal, 0) > 0
        ? Math.round((num(d.todayProfit ?? d.todayGrossProfit, 0) / num(d.todaySalesTotal, 1)) * 1000) / 10
        : 0,
  };
  dashboardMetrics.lowStock = {
    value:
      d.lowStockCount !== undefined
        ? num(d.lowStockCount, 0)
        : mappedProducts.filter(p => p.active && p.minStock > 0 && p.stock <= p.minStock).length,
  };

  // Build 14-day salesTrend from live sales
  const trendPoints: Array<{ day: string; sales: number; profit: number }> = [];
  const salesByIso = new Map<string, number>();
  for (const s of mappedSales) {
    const k = s.transactionDate || '';
    if (k) salesByIso.set(k, (salesByIso.get(k) || 0) + s.total);
  }
  const now = new Date();
  for (let offset = 13; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset));
    const iso = dt.toISOString().slice(0, 10);
    const label = `${String(dt.getUTCDate()).padStart(2, '0')} ${MONTHS_SHORT[dt.getUTCMonth()]}`;
    trendPoints.push({ day: label, sales: salesByIso.get(iso) || 0, profit: 0 });
  }
  replaceArray(salesTrend, trendPoints);

  // Build 6-month cashflow from live sales, purchases & expenses
  const monthPoints: Array<{ month: string; in: number; out: number }> = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const ym = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
    const moneyIn = mappedSales
      .filter(s => (s.transactionDate || '').startsWith(ym))
      .reduce((sum, s) => sum + s.paid, 0);
    const moneyOut =
      mappedPurchases
        .filter(p => (p.transactionDate || '').startsWith(ym))
        .reduce((sum, p) => sum + p.paid, 0) +
      mappedExpenses
        .filter(e => (e.transactionDate || '').startsWith(ym))
        .reduce((sum, e) => sum + e.paid, 0);
    monthPoints.push({ month: MONTHS_SHORT[dt.getUTCMonth()], in: moneyIn, out: moneyOut });
  }
  replaceArray(cashflow, monthPoints);
  replaceArray(
    duesToCollect,
    dueRows.sort((a, b) => b.amount - a.amount).slice(0, 8),
  );
  const liveAlerts = (bundle.alerts || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r || r.acknowledged === true) return null;
      const id = asString(r.alertKey ?? r.id);
      const title = asString(r.title);
      if (!id || !title) return null;
      const sev = asString(r.severity).toLowerCase();
      return {
        id,
        title,
        body: asString(r.message ?? r.body),
        time: 'Live',
        tone: (sev === 'critical' ? 'danger' : sev === 'warning' ? 'warning' : 'info') as 'warning' | 'success' | 'danger' | 'info',
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  replaceArray(dashboardNotifications, liveAlerts);

  // 7. Daybook & Unbuilt Modules (clean empty states — no hardcoded sample rows)
  const liveDaybook: UnifiedTransaction[] = [
    ...mappedSales.map(s => ({
      id: `sale-${s.id}`,
      source: 'sale' as const,
      sourceId: s.id,
      sourceRoute: '/app/sales',
      reference: s.invoice,
      type: 'Sale',
      party: s.party,
      partyId: s.partyId,
      details: `${s.items} items`,
      transactionDate: s.transactionDate || toIso(s.date),
      createdAt: `${s.transactionDate || toIso(s.date)}T12:00:00+06:00`,
      postedBy: fallbackOwner,
      amount: s.total,
      moneyIn: s.paid,
      moneyOut: 0,
      accounts: s.paid > 0 ? [s.method] : [],
      due: s.due,
      status: 'Posted' as const,
      countsTowardCashflow: true,
    })),
    ...mappedPurchases.map(p => ({
      id: `purchase-${p.id}`,
      source: 'purchase' as const,
      sourceId: p.id,
      sourceRoute: '/app/purchases',
      reference: p.ref,
      type: 'Purchase',
      party: p.supplier,
      partyId: p.supplierId,
      details: p.items,
      transactionDate: p.transactionDate || toIso(p.date),
      createdAt: `${p.transactionDate || toIso(p.date)}T12:00:00+06:00`,
      postedBy: fallbackOwner,
      amount: p.total,
      moneyIn: 0,
      moneyOut: p.paid,
      accounts: p.paid > 0 ? ['Cash'] : [],
      due: Math.max(0, p.total - p.paid),
      status: 'Posted' as const,
      countsTowardCashflow: true,
    })),
    ...mappedExpenses.map(e => ({
      id: `expense-${e.id}`,
      source: 'expense' as const,
      sourceId: e.id,
      sourceRoute: '/app/expenses',
      reference: e.ref,
      type: 'Expense',
      party: e.payee,
      details: `${e.category}${e.note ? ' · ' + e.note : ''}`,
      transactionDate: e.transactionDate || toIso(e.date),
      createdAt: `${e.transactionDate || toIso(e.date)}T12:00:00+06:00`,
      postedBy: fallbackOwner,
      amount: e.amount,
      moneyIn: 0,
      moneyOut: e.paid,
      accounts: e.paid > 0 ? [e.method] : [],
      due: Math.max(0, e.amount - e.paid),
      status: 'Posted' as const,
      countsTowardCashflow: true,
    })),
  ];
  replaceArray(daybookTransactions, liveDaybook);

  const validChequeStatuses = new Set<ChequeStatus>([
    'Received', 'Issued', 'Deposited', 'Presented', 'Cleared', 'Bounced', 'Returned', 'Cancelled', 'Stopped',
  ]);
  const mappedCheques: ChequeRecord[] = (bundle.cheques || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.chequeId ?? r.id);
      const chequeNumber = asString(r.chequeNumber);
      const bank = asString(r.bank ?? r.bankName);
      const party = asString(r.party ?? r.partyName);
      if (!id || !chequeNumber || !bank || !party) return null;
      const direction: ChequeDirection = asString(r.direction) === 'Issued' ? 'Issued' : 'Received';
      const rawStatus = asString(r.status) as ChequeStatus;
      const status: ChequeStatus = validChequeStatuses.has(rawStatus) ? rawStatus : direction;
      return {
        id,
        direction,
        chequeNumber,
        bank,
        branch: asString(r.branch) || undefined,
        accountHolder: asString(r.accountHolder) || undefined,
        amount: num(r.amount, 0),
        party,
        partyId: asString(r.partyId) || undefined,
        receivedOrIssuedDate: toIso(r.receivedOrIssuedDate ?? r.issueDate),
        chequeDate: toIso(r.chequeDate),
        depositAccount: asString(r.depositAccount) || undefined,
        depositAccountId: asString(r.depositAccountId) || undefined,
        reference: asString(r.reference) || undefined,
        note: asString(r.note) || undefined,
        status,
        statusReason: asString(r.statusReason) || undefined,
        createdAt: asString(r.createdAt) || undefined,
        statusUpdatedAt: asString(r.statusUpdatedAt) || undefined,
        postedBy: asString(r.postedBy) || fallbackOwner,
      } as ChequeRecord;
    })
    .filter((x): x is ChequeRecord => x !== null);
  replaceArray(cheques, mappedCheques);

  const mappedQuotes: Quotation[] = (bundle.quotations || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.quoteId ?? r.id);
      const number = asString(r.number) || id;
      const customerName = asString(r.customerName);
      if (!id || !customerName) return null;
      const rawStatus = asString(r.status);
      const status: QuoteStatus =
        rawStatus === 'Sent' ? 'Sent'
          : rawStatus === 'Accepted' || rawStatus === 'Converted' ? 'Accepted'
            : rawStatus === 'Declined' ? 'Declined'
              : 'Draft';
      const rawLines = Array.isArray(r.lines) ? r.lines : [];
      const lines = rawLines
        .map((l, idx) => {
          const lr = asRecord(l);
          if (!lr) return null;
          return {
            id: asString(lr.id) || `ql-${id}-${idx + 1}`,
            productId: asString(lr.productId),
            name: asString(lr.name) || 'Item',
            unit: asString(lr.unit) || 'Pcs',
            quantity: num(lr.quantity, 1),
            price: num(lr.price, 0),
            ...(lr.tileSnapshot && typeof lr.tileSnapshot === 'object' ? { tileSnapshot: lr.tileSnapshot as TileLineSnapshot } : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return {
        id,
        number,
        date: toIso(r.date),
        validUntil: toIso(r.validUntil ?? r.date),
        partyId: asString(r.partyId) || undefined,
        customerName,
        customerPhone: asString(r.customerPhone) || undefined,
        lines,
        discount: num(r.discount, 0),
        note: asString(r.note),
        status,
        convertedInvoiceId: asString(r.convertedInvoiceId) || undefined,
        updatedAt: toIso(r.updatedAt ?? r.date),
      } as Quotation;
    })
    .filter((x): x is Quotation => x !== null);
  hydrateQuotationsStore(mappedQuotes);

  // Hydrate live Warranty cases from /api/owner/warranty/bootstrap
  const mapBackendWarrantyStatus = (raw: string): WarrantyStatus => {
    switch (raw) {
      case 'Diagnosing': return 'Checking';
      case 'Sent to Supplier': return 'Sent to supplier';
      case 'Ready for Pickup': return 'Ready for customer';
      case 'Delivered': return 'Resolved';
      case 'Rejected': return 'Rejected';
      default: return 'Received';
    }
  };
  const mapBackendWarrantyRoute = (raw: string): WarrantyRoute => {
    if (raw === 'Supplier Warranty') return 'Supplier';
    if (raw === 'Direct Replacement') return 'Manufacturer';
    return 'In-house';
  };
  const mappedWarranty: WarrantyCase[] = (bundle.warrantyCases || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.id ?? r.caseId);
      const customer = asString(r.customer ?? r.customerName);
      const product = asString(r.product ?? r.productName);
      if (!id || !customer || !product) return null;
      const receivedIso = typeof r.receivedAtMs === 'number' && r.receivedAtMs > 0
        ? new Date(r.receivedAtMs).toISOString()
        : asString(r.receivedAt);
      return {
        id,
        receivedAt: formatDisplayDate(receivedIso),
        customer,
        phone: asString(r.phone ?? r.customerPhone) || undefined,
        invoice: asString(r.invoice ?? r.invoiceId),
        productId: asString(r.productId) || undefined,
        product,
        serial: asString(r.serial ?? r.serialNumber) || undefined,
        issue: asString(r.issue ?? r.issueText),
        status: mapBackendWarrantyStatus(asString(r.status)),
        route: mapBackendWarrantyRoute(asString(r.route)),
        supplier: asString(r.supplier ?? r.supplierName) || undefined,
        supplierRef: asString(r.supplierRef) || undefined,
        expectedDate: asString(r.expectedDate) ? formatDisplayDate(r.expectedDate) : undefined,
        note: asString(r.resolutionNotes) || undefined,
        events: [],
      } as WarrantyCase;
    })
    .filter((x): x is WarrantyCase => x !== null);
  replaceArray(warrantyCases, mappedWarranty);

  // Hydrate persistent Purchase Drafts from /api/owner/purchase-drafts
  const mappedPurchaseDrafts: PurchaseDraft[] = (bundle.purchaseDrafts || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.draftId ?? r.id);
      if (!id) return null;
      const rawItems = Array.isArray(r.items) ? r.items : [];
      const lines = rawItems
        .map((it, idx) => {
          const l = asRecord(it);
          if (!l) return null;
          const pid = asString(l.productId ?? l.id) || `item-${idx + 1}`;
          const existingProd = mappedProducts.find(p => p.id === pid);
          const qty = num(l.qty ?? l.quantity, 1);
          const price = num(l.unitPrice ?? l.price, existingProd?.purchasePrice ?? 0);
          return {
            id: `${id}-l${idx + 1}`,
            product: existingProd ?? {
              id: pid,
              name: asString(l.name ?? l.productName) || pid,
              sku: pid,
              category: 'General',
              unit: asString(l.unit) || 'Pcs',
              stock: 0,
              minStock: 0,
              sellPrice: price,
              purchasePrice: price,
              active: true,
            },
            quantity: String(qty),
            unit: asString(l.unit) || existingProd?.unit || 'Pcs',
            unitCost: String(price),
            sellingPrice: String(existingProd?.sellPrice ?? price),
            total: Math.round(qty * price * 100) / 100,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      const total = lines.reduce((sum, l) => sum + l.total, 0);
      return {
        id,
        tenantId: 't1',
        supplierId: asString(r.supplierId),
        supplierName: asString(r.supplierName) || 'Supplier',
        date: toIso(r.purchaseDate),
        backdateReason: '',
        referenceNo: id,
        notes: asString(r.notes),
        lines: lines as unknown as PurchaseDraft['lines'],
        payments: [],
        discount: String(num(r.discount, 0)),
        discountMode: 'fixed' as const,
        photos: [],
        total,
        savedAt: typeof r.updatedAtMs === 'number' && r.updatedAtMs > 0
          ? new Date(r.updatedAtMs).toISOString()
          : new Date().toISOString(),
      };
    })
    .filter((x): x is PurchaseDraft => x !== null);
  hydratePurchaseDraftsStore(mappedPurchaseDrafts);

  // Hydrate Unified Audit Ledger from /api/owner/audit/ledger
  const mapAuditSource = (raw: string): AuditSourceRecord['source'] => {
    const key = raw.trim().toLowerCase();
    if (key === 'pos_v2' || key === 'sale' || key === 'sales' || key === 'quotations' || key === 'quotation' || key === 'salesreturn' || key === 'sales_return') return 'sale';
    if (key === 'customer_payment' || key === 'customer-payment' || key === 'customer_ledger') return 'customer-payment';
    if (key === 'purchases_v2' || key === 'purchase' || key === 'purchases' || key === 'purchase_draft' || key === 'purchase_return') return 'purchase';
    if (key === 'supplier_payment_v2' || key === 'supplier_payment' || key === 'supplier-payment') return 'supplier-payment';
    if (key === 'expense' || key === 'expenses') return 'expense';
    if (key === 'transfer' || key === 'bank_transfer' || key === 'bank_transfers') return 'transfer';
    if (key === 'finance' || key === 'cheques' || key === 'cheque' || key === 'bank' || key === 'cash') return 'finance';
    if (key === 'receipt-voucher' || key === 'receipt_voucher') return 'receipt-voucher';
    if (key === 'payment-voucher' || key === 'payment_voucher') return 'payment-voucher';
    if (key === 'opening-balance' || key === 'opening_balance') return 'opening-balance';
    return 'adjustment';
  };
  const payloadTk = (payload: Record<string, unknown> | null, paisaKey: string, tkKey: string): number => {
    if (!payload) return 0;
    const pVal = payload[paisaKey];
    if (typeof pVal === 'number' && Number.isFinite(pVal)) return Math.round(pVal) / 100;
    const tVal = payload[tkKey];
    if (typeof tVal === 'number' && Number.isFinite(tVal)) return tVal;
    return 0;
  };
  const mappedAudit: AuditSourceRecord[] = (bundle.auditEvents || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.id);
      if (!id) return null;
      const createdIso = typeof r.createdAtMs === 'number' && r.createdAtMs > 0
        ? new Date(r.createdAtMs).toISOString()
        : new Date().toISOString();
      const rawSource = asString(r.source);
      const rawAction = asString(r.action).toUpperCase();
      const source = mapAuditSource(rawSource);
      const payload = asRecord(r.payload);
      const amount = payloadTk(payload, 'totalPaisa', 'total') || payloadTk(payload, 'amountPaisa', 'amount');
      const rawPaid = payloadTk(payload, 'paidPaisa', 'paid');
      const paid = rawPaid || ((source === 'supplier-payment' || source === 'customer-payment') ? amount : 0);
      const due = payloadTk(payload, 'duePaisa', 'due');
      const cogs = payloadTk(payload, 'cogsPaisa', 'cogs');
      const party = asString(payload?.customerName) || asString(payload?.supplierName) || asString(payload?.partyName) || undefined;
      const paymentMethod = asString(payload?.paymentMethod);
      const note = asString(payload?.reason) || undefined;
      const isDeleted = rawSource.toLowerCase() === 'delete' || rawAction.includes('DELETE') || rawAction.includes('VOID');
      return {
        id,
        source,
        reference: asString(r.reference) || id,
        transactionDate: createdIso.slice(0, 10),
        createdAt: createdIso,
        postedBy: asString(r.actor) || fallbackOwner,
        amount,
        paid,
        due,
        ...(cogs > 0 ? { cogs } : {}),
        ...(party ? { party } : {}),
        ...(paymentMethod && (paid > 0 || amount > 0) ? { paymentAccounts: [{ account: paymentMethod, amount: paid || amount }] } : {}),
        ...(note ? { note } : {}),
        description: asString(r.summary) || `${rawSource} · ${asString(r.action)}`,
        status: isDeleted ? 'Deleted' : 'Posted',
      } as AuditSourceRecord;
    })
    .filter((x): x is AuditSourceRecord => x !== null);
  replaceArray(accountingSources, []);
  replaceArray(auditSourceRecords, mappedAudit);
  hydratedAuditEvents = (bundle.auditEvents || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const id = asString(r.id);
      if (!id) return null;
      return {
        id,
        source: asString(r.source) || 'SYSTEM',
        action: asString(r.action) || 'EVENT',
        actor: asString(r.actor) || fallbackOwner,
        reference: asString(r.reference) || id,
        summary: asString(r.summary) || `${asString(r.source)} · ${asString(r.action)}`,
        createdAtMs: num(r.createdAtMs ?? r.created_at_ms, Date.now()),
        before: asString(r.before) || undefined,
        after: asString(r.after) || undefined,
        device: asString(r.device) || undefined,
      } as SherErpHydratedAuditEvent;
    })
    .filter((x): x is SherErpHydratedAuditEvent => x !== null);

  // Hydrate Recycle Bin from /api/owner/recycle-bin
  const mappedRecovery: RecoveryRecord[] = (bundle.recycleBin || [])
    .map(entry => {
      const r = asRecord(entry);
      if (!r) return null;
      const recordId = asString(r.recordId);
      const rawKind = asString(r.kind);
      if (!recordId || !rawKind) return null;
      const deletedMs = typeof r.deletedAtMs === 'number' && r.deletedAtMs > 0 ? r.deletedAtMs : Date.now();
      const uiKind = rawKind === 'purchase_draft' ? 'purchase-draft' : rawKind;
      const uiModule = rawKind === 'product' ? 'products' : rawKind === 'purchase_draft' ? 'purchases' : asString(r.moduleKey) || 'audit';
      return {
        deletionId: asString(r.deleteId) || `${rawKind}:${recordId}`,
        kind: uiKind,
        module: uiModule,
        sourceId: recordId,
        label: asString(r.title) || recordId,
        tenantId: 't1',
        deletedBy: fallbackOwner,
        deletedAt: new Date(deletedMs).toISOString(),
        expiresAt: new Date(deletedMs + 30 * 86400000).toISOString(),
        revision: String(deletedMs),
        state: 'deleted',
      } as RecoveryRecord;
    })
    .filter((x): x is RecoveryRecord => x !== null);
  recoveryStore.hydrate(mappedRecovery);

  // Hydrate Reports data (`data/finance.ts`) from live sales, purchases, expenses & dues
  const totalRevenue = mappedSales.reduce((s, x) => s + x.total, 0);
  const totalPurchases = mappedPurchases.reduce((s, x) => s + x.total, 0);
  const totalExpenses = mappedExpenses.reduce((s, x) => s + x.amount, 0);
  const grossEst = Math.max(0, totalRevenue - totalPurchases);
  replaceArray(profitSummary, [
    { label: 'Revenue', labelBn: 'আয়', value: totalRevenue, change: 0 },
    { label: 'Cost of goods', labelBn: 'পণ্যের খরচ', value: totalPurchases, change: 0 },
    { label: 'Gross profit', labelBn: 'মোট লাভ', value: grossEst, change: 0 },
    { label: 'Expenses', labelBn: 'খরচ', value: totalExpenses, change: 0 },
    { label: 'Net profit', labelBn: 'নিট লাভ', value: grossEst - totalExpenses, change: 0 },
  ]);
  replaceArray(
    monthlyProfit,
    monthPoints.map(mp => ({ month: mp.month, gross: mp.in, net: Math.max(0, mp.in - mp.out) })),
  );
  const expByCat = new Map<string, number>();
  for (const e of mappedExpenses) expByCat.set(e.category, (expByCat.get(e.category) || 0) + e.amount);
  const chartColors = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)'];
  replaceArray(
    expenseBreakdown,
    Array.from(expByCat.entries()).map(([name, value], i) => ({ name, value, color: chartColors[i % chartColors.length] })),
  );
  replaceArray(aging, [
    { bucket: '0–15 days', receivable: num(d.dueReceivable, 0), payable: num(d.supplierPayable, 0) },
    { bucket: '16–30 days', receivable: 0, payable: 0 },
    { bucket: '31–60 days', receivable: 0, payable: 0 },
    { bucket: '60+ days', receivable: 0, payable: 0 },
  ]);
  replaceArray(
    financeDaybook,
    liveDaybook.slice(0, 20).map(row => ({
      time: row.transactionDate,
      type: row.type,
      ref: row.reference,
      particulars: `${row.party || ''}${row.details ? ' — ' + row.details : ''}`.trim(),
      in: row.moneyIn,
      out: row.moneyOut,
    })),
  );

  // 8. Shop, Team, Roles, Trusted Devices & Invoice Settings
  const mappedUsers: SherErpHydratedUser[] = [];
  for (const entry of bundle.users || []) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.userId ?? r.id);
    const name = asString(r.displayName ?? r.name ?? r.fullName ?? r.username);
    if (!id || !name) continue;
    mappedUsers.push({
      id,
      name,
      email: asString(r.email),
      phone: asString(r.phone ?? r.mobile),
      roleId: asString(r.roleId) || asString(r.roleName ?? r.role) || 'cashier',
      roleName: asString(r.roleName ?? r.role) || 'Staff',
      disabled: Boolean(r.disabled) || asString(r.status).toLowerCase() === 'inactive',
    });
  }

  const mappedRoles: SherErpHydratedRole[] = [];
  for (const entry of bundle.roles || []) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = asString(r.roleId ?? r.id);
    const name = asString(r.name ?? r.roleName);
    if (!id || !name) continue;
    let permissions: Record<string, unknown> = {};
    if (r.permissions && typeof r.permissions === 'object' && !Array.isArray(r.permissions)) {
      permissions = r.permissions as Record<string, unknown>;
    } else if (typeof r.permissionsJson === 'string') {
      try {
        const parsed = JSON.parse(r.permissionsJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) permissions = parsed;
      } catch {
        permissions = {};
      }
    }
    mappedRoles.push({
      id,
      name,
      status: asString(r.status).toLowerCase() === 'inactive' ? 'Inactive' : 'Active',
      permissions,
      userCount: num(r.userCount, mappedUsers.filter(u => u.roleName.toLowerCase() === name.toLowerCase()).length),
    });
  }

  const mappedDevices: SherErpHydratedTrustedDevice[] = [];
  for (const entry of bundle.trustedDevices || []) {
    const r = asRecord(entry);
    if (!r) continue;
    const deviceId = asString(r.deviceId ?? r.device_id ?? r.id);
    if (!deviceId) continue;
    mappedDevices.push({
      deviceId,
      deviceLabel: asString(r.deviceLabel ?? r.device_label) || 'Trusted Browser',
      mobileKey: asString(r.mobileKey ?? r.mobile_key),
      createdAtMs: num(r.createdAtMs ?? r.created_at_ms, Date.now()),
      lastUsedAtMs: num(r.lastUsedAtMs ?? r.last_used_at_ms, num(r.createdAtMs ?? r.created_at_ms, Date.now())),
      expiresAtMs: num(r.expiresAtMs ?? r.expires_at_ms, 0),
      status: asString(r.status) || 'Active',
    });
  }
  hydratedTrustedDevices = mappedDevices;

  const sMap = asRecord(bundle.settings.settings) ?? bundle.settings;
  const dOuter = bundle.invoiceDesign;
  const dMap = asRecord(dOuter.settings) ?? {};
  const parseBool = (val: unknown, fallback: boolean): boolean => {
    if (typeof val === 'boolean') return val;
    const s = asString(val).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
    return fallback;
  };
  const rawV2Json = typeof dMap['HisabIQ Invoice Design v2'] === 'string' && dMap['HisabIQ Invoice Design v2'].trim()
    ? dMap['HisabIQ Invoice Design v2']
    : null;
  let parsedV2Design: InvoiceDesignSettings | undefined;
  if (rawV2Json) {
    try {
      const v2 = JSON.parse(rawV2Json);
      if (v2 && typeof v2 === 'object' && !Array.isArray(v2) && typeof v2.design === 'string' && v2.content && typeof v2.content === 'object') {
        parsedV2Design = v2 as InvoiceDesignSettings;
      }
    } catch { parsedV2Design = undefined; }
  }
  const rawProfileJson = typeof dMap['HisabIQ Invoice Studio v1'] === 'string' && dMap['HisabIQ Invoice Studio v1'].trim()
    ? dMap['HisabIQ Invoice Studio v1']
    : null;
  let parsedProfile: { template?: string; paper?: string; language?: string; checks?: Record<string, boolean> } | null = null;
  if (rawProfileJson) {
    try {
      const pObj = JSON.parse(rawProfileJson);
      if (pObj && typeof pObj === 'object' && !Array.isArray(pObj)) {
        parsedProfile = pObj as { template?: string; paper?: string; language?: string; checks?: Record<string, boolean> };
      }
    } catch { parsedProfile = null; }
  }
  const entObj = asRecord(dOuter.entitlements);
  const premiumInvoiceUnlocked = entObj ? Boolean(entObj.premiumInvoiceUnlocked) : false;
  const partyPhotosUnlocked = entObj
    ? Boolean(entObj.partyPhotosUnlocked ?? entObj.premiumInvoiceUnlocked)
    : false;
  const multiRoleReceiptBalanceUnlocked = entObj
    ? Boolean(entObj.multiRoleReceiptBalanceUnlocked ?? entObj.premiumInvoiceUnlocked)
    : false;
  const premiumInvoiceExpiresAtMs = entObj && typeof entObj.expiresAtMs === 'number' ? entObj.expiresAtMs : null;

  const rawPaper = asString(parsedV2Design?.paper ?? parsedProfile?.paper ?? sMap['Receipt Size'] ?? dMap['Receipt Size'] ?? dMap['Invoice Paper Size']).toLowerCase();
  const invoicePaper: 'A4' | '80 mm' | '58 mm' | 'Business Pad' =
    rawPaper === 'business pad' || rawPaper === 'pad'
      ? 'Business Pad'
      : rawPaper === '58mm' || rawPaper === '58 mm'
        ? '58 mm'
        : rawPaper === '80mm' || rawPaper === '80 mm'
          ? '80 mm'
          : 'A4';
  const rawLang = asString(parsedV2Design?.lang ?? parsedProfile?.language ?? dMap['Invoice Language']).trim();
  const invoiceLanguage: 'English' | 'English + Bangla' | 'Bangla' =
    rawLang === 'English' || rawLang.toLowerCase() === 'en'
      ? 'English'
      : rawLang === 'Bangla' || rawLang.toLowerCase() === 'bn'
        ? 'Bangla'
        : 'English + Bangla';

  const rawBusinessProfile = typeof sMap['HisabIQ Business Profile v1'] === 'string' && sMap['HisabIQ Business Profile v1'].trim()
    ? sMap['HisabIQ Business Profile v1']
    : null;
  let parsedBusinessProfile: SherErpHydratedBusinessProfile | undefined;
  if (rawBusinessProfile) {
    try {
      const bp = JSON.parse(rawBusinessProfile);
      if (bp && typeof bp === 'object' && !Array.isArray(bp) && typeof bp.businessCategory === 'string' && bp.products && typeof bp.products === 'object') {
        parsedBusinessProfile = {
          version: 1,
          businessCategory: asString(bp.businessCategory) || 'Other',
          products: {
            defaultUnit: asString(bp.products.defaultUnit) || 'Pcs',
            allocation: bp.products.allocation === 'FEFO' ? 'FEFO' : 'FIFO',
            serial: bp.products.serial === 'Required' ? 'Required' : bp.products.serial === 'Optional' ? 'Optional' : 'Off',
            warranty: Boolean(bp.products.warranty),
            warrantyMonths: Math.max(1, num(bp.products.warrantyMonths, 12)),
            expiry: Boolean(bp.products.expiry),
            expiryDays: Math.max(0, num(bp.products.expiryDays, 30)),
            tileByDefault: Boolean(bp.products.tileByDefault),
          },
        };
      }
    } catch { parsedBusinessProfile = undefined; }
  }

  const nextSettings: SherErpHydratedSettings = {
    shopName: asString(sMap['Shop Name']) || fallbackBusiness || 'My Business',
    shopNameBn: asString(sMap['Shop Name Bangla'] ?? sMap['Shop Name (Bangla)']) || '',
    businessCategory: parsedBusinessProfile?.businessCategory,
    businessProfile: parsedBusinessProfile,
    phone: asString(sMap['Phone 1'] ?? sMap['Shop Phone']) || '',
    phone2: asString(sMap['Phone 2']) || '',
    email: asString(sMap['Email']) || '',
    shopDescription: asString(sMap['Shop Description']) || '',
    address: asString(sMap['Address'] ?? sMap['Shop Address']) || '',
    ownerName: fallbackOwner || 'Owner',
    currencySymbol: asString(sMap['Currency Symbol']) || '৳',
    currencyCode: asString(sMap['Currency Code']) || 'BDT',
    timezone: asString(sMap['Timezone']) || 'Asia/Dhaka',
    taxPercent: num(sMap['Tax Percent'], 0),
    defaultDiscount: num(sMap['Default Discount'], 0),
    posShowPurchasePrice: parseBool(sMap['POS Show Purchase Price'], false),
    autoSaveCustomers: parseBool(sMap['Auto-Save Customers From All Sales'], false),
    enableInstallments: parseBool(sMap['Enable Installments'], false),
    enableLocalDelivery: parseBool(sMap['Enable Local Delivery'], false),
    enableCourierBookingMemo: parseBool(sMap['Enable Courier Booking Memo'], false),
    enableDeliveryAddressNote: parseBool(sMap['Enable Delivery Address Note'], false),
    lowStockThreshold: num(sMap['Low Stock Threshold'], 5),
    lotSellingPriceMode:
      sMap['Lot Selling Price Mode'] === 'master_price' || sMap['Lot Selling Price Mode'] === 'per_lot_price'
        ? sMap['Lot Selling Price Mode']
        : 'latest_lot_price',
    enablePurchaseExtraCosts: parseBool(sMap['Enable Purchase Extra Costs'], false),
    showPurchaseLotSellingPrice: parseBool(sMap['Show Purchase Lot Selling Price'], false),
    enablePurchaseChequeAdvance: parseBool(sMap['Enable Purchase Cheque Advance'], false),
    showMultiRoleBalanceOnReceipts: parseBool(sMap['Show Multi-Role Balance On Receipts'], false),
    defaultBankAccount: (() => {
      const raw = asString(sMap['Default Bank Account']);
      return !raw || /^(?:acc-|Dutch-Bangla Bank\s*·)/i.test(raw) ? '' : raw;
    })(),
    defaultBankId: Object.prototype.hasOwnProperty.call(sMap, 'defaultBankId')
      ? asString(sMap['defaultBankId'])
      : undefined,
    defaultMobileId: Object.prototype.hasOwnProperty.call(sMap, 'defaultMobileId')
      ? asString(sMap['defaultMobileId'])
      : undefined,
    enabledPaymentMethods:
      Object.prototype.hasOwnProperty.call(sMap, 'enabledPaymentMethods') &&
      asString(sMap['enabledPaymentMethods']) !== ''
        ? normalizeEnabledPaymentMethods(sMap['enabledPaymentMethods'])
        : undefined,
    defaultMfsFeePercent:
      Object.prototype.hasOwnProperty.call(sMap, 'defaultMfsFeePercent') &&
      asString(sMap['defaultMfsFeePercent']) !== ''
        ? num(sMap['defaultMfsFeePercent'], 1.85)
        : undefined,
    backdateDays:
      Object.prototype.hasOwnProperty.call(sMap, 'backdateDays') &&
      asString(sMap['backdateDays']) !== ''
        ? num(sMap['backdateDays'], 7)
        : undefined,
    requireCustomerForDue: Object.prototype.hasOwnProperty.call(sMap, 'requireCustomerForDue')
      ? parseBool(sMap['requireCustomerForDue'], false)
      : undefined,
    dayBookEditableDays: num(sMap['Day Book Editable Days'], 0),
    requireCashSession: parseBool(sMap['Require Cash Session'], false),
    invoiceTemplate: asString(parsedV2Design?.design ?? parsedProfile?.template ?? dMap['Invoice Template']) || 'Standard',
    invoicePaper,
    invoiceLanguage,
    invoiceProfileRevision: rawProfileJson,
    invoiceProfileChecks: parsedProfile?.checks,
    invoiceStudioDesign: parsedV2Design,
    premiumInvoiceUnlocked,
    partyPhotosUnlocked,
    multiRoleReceiptBalanceUnlocked,
    premiumInvoiceExpiresAtMs,
    invoiceFooter: asString(sMap['Invoice Footer'] ?? dMap['Invoice Footer']) || '',
    invoiceTitle: asString(sMap['Invoice Title'] ?? dMap['Invoice Title']) || '',
    invoiceTerms: asString(sMap['Invoice Terms'] ?? dMap['Invoice Terms']) || '',
    invoicePaymentTermsText: asString(sMap['Invoice Payment Terms Text'] ?? dMap['Invoice Payment Terms Text']) || '',
    invoiceShowBismillah: parseBool(sMap['Invoice Show Bismillah'] ?? dMap['Invoice Show Bismillah'], false),
    invoiceShowSignature: parseBool(sMap['Invoice Show Signature'] ?? dMap['Invoice Show Signature'], true),
    invoiceProprietorName: asString(sMap['Invoice Proprietor Name'] ?? dMap['Invoice Proprietor Name']) || '',
    invoiceLogo: asString(dOuter.logoDataUri) || '',
    showBangla: invoiceLanguage !== 'English',
    users: mappedUsers,
    roles: mappedRoles,
  };
  hydratedSettings = nextSettings;
  notifySettingsSubscribers();
  return nextSettings;
}

async function safeGetJson(
  fetchImpl: typeof fetch,
  path: string,
): Promise<{ status: number; body: unknown }> {
  try {
    const res = await fetchImpl(path, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (res.status === 401 || res.status === 403) {
      return { status: res.status, body: null };
    }
    if (!res.ok) return { status: res.status, body: null };
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

async function safePostJson(
  fetchImpl: typeof fetch,
  path: string,
  payload: Record<string, unknown> = {},
): Promise<{ status: number; body: unknown }> {
  try {
    const res = await fetchImpl(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 401 || res.status === 403) {
      return { status: res.status, body: null };
    }
    if (!res.ok) return { status: res.status, body: null };
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

const STALE_SNAPSHOT_STORAGE_KEY = 'shererp:live-snapshot-stale';

function invalidateOfflineSnapshot(): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(STALE_SNAPSHOT_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage quota/privacy errors
  }
}

function clearStaleSnapshotFlag(): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(STALE_SNAPSHOT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function isOfflineSnapshotStale(): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage?.getItem(STALE_SNAPSHOT_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export type SherErpWriteErrorHandler = (endpoint: string, message: string, status: number) => void;
let writeErrorHandler: SherErpWriteErrorHandler | null = null;
let suppressLiveWriteHooksDepth = 0;

export function setSherErpWriteErrorHandler(handler: SherErpWriteErrorHandler | null): void {
  writeErrorHandler = handler;
}

/**
 * Suppresses fire-and-forget live write hooks while committing a server-confirmed
 * record into a local UI store, preventing duplicate POSTs.
 */
export function withSuppressedLiveWriteHooks<T>(fn: () => T): T {
  suppressLiveWriteHooksDepth += 1;
  try {
    return fn();
  } finally {
    suppressLiveWriteHooksDepth = Math.max(0, suppressLiveWriteHooksDepth - 1);
  }
}

function sendOwnerWrite(
  endpoint: string,
  payload: Record<string, unknown>,
  queueOffline = false,
  onReject?: () => void,
): void {
  if (!liveModeActive || suppressLiveWriteHooksDepth > 0) return;
  const fetchImpl = activeFetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!activeIsOnline()) {
    if (queueOffline && activeSyncEngine) {
      void activeSyncEngine.enqueue({ endpoint, method: 'POST', payload });
    }
    return;
  }
  if (!fetchImpl) return;
  void fetchImpl(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  }).then(async (res) => {
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    if (res.ok && body.success !== false) {
      invalidateOfflineSnapshot();
      return;
    }
    const message = asString(body.message ?? body.error) || `Server rejected write (${res.status})`;
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[SherERP write failed]', endpoint, res.status, message);
    }
    if (onReject) {
      withSuppressedLiveWriteHooks(onReject);
    }
    writeErrorHandler?.(endpoint, message, res.status);
  }).catch(() => {
    if (queueOffline && activeSyncEngine) {
      void activeSyncEngine.enqueue({ endpoint, method: 'POST', payload });
    }
  });
}

function installWriteHooks(): void {
  setProductWriteHook((kind, product) => {
    const cleanPrice = (v: unknown) => {
      const n = Math.max(0, Number(v) || 0);
      return Number.isInteger(n) ? String(n) : n.toFixed(2);
    };
    const cleanInt = (v: unknown) => String(Math.max(0, Math.round(Number(v) || 0)));
    if (kind === 'upsert') {
      const payload = {
        operationId: crypto.randomUUID(),
        productId: product.id,
        name: product.name,
        nameBn: product.nameBn || '',
        sku: product.sku,
        barcode: product.sku || '',
        category: product.category,
        brand: product.brand || '',
        unit: product.unit,
        sellingPrice: cleanPrice(product.sellPrice),
        purchasePrice: cleanPrice(product.purchasePrice),
        listedPrice: product.sellPrice,
        savedPurchasePrice: product.purchasePrice,
        minStock: cleanInt(product.minStock),
        stock: String(Math.max(0, Number(product.stock) || 0)),
        openingStock: product.stock,
        ...(product.tileSpec ? { tileSpec: product.tileSpec } : {}),
      };
      if (liveModeActive && activeIsOnline()) {
        void sendOwnerJsonRequest<{ id?: string }>('/api/owner/products/create', payload).then(res => {
          if (!res.ok) {
            writeErrorHandler?.('/api/owner/products/create', res.message || `Could not save product (${res.status})`, res.status);
            return;
          }
          const createdId = res.data?.id;
          if (createdId && createdId !== product.id) {
            replaceProductPreviewId(product.id, createdId);
          }
        });
      } else {
        sendOwnerWrite('/api/owner/products/create', payload);
      }
    } else if (kind === 'update') {
      sendOwnerWrite('/api/owner/products/update', {
        productId: product.id,
        payload: {
          name: product.name,
          nameBn: product.nameBn || '',
          sku: product.sku,
          category: product.category,
          brand: product.brand || '',
          unit: product.unit,
          sellingPrice: product.sellPrice,
          purchasePrice: product.purchasePrice,
          minStock: product.minStock,
          tileSpec: product.tileSpec ?? null,
        },
      });
    } else if (kind === 'inventory') {
      sendOwnerWrite('/api/owner/products/adjust-stock', {
        productId: product.id,
        newStock: product.stock,
      });
    }
  });

  setPartyWriteHook((command: PartyPreviewCommand, nextState) => {
    const mapOpeningSide = (raw: unknown): 'receivable' | 'payable' =>
      raw === 'credit' || raw === 'payable' ? 'payable' : 'receivable';
    if (command.type === 'create-party') {
      const payload = {
        operationId: crypto.randomUUID(),
        displayName: command.party.name,
        nameBn: command.party.nameBn || '',
        phone: command.party.phone,
        address: command.party.area,
        roles: command.party.roles,
      };
      const localParty = nextState.parties.find(
        p => p.name === command.party.name && p.phone === command.party.phone,
      ) ?? nextState.parties[nextState.parties.length - 1];
      const nextPhoto = sanitizePartyPhotoDataUrl(command.party.image);
      const openings = Array.isArray(command.openings) ? command.openings.filter(o => o && Number(o.amount) > 0) : [];
      if (liveModeActive && activeIsOnline()) {
        void sendOwnerJsonRequest<{ partyId?: string }>('/api/owner/parties', payload).then(res => {
          if (!res.ok) {
            writeErrorHandler?.('/api/owner/parties', res.message || `Could not save party (${res.status})`, res.status);
            return;
          }
          const createdId = res.data?.partyId;
          if (!createdId) return;
          if (localParty?.id && localParty.id !== createdId) {
            replacePartyPreviewId(localParty.id, createdId);
          }
          if (nextPhoto) {
            hydratedPartyPhotosById.set(createdId, nextPhoto);
            sendOwnerWrite('/api/owner/parties/photo', {
              partyId: createdId,
              photoDataUrl: nextPhoto,
            });
          } else {
            hydratedPartyPhotosById.set(createdId, '');
          }
          for (const op of openings) {
            const side = mapOpeningSide((op as { side?: unknown; direction?: unknown }).side ?? (op as { direction?: unknown }).direction);
            sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(createdId)}/opening`, {
              role: op.relationship,
              side,
              direction: side,
              amount: op.amount,
              date: op.date,
              notes: op.note || '',
              note: op.note || '',
            });
          }
        });
      } else {
        sendOwnerWrite('/api/owner/parties', payload);
      }
    } else if (command.type === 'update-party') {
      sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(command.id)}/update`, {
        displayName: command.patch.name,
        phone: command.patch.phone,
        address: command.patch.area,
        roles: command.patch.roles,
      });
      if (Object.prototype.hasOwnProperty.call(command.patch, 'image')) {
        const nextPhoto = sanitizePartyPhotoDataUrl(command.patch.image);
        const prevPhoto = hydratedPartyPhotosById.get(command.id) ?? '';
        if (nextPhoto !== prevPhoto) {
          hydratedPartyPhotosById.set(command.id, nextPhoto);
          sendOwnerWrite('/api/owner/parties/photo', {
            partyId: command.id,
            photoDataUrl: nextPhoto,
          });
        }
      }
      const openings = Array.isArray(command.openings) ? command.openings.filter(o => o && Number(o.amount) > 0) : [];
      for (const op of openings) {
        const side = mapOpeningSide((op as { side?: unknown; direction?: unknown }).side ?? (op as { direction?: unknown }).direction);
        sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(command.id)}/opening`, {
          role: op.relationship,
          side,
          direction: side,
          amount: op.amount,
          date: op.date,
          notes: op.note || '',
          note: op.note || '',
        });
      }
    } else if (command.type === 'deactivate-party') {
      sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(command.id)}/delete`, {
        reason: 'Deactivated from Party directory',
      });
    } else if (command.type === 'add-note') {
      sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(command.partyId)}/notes`, {
        text: command.text,
        note: command.text,
        role: command.relationship,
      });
    } else if (command.type === 'edit-note') {
      const target = nextState.sources.find(s => s.id === command.sourceId);
      if (target?.partyId) {
        sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(target.partyId)}/notes/update`, {
          noteId: command.sourceId,
          text: command.text,
        });
      }
    } else if (command.type === 'delete-note') {
      const target = nextState.sources.find(s => s.id === command.sourceId);
      if (target?.partyId) {
        sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(target.partyId)}/notes/delete`, {
          noteId: command.sourceId,
        });
      }
    } else if (command.type === 'set-opening') {
      const side = mapOpeningSide(
        (command.payload as { side?: unknown; direction?: unknown }).side ??
        (command.payload as { direction?: unknown }).direction,
      );
      sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(command.payload.partyId)}/opening`, {
        role: command.payload.relationship,
        side,
        direction: side,
        amount: command.payload.amount,
        date: command.payload.date,
        notes: command.payload.note || '',
        note: command.payload.note || '',
      });
    } else if (command.type === 'record-payment') {
      const rec = command.payload as unknown as {
        partyId: string;
        relationship?: string;
        amount: number;
        date: string;
        note?: string;
        payments?: Array<{ method?: string; account?: string; accountId?: string; bankAccountId?: string; amount?: number }>;
      };
      const targetParty = nextState.parties.find(p => p.id === rec.partyId);
      const isSupplierOnly =
        rec.relationship === 'Supplier' ||
        (!rec.relationship && targetParty?.roles.includes('Supplier') && !targetParty?.roles.includes('Customer'));
      const sourceId = isSupplierOnly
        ? (targetParty?.sourceIds?.Supplier || rec.partyId)
        : (targetParty?.sourceIds?.Customer || rec.partyId);
      const paymentsWithBankId = (rec.payments || []).map((pm) => ({
        ...pm,
        ...(pm.bankAccountId || pm.accountId ? { bankAccountId: pm.bankAccountId || pm.accountId } : {}),
      }));
      if (isSupplierOnly) {
        sendOwnerWrite('/api/owner/parties/supplier-payments/split', {
          operationId: crypto.randomUUID(),
          supplierId: sourceId,
          partyId: rec.partyId,
          amount: rec.amount,
          date: rec.date,
          payments: paymentsWithBankId,
          note: rec.note,
        });
      } else {
        sendOwnerWrite('/api/owner/customers/receive-payment', {
          customerId: sourceId,
          partyId: rec.partyId,
          amount: rec.amount,
          date: rec.date,
          payments: paymentsWithBankId,
          note: rec.note,
        });
      }
    } else if (command.type === 'refund-credit') {
      const p = command.payload as unknown as { partyId: string; relationship?: string; amount: number; method: string; account?: string; accountId?: string; bankAccountId?: string; date: string; note?: string };
      const targetParty = nextState.parties.find(x => x.id === p.partyId);
      const customerSourceId = targetParty?.sourceIds?.Customer || p.partyId;
      sendOwnerWrite('/api/owner/customers/refund-advance', {
        customerId: customerSourceId,
        partyId: p.partyId,
        amount: p.amount,
        method: p.method,
        account: p.account || '',
        ...(p.bankAccountId || p.accountId ? { bankAccountId: p.bankAccountId || p.accountId } : {}),
        date: p.date,
        note: p.note || '',
      });
    } else if (command.type === 'reverse-source') {
      const target = nextState.sources.find(s => s.id === command.sourceId);
      if (target?.partyId && target.kind === 'opening') {
        const side = target.debit > 0 ? 'receivable' : 'payable';
        sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(target.partyId)}/opening`, {
          role: target.relationship,
          side,
          direction: side,
          amount: 0,
          date: target.date,
          notes: command.reason || 'Reversed opening balance',
          note: command.reason || 'Reversed opening balance',
        });
      } else if (target?.partyId) {
        sendOwnerWrite(`/api/owner/parties/${encodeURIComponent(target.partyId)}/notes`, {
          text: `[REVERSAL ${target.reference ?? target.id}] ${command.reason}`,
          note: `[REVERSAL ${target.reference ?? target.id}] ${command.reason}`,
          role: target.relationship,
        });
      }
    }
  });

  setSalesWriteHook((key, snap, prev) => {
    if (key === 'drafts') {
      if (snap.drafts.length > prev.drafts.length) {
        const added = snap.drafts.find(d => !prev.drafts.some(p => p.id === d.id)) ?? snap.drafts[0];
        if (added) sendOwnerWrite('/api/owner/pos/drafts', { ...added }, true);
      } else if (snap.drafts.length < prev.drafts.length) {
        const removed = prev.drafts.find(p => !snap.drafts.some(d => d.id === p.id));
        if (removed) {
          sendOwnerWrite('/api/owner/pos/drafts/delete', {
            draftId: removed.id,
            reason: 'Deleted from POS drafts',
          });
        }
      } else {
        const prevById = new Map(prev.drafts.map(d => [d.id, d]));
        const changed = snap.drafts.find(d => {
          const old = prevById.get(d.id);
          return old && JSON.stringify(old) !== JSON.stringify(d);
        });
        if (changed) {
          sendOwnerWrite('/api/owner/pos/drafts/update', {
            draftId: changed.id,
            payload: { ...changed },
          });
        }
      }
    } else if (key === 'invoices') {
      const prevById = new Map(prev.invoices.map(inv => [inv.id, inv]));
      const changed = snap.invoices.find(inv => {
        const old = prevById.get(inv.id);
        return old && JSON.stringify(old) !== JSON.stringify(inv);
      });
      if (changed) {
        sendOwnerWrite('/api/owner/sales/update', {
          invoiceId: changed.invoice,
          payload: {
            customerName: changed.party,
            discount: changed.discount,
            total: changed.total,
            paid: changed.paid,
            due: changed.due,
            payments: changed.payments,
            lines: changed.lines,
            note: changed.note || '',
          },
        });
      }
    } else if (key === 'returns' && snap.returns.length > prev.returns.length) {
      const added = snap.returns.find(r => !prev.returns.some(p => p.id === r.id));
      if (added) {
        const retRec = added as { refundAccountId?: string; bankAccountId?: string };
        const bankAccountId = retRec.refundAccountId || retRec.bankAccountId || '';
        sendOwnerWrite('/api/owner/returns/batch', {
          returnId: added.id,
          date: added.transactionDate || toIso(added.date),
          customerName: added.customer,
          invoices: added.invoices,
          items: added.items,
          amount: added.amount,
          settlement: added.settlement,
          refundMethod: added.refundMethod,
          refundAccount: added.refundAccount,
          ...(bankAccountId ? { bankAccountId } : {}),
        });
      }
    }
  });

  setPurchaseWriteHook(purchase => {
    const cartByProdId = new Map((purchase.cartSnapshot || []).map(c => [c.product.id, c]));
    const items = (purchase.inventoryLines && purchase.inventoryLines.length > 0)
      ? purchase.inventoryLines.map(l => {
          const snap = cartByProdId.get(l.productId);
          return {
            productId: l.productId,
            name: snap?.product?.name || l.productId,
            qty: l.quantity,
            unit: snap?.product?.unit || 'Pcs',
            unitCost: l.unitCost,
            sellingPrice: l.lotSellingPrice ?? 0,
          };
        })
      : (purchase.cartSnapshot || []).map(c => ({
          productId: c.product.id,
          name: c.product.name,
          qty: Number(c.smallQty || c.bigQty || 1) || 1,
          unit: c.product.unit || 'Pcs',
          unitCost: Number(c.cost) || 0,
          sellingPrice: Number(c.lotSellPrice) || 0,
        }));
    sendOwnerWrite('/api/owner/v2/purchases', {
      operationId: crypto.randomUUID(),
      purchaseId: purchase.id,
      date: purchase.transactionDate || purchase.businessDate || toIso(purchase.date),
      supplierId: purchase.supplierId || '',
      supplierName: purchase.supplier,
      supplierBillRef: purchase.memoNo || '',
      notes: purchase.notes || '',
      backdateReason: purchase.backdateReason || '',
      discount: purchase.discount ?? 0,
      total: purchase.total,
      paid: purchase.paid,
      payments: purchase.payments || [],
      extraCosts: purchase.extraCosts || [],
      items,
    });
  });

  setPurchaseMutateHook((event, next) => {
    if (event.kind === 'correction') {
      const cartByProdId = new Map((next.cartSnapshot || []).map(c => [c.product.id, c]));
      const items = (next.inventoryLines && next.inventoryLines.length > 0)
        ? next.inventoryLines.map(l => {
            const snap = cartByProdId.get(l.productId);
            return {
              productId: l.productId,
              name: snap?.product?.name || l.productId,
              qty: l.quantity,
              unit: snap?.product?.unit || 'Pcs',
              unitCost: l.unitCost ?? 0,
              sellingPrice: l.lotSellingPrice ?? 0,
              updateMasterSellingPrice: Boolean(l.updateMasterSellingPrice),
            };
          })
        : undefined;
      sendOwnerWrite('/api/owner/purchases/update', {
        purchaseId: next.ref || next.id,
        expectedVersion: next.version,
        payload: {
          supplierId: next.supplierId,
          supplierName: next.supplier,
          discount: next.discount ?? 0,
          total: next.total,
          paid: next.paid,
          payments: next.payments || [],
          extraCosts: next.extraCosts || [],
          supplierBillRef: next.memoNo || '',
          notes: next.notes || '',
          date: next.transactionDate || next.businessDate || toIso(next.date),
          reason: event.reason,
          ...(items ? { items } : {}),
        },
      });
    } else if (event.kind === 'payment' && next.supplierId) {
      sendOwnerWrite('/api/owner/v2/supplier-payments', {
        operationId: crypto.randomUUID(),
        supplierId: next.supplierId,
        supplierName: next.supplier,
        reference: next.ref || next.id,
        amount: event.amount,
        date: event.date,
        notes: event.reason,
        payments: event.payments || [],
      });
    } else if (event.kind === 'return') {
      const returnPayload = {
        operationId: crypto.randomUUID(),
        purchaseId: next.ref || next.id,
        date: event.date,
        reason: event.reason,
        amount: event.amount,
        refund: event.refund,
        settlement: event.settlement,
        supplierReimbursesLandedCost: Boolean(event.supplierReimbursesLandedCost),
        lines: event.lines || [],
      };
      if (liveModeActive && activeIsOnline()) {
        void sendOwnerJsonRequest<{
          returnId?: string;
          dueReduced?: number;
          excessRefund?: number;
          landedCostReversed?: number;
        }>('/api/owner/purchase-returns', returnPayload).then((res) => {
          if (!res.ok) {
            writeErrorHandler?.(
              '/api/owner/purchase-returns',
              res.message || `Could not save purchase return (${res.status})`,
              res.status,
            );
            return;
          }
          const realId = asString(res.data?.returnId);
          const patch = {
            ...(typeof res.data?.dueReduced === 'number' ? { dueReduction: res.data.dueReduced } : {}),
            ...(typeof res.data?.excessRefund === 'number' ? { refund: res.data.excessRefund } : {}),
            ...(typeof res.data?.landedCostReversed === 'number'
              ? { proratedLandedCostReversal: res.data.landedCostReversed }
              : {}),
          };
          if (realId || Object.keys(patch).length > 0) {
            replacePreviewPurchaseEventId(event.id, realId || event.id, patch);
          }
        });
      } else {
        sendOwnerWrite('/api/owner/purchase-returns', returnPayload);
      }
    }
  });

  setFinanceWriteHook((key, prev, next) => {
    const rollback = () => restoreFinancePreviewKey(key, prev);
    if (key === 'accounts') {
      const prevAcc = prev as FinanceAccount[];
      const nextAcc = next as FinanceAccount[];
      if (nextAcc.length > prevAcc.length) {
        const added = nextAcc.find(a => !prevAcc.some(p => p.id === a.id));
        if (added) {
          const payload = {
            accountName: added.name,
            bankName: added.institution || added.name,
            accountType: toD1MoneyAccountType(added.type),
            accountNumber: added.number || '',
            openingBalance: added.openingBalance,
          };
          if (liveModeActive && activeIsOnline()) {
            void sendOwnerJsonRequest<{ id?: string; accountId?: string }>('/api/owner/bank/accounts', payload).then(res => {
              if (!res.ok) {
                rollback();
                writeErrorHandler?.('/api/owner/bank/accounts', res.message || `Could not save account (${res.status})`, res.status);
                return;
              }
              const realId = asString(res.data?.id ?? res.data?.accountId);
              if (realId && realId !== added.id) replaceFinancePreviewId('accounts', added.id, realId);
              syncMoneyStoreFromFinancePreview();
            });
          } else {
            sendOwnerWrite('/api/owner/bank/accounts', payload, false, rollback);
          }
        }
      } else {
        const prevById = new Map(prevAcc.map(a => [a.id, a]));
        const changed = nextAcc.find(a => {
          const old = prevById.get(a.id);
          return old && (old.name !== a.name || old.status !== a.status || old.number !== a.number || old.institution !== a.institution);
        });
        if (changed) {
          const old = prevById.get(changed.id);
          if (old && old.status !== changed.status) {
            if (liveModeActive && activeIsOnline()) {
              void sendOwnerJsonRequest('/api/owner/bank/accounts/status', {
                bankAccountId: changed.id,
                status: changed.status,
              }).then(res => {
                if (!res.ok) {
                  rollback();
                  writeErrorHandler?.('/api/owner/bank/accounts/status', res.message || `Could not update account status (${res.status})`, res.status);
                  return;
                }
                syncMoneyStoreFromFinancePreview();
              });
            } else {
              sendOwnerWrite('/api/owner/bank/accounts/status', {
                bankAccountId: changed.id,
                status: changed.status,
              }, false, rollback);
            }
          } else {
            if (liveModeActive && activeIsOnline()) {
              void sendOwnerJsonRequest('/api/owner/bank/accounts/update', {
                bankAccountId: changed.id,
                payload: {
                  accountName: changed.name,
                  bankName: changed.institution || '',
                  accountNumber: changed.number || '',
                },
              }).then(res => {
                if (!res.ok) {
                  rollback();
                  writeErrorHandler?.('/api/owner/bank/accounts/update', res.message || `Could not update account (${res.status})`, res.status);
                  return;
                }
                syncMoneyStoreFromFinancePreview();
              });
            } else {
              sendOwnerWrite('/api/owner/bank/accounts/update', {
                bankAccountId: changed.id,
                payload: {
                  accountName: changed.name,
                  bankName: changed.institution || '',
                  accountNumber: changed.number || '',
                },
              }, false, rollback);
            }
          }
        }
      }
    } else if (key === 'people') {
      const prevPeople = prev as FinancePerson[];
      const nextPeople = next as FinancePerson[];
      if (nextPeople.length > prevPeople.length) {
        const added = nextPeople.find(p => !prevPeople.some(o => o.id === p.id));
        if (added) {
          const payload = {
            name: added.name,
            phone: added.phone || '',
            description: added.description || '',
            roles: added.roles,
          };
          if (liveModeActive && activeIsOnline()) {
            void sendOwnerJsonRequest<{ id?: string; personId?: string }>('/api/owner/finance/persons', payload).then(res => {
              if (!res.ok) {
                rollback();
                writeErrorHandler?.('/api/owner/finance/persons', res.message || `Could not save finance person (${res.status})`, res.status);
                return;
              }
              const realId = asString(res.data?.id ?? res.data?.personId);
              if (realId && realId !== added.id) replaceFinancePreviewId('people', added.id, realId);
            });
          } else {
            sendOwnerWrite('/api/owner/finance/persons', payload, false, rollback);
          }
        }
      } else {
        const prevById = new Map(prevPeople.map(p => [p.id, p]));
        const changed = nextPeople.find(p => {
          const old = prevById.get(p.id);
          return old && JSON.stringify(old) !== JSON.stringify(p);
        });
        if (changed) {
          const old = prevById.get(changed.id);
          if (old && old.status !== changed.status) {
            sendOwnerWrite('/api/owner/finance/persons/status', {
              personId: changed.id,
              status: changed.status,
            }, false, rollback);
          } else {
            sendOwnerWrite('/api/owner/finance/persons/update', {
              personId: changed.id,
              payload: {
                name: changed.name,
                phone: changed.phone || '',
                description: changed.description || '',
                roles: changed.roles,
                status: changed.status,
              },
            }, false, rollback);
          }
        }
      }
    } else if (key === 'transactions') {
      const prevTx = prev as Array<{ id: string }>;
      const nextTx = next as Array<Record<string, unknown> & { id: string }>;
      if (nextTx.length > prevTx.length) {
        const added = nextTx.find(t => !prevTx.some(o => o.id === t.id));
        if (added) {
          sendOwnerWrite('/api/owner/finance/transactions', { ...added }, false, rollback);
        }
      }
    }
  });

  setExpenseWriteHook((action, after, reason) => {
    const firstPayment = after.payments?.[0];
    const isCash = (firstPayment?.method ?? after.method) === 'Cash';
    let bankAccountId = '';
    if (!isCash) {
      const candidate = String(firstPayment?.account ?? '').trim();
      const matched = financeAccounts.find(a =>
        a.id !== 'acc-cash' && a.status !== 'Inactive' && (
          a.id === candidate ||
          (candidate && a.name.toLowerCase() === candidate.toLowerCase())
        ),
      ) ?? financeAccounts.find(a => a.id !== 'acc-cash' && a.status !== 'Inactive');
      if (matched) bankAccountId = matched.id;
    }
    const body = {
      date: after.transactionDate || toIso(after.date),
      category: after.category,
      categoryName: after.category,
      payee: after.payee,
      payeeName: after.payee,
      amount: after.amount,
      paid: after.paid,
      paymentMethod: isCash ? 'Cash' : 'Bank',
      ...(bankAccountId ? { bankAccountId } : {}),
      notes: after.note || reason,
    };
    if (action === 'create') {
      sendOwnerWrite('/api/owner/expenses', { expenseId: after.id, ...body });
    } else if (action === 'correct') {
      sendOwnerWrite('/api/owner/expenses/update', { expenseId: after.id, payload: body });
    }
  });

  setPurchaseDraftWriteHook((action, draft) => {
    if (action === 'save') {
      sendOwnerWrite('/api/owner/purchase-drafts', {
        draftId: draft.id,
        supplierId: draft.supplierId || '',
        supplierName: draft.supplierName || '',
        purchaseDate: draft.date ? toIso(draft.date) : '',
        discount: num(draft.discount, 0),
        paidAmount: (draft.payments || []).reduce((s, p) => s + num(p.amount, 0), 0),
        paymentMethod: 'Credit',
        notes: draft.notes || '',
        items: (draft.lines || []).map(l => ({
          productId: l.product?.id || l.id,
          name: l.product?.name || '',
          qty: num(l.quantity, 1),
          unit: l.unit || l.product?.unit || 'Pcs',
          unitPrice: num(l.unitCost, 0),
        })),
      });
    } else if (action === 'consume') {
      sendOwnerWrite('/api/owner/purchase-drafts/status', {
        draftId: draft.id,
        nextStatus: 'Deleted',
      });
    }
  });

  setProductImportWriteHook(plan => {
    if (!plan.creates.length) return;
    sendOwnerWrite('/api/owner/import/commit', {
      importKind: 'products',
      operationId: /^[a-f0-9-]{36}$/i.test(plan.sessionId) ? plan.sessionId : crypto.randomUUID(),
      fileName: 'hisabiq-products-import.csv',
      rows: plan.creates.map(entry => ({
        name: entry.product.name,
        unit: entry.product.unit || 'pcs',
        category: entry.product.category || 'General',
        brand: entry.product.brand || '',
        barcode: entry.product.sku || '',
        purchasePrice: String(entry.product.purchasePrice ?? 0),
        sellingPrice: String(entry.product.sellPrice ?? 0),
        minStock: String(entry.product.minStock ?? 0),
      })),
    });
  });

  recoveryStore.setRestoreHook(record => {
    const backendKind = record.kind === 'purchase-draft' ? 'purchase_draft' : record.kind;
    if (backendKind !== 'product' && backendKind !== 'purchase_draft') return;
    sendOwnerWrite('/api/owner/recycle-bin/restore', {
      kind: backendKind,
      recordId: record.sourceId,
    });
  });

  recoveryStore.setDeleteHook(record => {
    const kindToDeleteModule: Record<string, string> = {
      product: 'product',
      sale: 'sale',
      purchase: 'purchase',
      expense: 'expense',
      supplier: 'supplier',
      customer: 'customers',
      vendor: 'vendor',
      bank: 'bank',
      finance: 'finance',
    };
    if (record.kind === 'sales-draft') {
      sendOwnerWrite('/api/owner/pos/drafts/delete', {
        draftId: record.sourceId,
        reason: 'Moved to Recycle Bin',
      });
      return;
    }
    const moduleKey = kindToDeleteModule[record.kind];
    if (!moduleKey) return;
    sendOwnerWrite(`/api/owner/delete-engine/${encodeURIComponent(moduleKey)}`, {
      recordId: record.sourceId,
      reason: 'Deleted via HisabIQ UI',
    });
  });

  setVendorWriteHook((command: VendorPreviewCommand) => {
    if (command.type === 'record-sourcing') {
      sendOwnerWrite('/api/owner/vendors/receive-products', {
        vendorId: command.vendorPartyId,
        entryDate: command.source.date,
        note: command.source.reference || '',
        items: [{
          productId: command.source.productId,
          qty: command.source.baseQty,
          unitPrice: command.source.unitCostBasePaisa !== null ? command.source.unitCostBasePaisa / 100 : 0,
        }],
      });
    } else if (command.type === 'record-sourcing-memo') {
      sendOwnerWrite('/api/owner/vendors/receive-products', {
        vendorId: command.vendorPartyId,
        entryDate: command.date,
        note: command.reference || '',
        items: command.sources.map(s => ({
          productId: s.productId,
          qty: s.baseQty,
          unitPrice: s.unitCostBasePaisa !== null ? s.unitCostBasePaisa / 100 : 0,
        })),
      });
    } else if (command.type === 'issue-goods') {
      sendOwnerWrite('/api/owner/vendors/give-products', {
        vendorId: command.vendorPartyId,
        entryDate: command.source.date,
        note: command.source.reference || '',
        items: [{
          productId: command.source.productId,
          qty: command.source.baseQty,
          unitPrice: command.source.unitCostBasePaisa !== null ? command.source.unitCostBasePaisa / 100 : 0,
        }],
      });
    } else if (command.type === 'issue-goods-memo') {
      sendOwnerWrite('/api/owner/vendors/give-products', {
        vendorId: command.vendorPartyId,
        entryDate: command.date,
        note: command.reference || '',
        items: command.sources.map(s => ({
          productId: s.productId,
          qty: s.baseQty,
          unitPrice: s.unitCostBasePaisa !== null ? s.unitCostBasePaisa / 100 : 0,
        })),
      });
    } else if (command.type === 'settle-source') {
      const firstSplit = command.paymentSplits?.[0];
      const method = firstSplit?.method === 'Bank' || firstSplit?.method === 'Mobile Banking' ? 'Bank' : 'Cash';
      const bankAccountId = method === 'Bank' ? (firstSplit?.accountId || '') : '';
      const amountTk = command.amountPaisa !== null ? command.amountPaisa / 100 : 0;
      if ((command.kind === 'pay' || command.kind === 'pay-and-return') && amountTk > 0) {
        sendOwnerWrite('/api/owner/vendors/pay', {
          vendorId: command.vendorPartyId,
          amount: amountTk,
          method,
          bankAccountId,
          entryDate: command.date,
          note: command.reason || '',
        });
      }
      if (command.kind === 'return-to-vendor' || command.kind === 'pay-and-return') {
        const retItems = command.allocations
          .filter(a => (a.baseQty ?? 0) > 0)
          .map(a => ({ productId: a.sourceId, qty: a.baseQty ?? 1, unitPrice: a.amountPaisa ? a.amountPaisa / 100 : 0 }));
        if (retItems.length > 0) {
          sendOwnerWrite('/api/owner/vendors/return-products', {
            vendorId: command.vendorPartyId,
            entryDate: command.date,
            note: command.reason || '',
            items: retItems,
          });
        }
      }
      if (command.kind === 'receive-money' && amountTk > 0) {
        sendOwnerWrite('/api/owner/vendors/receive-payment', {
          vendorId: command.vendorPartyId,
          amount: amountTk,
          method,
          bankAccountId,
          entryDate: command.date,
          note: command.reason || '',
        });
      }
      if (command.kind === 'receive-goods') {
        const recItems = command.allocations
          .filter(a => (a.baseQty ?? 0) > 0)
          .map(a => ({ productId: a.sourceId, qty: a.baseQty ?? 1, unitPrice: a.amountPaisa ? a.amountPaisa / 100 : 0 }));
        if (recItems.length > 0) {
          sendOwnerWrite('/api/owner/vendors/receive-products', {
            vendorId: command.vendorPartyId,
            entryDate: command.date,
            note: command.reason || '',
            items: recItems,
          });
        }
      }
    } else if (command.type === 'clear-source-due') {
      const firstSplit = command.paymentSplits?.[0];
      const method = firstSplit?.method === 'Bank' || firstSplit?.method === 'Mobile Banking' ? 'Bank' : 'Cash';
      const bankAccountId = method === 'Bank' ? (firstSplit?.accountId || '') : '';
      if (command.cashPaisa > 0) {
        sendOwnerWrite('/api/owner/vendors/pay', {
          vendorId: command.vendorPartyId,
          amount: command.cashPaisa / 100,
          method,
          bankAccountId,
          entryDate: command.date,
          note: command.reason || '',
        });
      }
      if (command.returnBaseQty > 0) {
        sendOwnerWrite('/api/owner/vendors/return-products', {
          vendorId: command.vendorPartyId,
          entryDate: command.date,
          note: command.reason || '',
          items: [{ productId: command.sourceId, qty: command.returnBaseQty, unitPrice: 0 }],
        });
      }
    }
  });

  setQuotationWriteHook(action => {
    if (action.type === 'save') {
      const q = action.quote;
      sendOwnerWrite('/api/owner/quotations', {
        quoteId: q.id,
        number: q.number,
        date: q.date,
        validUntil: q.validUntil,
        partyId: q.partyId || '',
        customerName: q.customerName,
        customerPhone: q.customerPhone || '',
        discount: q.discount,
        note: q.note,
        lines: q.lines.map(l => ({
          productId: l.productId,
          name: l.name,
          unit: l.unit,
          quantity: l.quantity,
          price: l.price,
          ...(l.tileRequest ? { tileRequest: l.tileRequest } : {}),
        })),
      });
    } else if (action.type === 'status') {
      sendOwnerWrite('/api/owner/quotations/status', {
        quoteId: action.quoteId,
        status: action.status,
      });
    } else if (action.type === 'delete') {
      sendOwnerWrite('/api/owner/quotations/status', {
        quoteId: action.quoteId,
        status: 'Deleted',
      });
    }
  });
}

function toBackendWarrantyStatus(status?: WarrantyStatus): string | undefined {
  if (!status) return undefined;
  switch (status) {
    case 'Checking': return 'Diagnosing';
    case 'Sent to supplier':
    case 'Waiting supplier':
    case 'Received from supplier': return 'Sent to Supplier';
    case 'Ready for customer': return 'Ready for Pickup';
    case 'Resolved': return 'Delivered';
    case 'Rejected': return 'Rejected';
    default: return 'Received';
  }
}

function toBackendWarrantyRoute(route?: WarrantyRoute): string | undefined {
  if (!route) return undefined;
  if (route === 'Supplier') return 'Supplier Warranty';
  if (route === 'Manufacturer') return 'Direct Replacement';
  return 'In-House Repair';
}

export function persistSherErpWarrantyCaseCreate(item: WarrantyCase): void {
  sendOwnerWrite('/api/owner/warranty/cases', {
    customer: item.customer,
    phone: item.phone || '',
    invoice: item.invoice || '',
    productId: item.productId || '',
    product: item.product,
    serial: item.serial || '',
    issue: item.issue,
    route: toBackendWarrantyRoute(item.route) || 'In-House Repair',
    supplier: item.supplier || '',
    supplierRef: item.supplierRef || '',
    expectedDate: item.expectedDate ? toIso(item.expectedDate) : '',
  });
}

export function persistSherErpWarrantyCaseStatus(
  caseId: string,
  patch: Partial<WarrantyCase>,
  notes = '',
): void {
  const status = toBackendWarrantyStatus(patch.status);
  if (!status) return;
  sendOwnerWrite('/api/owner/warranty/cases/status', {
    caseId,
    status,
    ...(patch.route ? { route: toBackendWarrantyRoute(patch.route) } : {}),
    ...(patch.supplier !== undefined ? { supplier: patch.supplier || '' } : {}),
    ...(patch.supplierRef !== undefined ? { supplierRef: patch.supplierRef || '' } : {}),
    ...(patch.expectedDate ? { expectedDate: toIso(patch.expectedDate) } : {}),
    resolutionNotes: notes || patch.note || '',
  });
}

export function persistSherErpSerialRegister(payload: Record<string, unknown>): void {
  sendOwnerWrite('/api/owner/serials/register', payload);
}

export function persistSherErpSerialStatus(payload: Record<string, unknown>): void {
  sendOwnerWrite('/api/owner/serials/status', payload);
}

export function persistSherErpAlertAcknowledge(alertKey: string, snoozeMinutes = 0): void {
  sendOwnerWrite('/api/owner/alerts/acknowledge', {
    alertKey,
    snoozeMinutes,
  });
}

export type SherErpDuplicatePhoneMatch = {
  readonly partyId: string;
  readonly customerId: string;
  readonly displayName: string;
  readonly phone: string;
  readonly address: string;
  readonly roles: readonly string[];
  readonly willAddCustomerRole: boolean;
};

export type SherErpSaleForUpdateSnapshot = {
  readonly invoiceId: string;
  readonly date: string;
  readonly customerId?: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly customerAddress?: string;
  readonly notes?: string;
  readonly subtotal?: number;
  readonly discount?: number;
  readonly grandTotal: number;
  readonly paid?: number;
  readonly due?: number;
  readonly paymentMethod?: string;
  readonly payments?: Array<{ method: string; bankAccountId?: string; account?: string; amount: number }>;
  readonly activeReturnBatchIds?: string[];
  readonly originalSessionClosed?: boolean;
  readonly items: Array<{
    readonly lineNumber?: number;
    readonly productId: string;
    readonly productName: string;
    readonly unit: string;
    readonly quantity: number;
    readonly unitPrice: number;
    readonly unitCost?: number;
    readonly lineTotal: number;
    readonly serialNumber?: string;
    readonly lotId?: string;
    readonly alreadyReturnedQty?: number;
  }>;
};

export type SherErpPosSalePayload = {
  invoice: string;
  customerId?: string;
  linkExistingPartyId?: string;
  customer?: string;
  customerPhone?: string;
  customerAddress?: string;
  subtotal: number;
  discount: number;
  total: number;
  paid: number;
  tendered?: number;
  due: number;
  method: string;
  keepExcessAsAdvance?: boolean;
  returnCashChangeFromNonCash?: boolean;
  allowCashOverdraft?: boolean;
  requireCustomerForDue?: boolean;
  allowDuplicatePhone?: boolean;
  reason?: string;
  delivery?: {
    deliveryManPayeeId?: string;
    deliveryManName?: string;
    deliveryManPhone?: string;
    deliveryCost?: number;
    deliveryCostMode?: 'shop_owner' | 'customer_add' | 'customer_direct';
    saveDeliveryManAsPayee?: boolean;
    courierName?: string;
    bookingMemoNo?: string;
    deliveryAddress?: string;
    invoiceNote?: string;
  };
  payments?: Array<{
    method: string;
    account?: string;
    accountId?: string;
    bankAccountId?: string;
    depositAccountId?: string;
    amount: number;
  }>;
  lines: Array<{
    productId: string;
    name: string;
    soldBaseQuantity: number;
    unit: string;
    price: number;
    total: number;
    lotId?: string;
    serials?: readonly string[];
    tileRequest?: unknown;
    tileSnapshot?: unknown;
  }>;
};

function commitLocalPosSale(sale: SherErpPosSalePayload, authoritativeInvoice: string, isoDate: string): void {
  const method = mapPaymentMethod(sale.method);
  const newInvoice: SalesInvoice = {
    id: authoritativeInvoice,
    invoice: authoritativeInvoice,
    date: formatDisplayDate(isoDate),
    time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
    party: sale.customer || 'Walk-in customer',
    phone: sale.customerPhone,
    address: sale.customerAddress,
    items: sale.lines.length,
    subtotal: sale.subtotal,
    discount: sale.discount,
    rounding: 0,
    total: sale.total,
    paid: sale.paid,
    due: sale.due,
    method,
    status: sale.due === 0 ? 'Paid' : sale.paid > 0 ? 'Partial' : 'Due',
    payments: (sale.payments || []).map((p, idx) => ({
      id: `${authoritativeInvoice}-p${idx + 1}`,
      method: mapPaymentMethod(p.method),
      account: p.account,
      amount: p.amount,
    })),
    salesperson: hydratedSettings?.ownerName || 'Owner',
    lines: sale.lines.map((l, idx) => ({
      id: `${authoritativeInvoice}-l${idx + 1}`,
      productId: l.productId,
      name: l.name,
      quantity: String(l.soldBaseQuantity),
      unit: l.unit,
      returnableQuantity: l.soldBaseQuantity,
      soldBaseQuantity: l.soldBaseQuantity,
      price: l.price,
      total: l.total,
    })),
    transactionDate: isoDate,
  };
  salesInvoices.unshift(newInvoice);
  recentSales.unshift({
    id: newInvoice.id,
    invoice: newInvoice.invoice,
    date: newInvoice.date,
    time: newInvoice.time,
    party: newInvoice.party,
    items: newInvoice.items,
    total: newInvoice.total,
    paid: newInvoice.paid,
    method: newInvoice.method,
  });
  const cashIn = (sale.payments || [])
    .filter(p => p.method === 'Cash')
    .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  if (cashIn > 0) {
    const cashAcc = financeAccounts.find(a => a.id === 'CASH_DRAWER' || a.id === 'acc-cash');
    if (cashAcc) cashAcc.balance = Math.round((cashAcc.balance + cashIn) * 100) / 100;
  }
}

function buildPosSaleApiBody(sale: SherErpPosSalePayload, isoDate: string, isOffline: boolean): Record<string, unknown> {
  const effectivePaid =
    sale.keepExcessAsAdvance === true && typeof sale.tendered === 'number' && Number.isFinite(sale.tendered)
      ? sale.tendered
      : sale.paid;
  const normalizedPayments = (sale.payments || []).map((p) => {
    const explicitBankId = p.bankAccountId || p.accountId || '';
    return {
      ...p,
      ...(explicitBankId ? { bankAccountId: explicitBankId } : {}),
      ...(p.depositAccountId ? { depositAccountId: p.depositAccountId } : {}),
    };
  });
  return {
    operationId: crypto.randomUUID(),
    offlineInvoiceNumber: isOffline ? sale.invoice : undefined,
    allowNegativeStockReconcile: isOffline ? true : undefined,
    date: isoDate,
    customerId: sale.customerId || '',
    ...(sale.linkExistingPartyId ? { linkExistingPartyId: sale.linkExistingPartyId } : {}),
    customerName: sale.customer || 'Walk-in customer',
    customerPhone: sale.customerPhone || '',
    customerAddress: sale.customerAddress || '',
    subtotal: sale.subtotal,
    discount: sale.discount,
    total: sale.total,
    paid: effectivePaid,
    due: sale.due,
    ...(sale.keepExcessAsAdvance === true ? { keepExcessAsAdvance: true } : {}),
    ...(sale.returnCashChangeFromNonCash === true ? { returnCashChangeFromNonCash: true } : {}),
    ...(sale.allowCashOverdraft === true ? { allowCashOverdraft: true } : {}),
    ...(sale.requireCustomerForDue === true ? { requireCustomerForDue: true } : {}),
    ...(sale.allowDuplicatePhone === true ? { allowDuplicatePhone: true } : {}),
    ...(sale.delivery ? { delivery: sale.delivery } : {}),
    paymentMethod: sale.method,
    payments: normalizedPayments,
    items: sale.lines.map(l => ({
      productId: l.productId,
      name: l.name,
      qty: l.soldBaseQuantity,
      unit: l.unit,
      rate: l.price,
      lineTotal: l.total,
      ...(l.lotId ? { lotId: l.lotId } : {}),
      ...(l.tileRequest ? { tileRequest: l.tileRequest } : {}),
      ...(l.tileSnapshot ? { tileSnapshot: l.tileSnapshot } : {}),
      ...(l.serials && l.serials.length > 0 ? { serialNumber: l.serials[0] } : {}),
    })),
  };
}

/**
 * Server-First POS Sale V2: awaits D1 confirmation when online so rejected sales
 * (e.g. closed Cash Session, invalid stock) never insert ghost invoices.
 * When genuinely offline, enqueues cleanly in IndexedDB sync queue.
 */
export async function persistSherErpPosSale(
  sale: SherErpPosSalePayload,
): Promise<SherErpApiResult<{
  invoiceId?: string;
  customerId?: string;
  createdCustomer?: boolean;
  addedCustomerRole?: boolean;
  excessAdvance?: number;
  match?: SherErpDuplicatePhoneMatch;
  queuedOffline?: boolean;
}>> {
  const isoDate = new Date().toISOString().slice(0, 10);
  if (!activeIsOnline()) {
    const body = buildPosSaleApiBody(sale, isoDate, true);
    if (activeSyncEngine) {
      await activeSyncEngine.enqueue({ endpoint: '/api/owner/v2/sales', method: 'POST', payload: body });
    }
    commitLocalPosSale(sale, sale.invoice, isoDate);
    return { ok: true, status: 202, data: { invoiceId: sale.invoice, queuedOffline: true } };
  }
  const body = buildPosSaleApiBody(sale, isoDate, false);
  const res = await sendOwnerJsonRequest<{
    invoiceId?: string;
    id?: string;
    customerId?: string;
    createdCustomer?: boolean;
    addedCustomerRole?: boolean;
    excessAdvance?: number;
    match?: SherErpDuplicatePhoneMatch;
  }>('/api/owner/v2/sales', body);
  if (!res.ok) return res;
  const authoritativeInvoice = asString(res.data?.invoiceId ?? res.data?.id) || sale.invoice;
  commitLocalPosSale(sale, authoritativeInvoice, isoDate);
  for (const line of sale.lines) {
    if (!line.serials?.length) continue;
    for (const serialNumber of line.serials) {
      if (!serialNumber?.trim()) continue;
      persistSherErpSerialStatus({
        serialNumber: serialNumber.trim(),
        status: 'Sold',
        saleInvoiceId: authoritativeInvoice,
        customerName: sale.customer || 'Walk-in customer',
        customerPhone: sale.customerPhone || '',
        saleDate: isoDate,
      });
    }
  }
  return {
    ok: true,
    status: res.status,
    data: {
      invoiceId: authoritativeInvoice,
      customerId: asString(res.data?.customerId) || sale.customerId,
      createdCustomer: res.data?.createdCustomer === true,
      addedCustomerRole: res.data?.addedCustomerRole === true,
      excessAdvance: typeof res.data?.excessAdvance === 'number' ? res.data.excessAdvance : 0,
    },
  };
}

/** Fetches the authoritative historical V2/V1 sale snapshot for POS Edit Mode (Rule 7A). */
export async function fetchSherErpSaleForUpdate(
  invoiceId: string,
): Promise<SherErpApiResult<SherErpSaleForUpdateSnapshot>> {
  const id = String(invoiceId || '').trim();
  if (!id) return { ok: false, status: 400, message: 'Invoice ID is required.' };
  return sendOwnerGetJsonRequest<SherErpSaleForUpdateSnapshot>(
    `/api/owner/sales/${encodeURIComponent(id)}/for-update`,
  );
}

/** Atomically persists a live edited V2 Sale via POST /api/owner/sales/update (Rules 8A-12A). */
export async function persistSherErpSaleUpdate(
  invoiceId: string,
  sale: SherErpPosSalePayload,
): Promise<SherErpApiResult<{
  invoiceId?: string;
  logId?: string;
  customerId?: string;
  createdCustomer?: boolean;
  addedCustomerRole?: boolean;
  total?: number;
  paid?: number;
  due?: number;
  excessAdvance?: number;
  cashDelta?: number;
  match?: SherErpDuplicatePhoneMatch;
  returnBatchIds?: string[];
  lockedProductIds?: string[];
}>> {
  const id = String(invoiceId || '').trim();
  if (!id) return { ok: false, status: 400, message: 'Invoice ID is required.' };
  const effectivePaid =
    sale.keepExcessAsAdvance === true && typeof sale.tendered === 'number' && Number.isFinite(sale.tendered)
      ? sale.tendered
      : sale.paid;
  const payload: Record<string, unknown> = {
    reason: sale.reason || 'POS sale edit',
    customerId: sale.customerId || '',
    ...(sale.linkExistingPartyId ? { linkExistingPartyId: sale.linkExistingPartyId } : {}),
    customerName: sale.customer || 'Walk-in customer',
    customerPhone: sale.customerPhone || '',
    customerAddress: sale.customerAddress || '',
    discount: sale.discount,
    paid: effectivePaid,
    ...(sale.keepExcessAsAdvance === true ? { keepExcessAsAdvance: true } : {}),
    ...(sale.allowDuplicatePhone === true ? { allowDuplicatePhone: true } : {}),
    paymentMethod: sale.method,
    payments: sale.payments || [],
    items: sale.lines.map(l => ({
      productId: l.productId,
      name: l.name,
      qty: l.soldBaseQuantity,
      unit: l.unit,
      rate: l.price,
      lineTotal: l.total,
      ...(l.lotId ? { lotId: l.lotId } : {}),
      ...(l.serials && l.serials.length > 0 ? { serialNumber: l.serials[0] } : {}),
    })),
  };
  const res = await sendOwnerJsonRequest<{
    invoiceId?: string;
    logId?: string;
    customerId?: string;
    createdCustomer?: boolean;
    addedCustomerRole?: boolean;
    total?: number;
    paid?: number;
    due?: number;
    excessAdvance?: number;
    cashDelta?: number;
    match?: SherErpDuplicatePhoneMatch;
    returnBatchIds?: string[];
    lockedProductIds?: string[];
  }>('/api/owner/sales/update', { invoiceId: id, payload });
  if (!res.ok) return res;
  const existing = salesInvoices.find(inv => inv.invoice === id || inv.id === id);
  if (existing) {
    existing.party = sale.customer || 'Walk-in customer';
    if (res.data?.customerId || sale.customerId) {
      existing.partyId = asString(res.data?.customerId) || sale.customerId;
    }
    existing.phone = sale.customerPhone;
    existing.address = sale.customerAddress;
    existing.subtotal = sale.subtotal;
    existing.discount = sale.discount;
    existing.total = sale.total;
    existing.paid = sale.paid;
    existing.due = sale.due;
    existing.items = sale.lines.length;
    existing.method = mapPaymentMethod(sale.method);
    existing.status = sale.due <= 0 ? 'Paid' : sale.paid > 0 ? 'Partial' : 'Due';
    existing.payments = (sale.payments || []).map((p, idx) => ({
      id: `pay-${idx + 1}`,
      method: mapPaymentMethod(p.method),
      account: p.account || p.method,
      amount: p.amount,
    }));
    existing.lines = sale.lines.map((l, idx) => ({
      id: `${id}-L${idx + 1}`,
      productId: l.productId,
      name: l.name,
      sku: l.productId,
      quantity: `${l.soldBaseQuantity} ${l.unit}`,
      returnableQuantity: l.soldBaseQuantity,
      price: l.price,
      total: l.total,
    }));
  }
  return res;
}

export function notifySherErpSaleCompleted(sale: SherErpPosSalePayload): void {
  if (!liveModeActive) return;
  const isoDate = new Date().toISOString().slice(0, 10);
  commitLocalPosSale(sale, sale.invoice, isoDate);
  sendOwnerWrite('/api/owner/v2/sales', buildPosSaleApiBody(sale, isoDate, !activeIsOnline()), true);
  for (const line of sale.lines) {
    if (!line.serials?.length) continue;
    for (const serialNumber of line.serials) {
      if (!serialNumber?.trim()) continue;
      persistSherErpSerialStatus({
        serialNumber: serialNumber.trim(),
        status: 'Sold',
        saleInvoiceId: sale.invoice,
        customerName: sale.customer || 'Walk-in customer',
        customerPhone: sale.customerPhone || '',
        saleDate: isoDate,
      });
    }
  }
}

export function persistSherErpSaleVoidV2(invoiceId: string, reason = ''): void {
  sendOwnerWrite('/api/owner/v2/sales/void', {
    invoiceId,
    reason,
  });
}

export function persistSherErpReturnDelete(returnId: string, reason = ''): void {
  sendOwnerWrite('/api/owner/returns/delete', {
    returnId,
    reason,
  });
}

export interface SherErpApiResult<T = Record<string, unknown>> {
  readonly ok: boolean;
  readonly status: number;
  readonly code?: string;
  readonly data?: T;
  readonly message?: string;
}

async function sendOwnerJsonRequest<T = Record<string, unknown>>(
  endpoint: string,
  payload: Record<string, unknown> = {},
  method: 'POST' | 'GET' = 'POST',
): Promise<SherErpApiResult<T>> {
  if (!liveModeActive) return { ok: false, status: 0, message: 'Live mode is not active.' };
  const fetchImpl = activeFetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchImpl || !activeIsOnline()) {
    return { ok: false, status: 0, message: 'This action requires an active online connection.' };
  }
  try {
    const res = await fetchImpl(endpoint, {
      method,
      credentials: 'same-origin',
      headers: method === 'GET' ? { Accept: 'application/json' } : { 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(payload) }),
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const ok = res.ok && body.success !== false;
    if (ok) invalidateOfflineSnapshot();
    const extra: Record<string, unknown> = {};
    if (body.excessPaisa !== undefined) extra.excessPaisa = body.excessPaisa;
    if (body.openDuePaisa !== undefined) extra.openDuePaisa = body.openDuePaisa;
    if (body.existingPartyId !== undefined) extra.existingPartyId = body.existingPartyId;
    if (body.displayName !== undefined) extra.displayName = body.displayName;
    if (body.roles !== undefined) extra.roles = body.roles;
    const mergedData = Object.keys(extra).length > 0 && body.data && typeof body.data === 'object' ? { ...(body.data as Record<string, unknown>), ...extra } : Object.keys(extra).length > 0 ? extra : (body.data ?? body);
    return {
      ok,
      status: res.status,
      code: asString(body.code) || undefined,
      data: mergedData as T,
      message: asString(body.message ?? body.error) || undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

async function sendOwnerGetJsonRequest<T = Record<string, unknown>>(
  endpoint: string,
): Promise<SherErpApiResult<T>> {
  if (!liveModeActive) return { ok: false, status: 0, message: 'Live mode is not active.' };
  const fetchImpl = activeFetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetchImpl || !activeIsOnline()) {
    return { ok: false, status: 0, message: 'This action requires an active online connection.' };
  }
  try {
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const body = asRecord(await res.json().catch(() => null)) ?? {};
    const ok = res.ok && body.success !== false;
    return {
      ok,
      status: res.status,
      code: asString(body.code) || undefined,
      data: (body.data ?? body) as T,
      message: asString(body.message ?? body.error) || undefined,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

// --- Team / Staff Invites & Roles CRUD ---

export function inviteSherErpStaff(payload: {
  fullName: string;
  mobile: string;
  roleName: string;
}): Promise<SherErpApiResult<{
  shopId: string;
  userId: string;
  mobile: string;
  roleName: string;
  activationToken: string;
  expiresAtMs: number;
}>> {
  return sendOwnerJsonRequest('/api/owner/users/invite', payload);
}

export function reissueSherErpStaffInvite(userId: string): Promise<SherErpApiResult<{
  shopId: string;
  userId: string;
  activationToken: string;
  expiresAtMs: number;
}>> {
  return sendOwnerJsonRequest('/api/owner/users/reissue-invite', { userId });
}

export function updateSherErpStaffUser(
  userId: string,
  payload: { name: string; mobile: string; role: string },
): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/users/update', { userId, payload });
}

export function setSherErpStaffUserStatus(
  userId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/users/status', { userId, status });
}

export function deleteSherErpStaffUser(userId: string): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/users/delete', { userId });
}

export function resetSherErpStaffPassword(userId: string, password: string): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/users/reset-password', { userId, password });
}

export function createSherErpRole(payload: {
  name: string;
  permissions: Record<string, unknown>;
}): Promise<SherErpApiResult<{ id: string; name: string }>> {
  return sendOwnerJsonRequest('/api/owner/roles', payload);
}

export function updateSherErpRole(
  roleId: string,
  payload: { name: string; permissions: Record<string, unknown> },
): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/roles/update', { roleId, payload });
}

export function setSherErpRoleStatus(
  roleId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/roles/status', { roleId, status });
}

export function deleteSherErpRole(roleId: string): Promise<SherErpApiResult> {
  return sendOwnerJsonRequest('/api/owner/roles/delete', { roleId });
}

// --- Trusted Devices (Quick-PIN) ---

export async function setupSherErpTrustedDevicePin(input: {
  mobile: string;
  pin: string;
  deviceLabel?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  const res = await sendOwnerJsonRequest<Record<string, unknown>>('/api/owner/trusted-device/setup', {
    mobile: input.mobile,
    pin: input.pin,
    deviceLabel: input.deviceLabel || 'Trusted Browser',
  });
  if (res.ok && res.data && typeof res.data.deviceId === 'string') {
    const entry = {
      deviceId: res.data.deviceId,
      deviceLabel: String(res.data.deviceLabel || input.deviceLabel || 'Trusted Browser'),
      mobileKey: String(res.data.mobileKey || ''),
      expiresAtMs: Number(res.data.expiresAtMs || 0),
    };
    hydratedTrustedDevices = [
      ...hydratedTrustedDevices.filter(d => d.deviceId !== entry.deviceId),
      entry,
    ];
    notifySettingsSubscribers();
  }
  return res;
}

export async function revokeSherErpTrustedDevice(deviceId: string): Promise<SherErpApiResult> {
  const res = await sendOwnerJsonRequest('/api/owner/trusted-device/revoke', { deviceId });
  if (res.ok) {
    hydratedTrustedDevices = hydratedTrustedDevices.filter(d => d.deviceId !== deviceId);
    notifySettingsSubscribers();
  }
  return res;
}

// --- Invoice Logo Upload & Remove ---

export async function uploadSherErpInvoiceLogo(
  base64: string,
  mimeType: string,
): Promise<SherErpApiResult<{ dataUri: string }>> {
  const res = await sendOwnerJsonRequest<{ dataUri: string }>('/api/owner/settings/invoice-logo', {
    base64,
    mimeType,
  });
  if (res.ok && hydratedSettings) {
    hydratedSettings = { ...hydratedSettings, invoiceLogo: res.data?.dataUri || `data:${mimeType};base64,${base64}` };
    notifySettingsSubscribers();
  }
  return res;
}

export async function saveSherErpInvoiceDesignV2(
  design: InvoiceDesignSettings,
): Promise<SherErpApiResult<{ design: InvoiceDesignSettings }>> {
  const res = await sendOwnerJsonRequest<{ design: InvoiceDesignSettings }>('/api/owner/settings/invoice-design', {
    design,
  });
  if (res.ok && hydratedSettings) {
    const saved = res.data?.design ?? design;
    const nextPaper: 'A4' | '80 mm' | '58 mm' | 'Business Pad' =
      saved.paper === 'pad' ? 'Business Pad'
        : saved.paper === '58mm' ? '58 mm'
          : saved.paper === '80mm' ? '80 mm'
            : 'A4';
    const nextLanguage: 'English' | 'English + Bangla' | 'Bangla' =
      saved.lang === 'en' ? 'English' : saved.lang === 'bn' ? 'Bangla' : 'English + Bangla';
    hydratedSettings = {
      ...hydratedSettings,
      invoiceStudioDesign: saved,
      invoiceTemplate: saved.design,
      invoicePaper: nextPaper,
      invoiceLanguage: nextLanguage,
      invoiceFooter: saved.footer,
      showBangla: saved.lang !== 'en',
    };
    notifySettingsSubscribers();
  }
  return res;
}

export async function removeSherErpInvoiceLogo(): Promise<SherErpApiResult<{ removed: boolean }>> {
  const res = await sendOwnerJsonRequest<{ removed: boolean }>('/api/owner/settings/invoice-logo/remove', {});
  if (res.ok && hydratedSettings) {
    hydratedSettings = { ...hydratedSettings, invoiceLogo: '' };
    notifySettingsSubscribers();
  }
  return res;
}

export function persistSherErpSettingsSection(section: string, value: Record<string, unknown>): void {
  if (!liveModeActive) return;
  if (section === 'business') {
    const nextName = asString(value.name);
    const nextNameBn = asString(value.nameBn);
    const nextPhone = asString(value.phone);
    const nextPhone2 = asString(value.phone2);
    const nextEmail = asString(value.email);
    const nextDescription = asString(value.description ?? value.shopDescription);
    const nextAddress = asString(value.address);
    const nextLogo = asString(value.logo);
    const regional = asRecord(value.regional);
    const tax = asRecord(value.tax);

    const flatPatch: Record<string, string | number | boolean> = {};
    if (nextName) flatPatch['Shop Name'] = nextName;
    if (value.nameBn !== undefined) flatPatch['Shop Name Bangla'] = nextNameBn;
    if (value.phone !== undefined) flatPatch['Phone 1'] = nextPhone;
    if (value.phone2 !== undefined) flatPatch['Phone 2'] = nextPhone2;
    if (value.email !== undefined) flatPatch['Email'] = nextEmail;
    if (value.description !== undefined || value.shopDescription !== undefined) {
      flatPatch['Shop Description'] = nextDescription;
    }
    if (value.address !== undefined) flatPatch['Address'] = nextAddress;
    if (regional?.currencySymbol !== undefined) flatPatch['Currency Symbol'] = asString(regional.currencySymbol);
    if (regional?.currencyCode !== undefined) flatPatch['Currency Code'] = asString(regional.currencyCode);
    if (regional?.timezone !== undefined) flatPatch['Timezone'] = asString(regional.timezone);
    if (tax && typeof tax.rate === 'number' && Number.isFinite(tax.rate)) {
      flatPatch['Tax Percent'] = tax.rate;
    }

    if (Object.keys(flatPatch).length > 0) {
      sendOwnerWrite('/api/owner/settings', flatPatch);
    }

    const nextCategory = asString(value.businessCategory);
    let nextBusinessProfile = hydratedSettings?.businessProfile;
    if (nextCategory && nextCategory !== hydratedSettings?.businessCategory) {
      const currentProducts = hydratedSettings?.businessProfile?.products ?? {
        defaultUnit: 'Pcs',
        allocation: 'FIFO' as const,
        serial: 'Off' as const,
        warranty: false,
        warrantyMonths: 12,
        expiry: false,
        expiryDays: 30,
        tileByDefault: false,
      };
      nextBusinessProfile = {
        version: 1,
        businessCategory: nextCategory,
        products: currentProducts,
      };
      sendOwnerWrite('/api/owner/settings/business-profile', { profile: nextBusinessProfile });
    }

    const prevLogo = hydratedSettings?.invoiceLogo || '';
    if (hydratedSettings) {
      hydratedSettings = {
        ...hydratedSettings,
        shopName: nextName || hydratedSettings.shopName,
        shopNameBn: nextNameBn,
        businessCategory: nextCategory || hydratedSettings.businessCategory,
        businessProfile: nextBusinessProfile,
        phone: nextPhone,
        phone2: value.phone2 !== undefined ? nextPhone2 : hydratedSettings.phone2,
        email: value.email !== undefined ? nextEmail : hydratedSettings.email,
        shopDescription: (value.description !== undefined || value.shopDescription !== undefined)
          ? nextDescription
          : hydratedSettings.shopDescription,
        address: nextAddress,
        currencySymbol: regional?.currencySymbol !== undefined ? asString(regional.currencySymbol) : hydratedSettings.currencySymbol,
        currencyCode: regional?.currencyCode !== undefined ? asString(regional.currencyCode) : hydratedSettings.currencyCode,
        timezone: regional?.timezone !== undefined ? asString(regional.timezone) : hydratedSettings.timezone,
        taxPercent: tax && typeof tax.rate === 'number' ? tax.rate : hydratedSettings.taxPercent,
        invoiceLogo: nextLogo,
      };
      notifySettingsSubscribers();
    }
    const dataUriMatch = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(nextLogo);
    if (dataUriMatch && nextLogo !== prevLogo) {
      void uploadSherErpInvoiceLogo(dataUriMatch[2], dataUriMatch[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : dataUriMatch[1].toLowerCase());
    } else if (!nextLogo && prevLogo) {
      void removeSherErpInvoiceLogo();
    }
  } else if (section === 'invoices') {
    const design = asRecord(value.design);
    const content = asRecord(design?.content);
    const rawPaper = asString(design?.paper ?? value.paper);
    const nextPaper: 'A4' | '80 mm' | '58 mm' | 'Business Pad' =
      rawPaper === 'Business Pad'
        ? 'Business Pad'
        : rawPaper === '58 mm' || rawPaper === '58mm'
          ? '58 mm'
          : rawPaper === '80 mm' || rawPaper === '80mm'
            ? '80 mm'
            : 'A4';
    const nextLangRaw = asString(design?.language);
    const nextLanguage: 'English' | 'English + Bangla' | 'Bangla' =
      nextLangRaw === 'English'
        ? 'English'
        : nextLangRaw === 'Bangla'
          ? 'Bangla'
          : 'English + Bangla';
    const nextFooter = asString(design?.footer ?? value.footer);
    const nextShowBangla = design?.language !== undefined
      ? asString(design.language) !== 'English'
      : design?.lang !== undefined
        ? asString(design.lang) !== 'en'
        : Boolean(value.showBangla);
    const nextTemplate = asString(design?.template ?? design?.design) || hydratedSettings?.invoiceTemplate || 'Standard';
    const nextTitle = asString(design?.title ?? value.title);
    const nextTerms = asString(design?.terms ?? value.terms);
    const nextPaymentTermsText = asString(design?.paymentTermsText ?? value.paymentTermsText);
    const nextProprietorName = asString(design?.proprietorName ?? value.proprietorName);
    const hasBismillah = design?.showBismillah !== undefined || content?.bismillah !== undefined || value.showBismillah !== undefined;
    const nextShowBismillah = Boolean(design?.showBismillah ?? content?.bismillah ?? value.showBismillah);
    const hasSignature = design?.showSignature !== undefined || content?.signature !== undefined || value.showSignature !== undefined;
    const nextShowSignature = Boolean(design?.showSignature ?? content?.signature ?? value.showSignature);

    const profileTemplate = nextTemplate === 'Classic' || nextTemplate === 'Compact' ? nextTemplate : 'Standard';
    const profileLanguage = nextLanguage === 'English + Bangla' ? 'English + বাংলা' : nextLanguage;
    const profileChecks = {
      business: design?.showBusiness !== undefined ? Boolean(design.showBusiness) : true,
      customer: design?.showCustomer !== undefined ? Boolean(design.showCustomer) : true,
      sku: design?.showSku !== undefined ? Boolean(design.showSku) : false,
      discount: design?.showDiscount !== undefined ? Boolean(design.showDiscount) : true,
      payments: design?.showPayments !== undefined ? Boolean(design.showPayments) : true,
      due: design?.showDue !== undefined ? Boolean(design.showDue) : true,
      words: design?.showWords !== undefined ? Boolean(design.showWords) : true,
      signature: design?.showSignatures !== undefined ? Boolean(design.showSignatures) : true,
      warranty: design?.showWarranty !== undefined ? Boolean(design.showWarranty) : true,
    };
    const nextProfilePayload = {
      template: profileTemplate,
      paper: nextPaper,
      language: profileLanguage,
      checks: profileChecks,
    };
    const expectedRevision = hydratedSettings?.invoiceProfileRevision ?? null;
    if (hydratedSettings) {
      hydratedSettings = {
        ...hydratedSettings,
        invoicePaper: nextPaper,
        invoiceLanguage: nextLanguage,
        invoiceProfileChecks: profileChecks,
        invoiceFooter: nextFooter,
        showBangla: nextShowBangla,
        invoiceTemplate: profileTemplate,
        invoiceTitle: nextTitle || hydratedSettings.invoiceTitle,
        invoiceTerms: (design?.terms !== undefined || value.terms !== undefined) ? nextTerms : hydratedSettings.invoiceTerms,
        invoicePaymentTermsText: (design?.paymentTermsText !== undefined || value.paymentTermsText !== undefined)
          ? nextPaymentTermsText
          : hydratedSettings.invoicePaymentTermsText,
        invoiceProprietorName: (design?.proprietorName !== undefined || value.proprietorName !== undefined)
          ? nextProprietorName
          : hydratedSettings.invoiceProprietorName,
        invoiceShowBismillah: hasBismillah ? nextShowBismillah : hydratedSettings.invoiceShowBismillah,
        invoiceShowSignature: hasSignature ? nextShowSignature : hydratedSettings.invoiceShowSignature,
        showMultiRoleBalanceOnReceipts:
          typeof value.showMultiRoleBalanceOnReceipts === 'boolean'
            ? value.showMultiRoleBalanceOnReceipts
            : hydratedSettings.showMultiRoleBalanceOnReceipts,
      };
      notifySettingsSubscribers();
    }
    const receiptSize = nextPaper === '58 mm' ? '58mm' : nextPaper === '80 mm' ? '80mm' : 'A4';
    const invoiceFlatPatch: Record<string, string | boolean> = { 'Receipt Size': receiptSize };
    if (typeof value.showMultiRoleBalanceOnReceipts === 'boolean') {
      invoiceFlatPatch['Show Multi-Role Balance On Receipts'] = value.showMultiRoleBalanceOnReceipts;
    }
    if (design?.footer !== undefined || value.footer !== undefined) invoiceFlatPatch['Invoice Footer'] = nextFooter;
    if (design?.title !== undefined || value.title !== undefined) invoiceFlatPatch['Invoice Title'] = nextTitle;
    if (design?.terms !== undefined || value.terms !== undefined) invoiceFlatPatch['Invoice Terms'] = nextTerms;
    if (design?.paymentTermsText !== undefined || value.paymentTermsText !== undefined) {
      invoiceFlatPatch['Invoice Payment Terms Text'] = nextPaymentTermsText;
    }
    if (design?.proprietorName !== undefined || value.proprietorName !== undefined) {
      invoiceFlatPatch['Invoice Proprietor Name'] = nextProprietorName;
    }
    if (hasBismillah) invoiceFlatPatch['Invoice Show Bismillah'] = nextShowBismillah;
    if (hasSignature) invoiceFlatPatch['Invoice Show Signature'] = nextShowSignature;
    sendOwnerWrite('/api/owner/settings', invoiceFlatPatch);
    void sendOwnerJsonRequest<{ revision?: string }>('/api/owner/invoice-profile', {
      expectedRevision,
      profile: nextProfilePayload,
    }).then(res => {
      if (res.ok && res.data?.revision && hydratedSettings) {
        hydratedSettings = { ...hydratedSettings, invoiceProfileRevision: res.data.revision };
        notifySettingsSubscribers();
      }
    });
  } else if (section === 'sales') {
    const salesPatch: Record<string, number | boolean> = {};
    if (typeof value.discountLimit === 'number' && Number.isFinite(value.discountLimit)) {
      salesPatch['Default Discount'] = Math.max(0, Math.min(100, value.discountLimit));
    }
    if (typeof value.posShowPurchasePrice === 'boolean') {
      salesPatch['POS Show Purchase Price'] = value.posShowPurchasePrice;
    }
    if (typeof value.autoSaveCustomers === 'boolean') {
      salesPatch['Auto-Save Customers From All Sales'] = value.autoSaveCustomers;
    }
    if (typeof value.enableInstallments === 'boolean') {
      salesPatch['Enable Installments'] = value.enableInstallments;
    }
    if (typeof value.enableLocalDelivery === 'boolean') {
      salesPatch['Enable Local Delivery'] = value.enableLocalDelivery;
    }
    if (typeof value.enableCourierBookingMemo === 'boolean') {
      salesPatch['Enable Courier Booking Memo'] = value.enableCourierBookingMemo;
    }
    if (typeof value.enableDeliveryAddressNote === 'boolean') {
      salesPatch['Enable Delivery Address Note'] = value.enableDeliveryAddressNote;
    }
    if (Object.keys(salesPatch).length > 0) {
      sendOwnerWrite('/api/owner/settings', salesPatch);
      if (hydratedSettings) {
        hydratedSettings = {
          ...hydratedSettings,
          defaultDiscount: typeof salesPatch['Default Discount'] === 'number'
            ? salesPatch['Default Discount']
            : hydratedSettings.defaultDiscount,
          posShowPurchasePrice: typeof salesPatch['POS Show Purchase Price'] === 'boolean'
            ? salesPatch['POS Show Purchase Price']
            : hydratedSettings.posShowPurchasePrice,
          autoSaveCustomers: typeof salesPatch['Auto-Save Customers From All Sales'] === 'boolean'
            ? salesPatch['Auto-Save Customers From All Sales']
            : hydratedSettings.autoSaveCustomers,
          enableInstallments: typeof salesPatch['Enable Installments'] === 'boolean'
            ? salesPatch['Enable Installments']
            : hydratedSettings.enableInstallments,
          enableLocalDelivery: typeof salesPatch['Enable Local Delivery'] === 'boolean'
            ? salesPatch['Enable Local Delivery']
            : hydratedSettings.enableLocalDelivery,
          enableCourierBookingMemo: typeof salesPatch['Enable Courier Booking Memo'] === 'boolean'
            ? salesPatch['Enable Courier Booking Memo']
            : hydratedSettings.enableCourierBookingMemo,
          enableDeliveryAddressNote: typeof salesPatch['Enable Delivery Address Note'] === 'boolean'
            ? salesPatch['Enable Delivery Address Note']
            : hydratedSettings.enableDeliveryAddressNote,
        };
        notifySettingsSubscribers();
      }
    }
  } else if (section === 'products') {
    const productsPatch: Record<string, number | string> = {};
    if (typeof value.lowStockThreshold === 'number' && Number.isFinite(value.lowStockThreshold)) {
      productsPatch['Low Stock Threshold'] = Math.max(0, Math.round(value.lowStockThreshold));
    } else if (typeof value.lowStock === 'boolean') {
      productsPatch['Low Stock Threshold'] = value.lowStock
        ? Math.max(1, hydratedSettings?.lowStockThreshold || 5)
        : 0;
    }
    if (
      value.lotSellingPriceMode === 'master_price' ||
      value.lotSellingPriceMode === 'per_lot_price' ||
      value.lotSellingPriceMode === 'latest_lot_price'
    ) {
      productsPatch['Lot Selling Price Mode'] = value.lotSellingPriceMode;
    }
    if (Object.keys(productsPatch).length > 0) {
      sendOwnerWrite('/api/owner/settings', productsPatch);
    }
    const prevProfile = hydratedSettings?.businessProfile;
    const nextProfile: SherErpHydratedBusinessProfile = {
      version: 1,
      businessCategory: prevProfile?.businessCategory || hydratedSettings?.businessCategory || 'Other',
      products: {
        defaultUnit: asString(value.defaultUnit) || prevProfile?.products.defaultUnit || 'Pcs',
        allocation: value.allocation === 'FEFO' ? 'FEFO' : 'FIFO',
        serial: value.serial === 'Required' ? 'Required' : value.serial === 'Optional' ? 'Optional' : 'Off',
        warranty: typeof value.warranty === 'boolean' ? value.warranty : Boolean(prevProfile?.products.warranty),
        warrantyMonths: typeof value.warrantyMonths === 'number' && Number.isFinite(value.warrantyMonths)
          ? Math.max(1, Math.round(value.warrantyMonths))
          : (prevProfile?.products.warrantyMonths ?? 12),
        expiry: typeof value.expiry === 'boolean' ? value.expiry : Boolean(prevProfile?.products.expiry),
        expiryDays: typeof value.expiryDays === 'number' && Number.isFinite(value.expiryDays)
          ? Math.max(0, Math.round(value.expiryDays))
          : (prevProfile?.products.expiryDays ?? 30),
        tileByDefault: typeof value.tileByDefault === 'boolean'
          ? value.tileByDefault
          : Boolean(prevProfile?.products.tileByDefault),
      },
    };
    sendOwnerWrite('/api/owner/settings/business-profile', { profile: nextProfile });
    if (hydratedSettings) {
      hydratedSettings = {
        ...hydratedSettings,
        lowStockThreshold: typeof productsPatch['Low Stock Threshold'] === 'number'
          ? productsPatch['Low Stock Threshold']
          : hydratedSettings.lowStockThreshold,
        lotSellingPriceMode:
          productsPatch['Lot Selling Price Mode'] === 'master_price' ||
          productsPatch['Lot Selling Price Mode'] === 'per_lot_price' ||
          productsPatch['Lot Selling Price Mode'] === 'latest_lot_price'
            ? productsPatch['Lot Selling Price Mode']
            : hydratedSettings.lotSellingPriceMode,
        businessCategory: nextProfile.businessCategory,
        businessProfile: nextProfile,
      };
      notifySettingsSubscribers();
    }
  } else if (section === 'purchases') {
    const purchasesPatch: Record<string, boolean> = {};
    if (typeof value.enablePurchaseExtraCosts === 'boolean') {
      purchasesPatch['Enable Purchase Extra Costs'] = value.enablePurchaseExtraCosts;
    }
    if (typeof value.showPurchaseLotSellingPrice === 'boolean') {
      purchasesPatch['Show Purchase Lot Selling Price'] = value.showPurchaseLotSellingPrice;
    }
    if (typeof value.enablePurchaseChequeAdvance === 'boolean') {
      purchasesPatch['Enable Purchase Cheque Advance'] = value.enablePurchaseChequeAdvance;
    }
    if (Object.keys(purchasesPatch).length > 0) {
      sendOwnerWrite('/api/owner/settings', purchasesPatch);
      if (hydratedSettings) {
        hydratedSettings = {
          ...hydratedSettings,
          enablePurchaseExtraCosts: typeof purchasesPatch['Enable Purchase Extra Costs'] === 'boolean'
            ? purchasesPatch['Enable Purchase Extra Costs']
            : hydratedSettings.enablePurchaseExtraCosts,
          showPurchaseLotSellingPrice: typeof purchasesPatch['Show Purchase Lot Selling Price'] === 'boolean'
            ? purchasesPatch['Show Purchase Lot Selling Price']
            : hydratedSettings.showPurchaseLotSellingPrice,
          enablePurchaseChequeAdvance: typeof purchasesPatch['Enable Purchase Cheque Advance'] === 'boolean'
            ? purchasesPatch['Enable Purchase Cheque Advance']
            : hydratedSettings.enablePurchaseChequeAdvance,
        };
        notifySettingsSubscribers();
      }
    }
  } else if (section === 'money') {
    const rawPatch: Record<string, unknown> = {};
    const nextBank = typeof value.defaultBankId === 'string'
      ? value.defaultBankId.trim()
      : (typeof value.defaultBank === 'string' ? value.defaultBank.trim() : '');
    const prevBank = (hydratedSettings?.defaultBankId ?? hydratedSettings?.defaultBankAccount ?? '').trim();
    if (nextBank !== prevBank && (nextBank !== '' || prevBank !== '')) {
      rawPatch['defaultBankId'] = nextBank;
    }
    const nextMobile = typeof value.defaultMobileId === 'string'
      ? value.defaultMobileId.trim()
      : (typeof value.defaultMobile === 'string' ? value.defaultMobile.trim() : '');
    const prevMobile = (hydratedSettings?.defaultMobileId ?? '').trim();
    if (nextMobile !== prevMobile && (nextMobile !== '' || prevMobile !== '')) {
      rawPatch['defaultMobileId'] = nextMobile;
    }
    if (Array.isArray(value.enabledPaymentMethods)) {
      const normalizedMethods = normalizeEnabledPaymentMethods(value.enabledPaymentMethods);
      const prevMethods = hydratedSettings?.enabledPaymentMethods
        ? normalizeEnabledPaymentMethods(hydratedSettings.enabledPaymentMethods)
        : undefined;
      if (!prevMethods || JSON.stringify(normalizedMethods) !== JSON.stringify(prevMethods)) {
        rawPatch['enabledPaymentMethods'] = normalizedMethods;
      }
    }
    if (typeof value.defaultMfsFeePercent === 'number' && Number.isFinite(value.defaultMfsFeePercent)) {
      const fee = Math.max(0, Math.min(25, Math.round(value.defaultMfsFeePercent * 1000) / 1000));
      if (fee !== hydratedSettings?.defaultMfsFeePercent) {
        rawPatch['defaultMfsFeePercent'] = fee;
      }
    }
    if (typeof value.backdateDays === 'number' && Number.isFinite(value.backdateDays)) {
      const days = Math.max(0, Math.min(3650, Math.trunc(value.backdateDays)));
      if (days !== hydratedSettings?.backdateDays) {
        rawPatch['backdateDays'] = days;
      }
    }
    if (typeof value.requireCustomerForDue === 'boolean') {
      if (value.requireCustomerForDue !== hydratedSettings?.requireCustomerForDue) {
        rawPatch['requireCustomerForDue'] = value.requireCustomerForDue;
      }
    }
    if (typeof value.dayBookEditableDays === 'number' && Number.isFinite(value.dayBookEditableDays)) {
      rawPatch['Day Book Editable Days'] = Math.max(0, Math.round(value.dayBookEditableDays));
    }
    if (typeof value.cashSession === 'boolean') {
      rawPatch['Require Cash Session'] = value.cashSession;
    }
    const moneyPatch = sanitizeSettingsForLiveSave(rawPatch, 'shererp');
    if (Object.keys(moneyPatch).length > 0) {
      const prevSettings = hydratedSettings;
      sendOwnerWrite('/api/owner/settings', moneyPatch, false, prevSettings ? () => {
        hydratedSettings = prevSettings;
        notifySettingsSubscribers();
      } : undefined);
      if (hydratedSettings) {
        hydratedSettings = {
          ...hydratedSettings,
          defaultBankId: typeof moneyPatch['defaultBankId'] === 'string'
            ? moneyPatch['defaultBankId']
            : hydratedSettings.defaultBankId,
          defaultBankAccount: typeof moneyPatch['defaultBankId'] === 'string'
            ? moneyPatch['defaultBankId']
            : hydratedSettings.defaultBankAccount,
          defaultMobileId: typeof moneyPatch['defaultMobileId'] === 'string'
            ? moneyPatch['defaultMobileId']
            : hydratedSettings.defaultMobileId,
          enabledPaymentMethods: Array.isArray(moneyPatch['enabledPaymentMethods'])
            ? (moneyPatch['enabledPaymentMethods'] as CanonicalPaymentMethod[])
            : hydratedSettings.enabledPaymentMethods,
          defaultMfsFeePercent: typeof moneyPatch['defaultMfsFeePercent'] === 'number'
            ? moneyPatch['defaultMfsFeePercent']
            : hydratedSettings.defaultMfsFeePercent,
          backdateDays: typeof moneyPatch['backdateDays'] === 'number'
            ? moneyPatch['backdateDays']
            : hydratedSettings.backdateDays,
          requireCustomerForDue: typeof moneyPatch['requireCustomerForDue'] === 'boolean'
            ? moneyPatch['requireCustomerForDue']
            : hydratedSettings.requireCustomerForDue,
          dayBookEditableDays: typeof moneyPatch['Day Book Editable Days'] === 'number'
            ? moneyPatch['Day Book Editable Days']
            : hydratedSettings.dayBookEditableDays,
          requireCashSession: typeof moneyPatch['Require Cash Session'] === 'boolean'
            ? moneyPatch['Require Cash Session']
            : hydratedSettings.requireCashSession,
        };
        notifySettingsSubscribers();
      }
    }
  }
}

export async function deleteSherErpPurchaseReturn(
  returnId: string,
  reason = '',
): Promise<{ ok: boolean; status: number; message?: string }> {
  const res = await sendOwnerJsonRequest<{ deleteId?: string; returnId?: string }>(
    '/api/owner/purchase-returns/delete',
    { returnId, reason },
  );
  return { ok: res.ok, status: res.status, message: res.message };
}

// --- Tier 2: Products Master Status, Categories, Units & Lot Cost Correction ---

export function setSherErpProductStatus(
  productId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult<{ productId: string; status: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/status', { productId, status });
}

export function createSherErpProductCategory(payload: {
  name: string;
  nameBn?: string;
}): Promise<SherErpApiResult<{ id: string; name: string; nameBn: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/categories', payload);
}

export function updateSherErpProductCategory(payload: {
  categoryId: string;
  name: string;
  nameBn?: string;
}): Promise<SherErpApiResult<{ id: string; name: string; nameBn: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/categories/update', payload);
}

export function setSherErpProductCategoryStatus(
  categoryId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult<{ id: string; status: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/categories/status', { categoryId, status });
}

export function deleteSherErpProductCategory(
  categoryId: string,
): Promise<SherErpApiResult<{ id: string; deleted: boolean }>> {
  return sendOwnerJsonRequest('/api/owner/products/categories/delete', { categoryId });
}

export function createSherErpProductUnit(payload: {
  name: string;
  nameBn?: string;
  shortName: string;
}): Promise<SherErpApiResult<{ id: string; name: string; nameBn: string; shortName: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/units', payload);
}

export function updateSherErpProductUnit(payload: {
  unitId: string;
  name: string;
  nameBn?: string;
  shortName: string;
}): Promise<SherErpApiResult<{ id: string; name: string; nameBn: string; shortName: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/units/update', payload);
}

export function setSherErpProductUnitStatus(
  unitId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult<{ id: string; status: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/units/status', { unitId, status });
}

export function deleteSherErpProductUnit(
  unitId: string,
): Promise<SherErpApiResult<{ id: string; deleted: boolean }>> {
  return sendOwnerJsonRequest('/api/owner/products/units/delete', { unitId });
}

export async function fetchSherErpProductStockHistory(
  productId: string,
  type = '',
): Promise<SherErpApiResult<StockMovement[]>> {
  const cleanProductId = String(productId || '').trim();
  const cleanType = String(type || '').trim();
  const res = await sendOwnerJsonRequest<{ movements?: unknown[]; history?: unknown[]; rows?: unknown[] }>(
    '/api/owner/products/history/query',
    {
      ...(cleanProductId ? { productId: cleanProductId } : {}),
      ...(cleanType ? { type: cleanType } : {}),
    },
  );
  if (!res.ok) {
    return { ok: false, status: res.status, message: res.message };
  }
  const rawList = Array.isArray(res.data?.movements)
    ? res.data.movements
    : Array.isArray(res.data?.history)
      ? res.data.history
      : Array.isArray(res.data?.rows)
        ? res.data.rows
        : [];
  const mapped: StockMovement[] = [];
  for (const entry of rawList) {
    const m = mapStockMovementRecord(entry, mapped.length);
    if (m) mapped.push(m);
  }
  return { ok: true, status: res.status, data: mapped };
}

export async function updateSherErpLotSellingPrice(payload: {
  lotId: string;
  newSellingPrice: number | string;
  reason?: string;
}): Promise<SherErpApiResult<{ lotId: string; unitSell: number }>> {
  const res = await sendOwnerJsonRequest<{ lotId: string; unitSell: number }>(
    '/api/owner/products/lots/update-price',
    payload,
  );
  if (res.ok) {
    const fallbackSell = Number(payload.newSellingPrice);
    const syncedSell =
      typeof res.data?.unitSell === 'number' && res.data.unitSell > 0
        ? res.data.unitSell
        : Number.isFinite(fallbackSell) && fallbackSell > 0
          ? fallbackSell
          : undefined;
    if (syncedSell !== undefined) {
      for (const lot of stockLots) {
        if (lot.id === payload.lotId) lot.sellingPrice = syncedSell;
      }
      updateStockLotInStore(payload.lotId, { sellingPrice: syncedSell });
    }
  }
  return res;
}

export async function correctSherErpLotCost(payload: {
  lotId: string;
  unitCost: number;
  reason?: string;
}): Promise<SherErpApiResult<{ correctedCount: number; historicalCogsDelta: number }>> {
  const res = await sendOwnerJsonRequest<{ correctedCount: number; historicalCogsDelta: number }>(
    '/api/owner/products/lots/correct-cost',
    payload,
  );
  if (res.ok) {
    hydratedUnpricedLots = hydratedUnpricedLots.filter(l => l.lotId !== payload.lotId);
    for (const lot of stockLots) {
      if (lot.id === payload.lotId) lot.unitCost = payload.unitCost;
    }
    updateStockLotInStore(payload.lotId, { unitCost: payload.unitCost });
  }
  return res;
}

export async function correctSherErpLotCosts(
  entries: Array<{ lotId: string; unitCost: number; reason?: string }>,
): Promise<SherErpApiResult<{ correctedCount: number; historicalCogsDelta: number }>> {
  const res = await sendOwnerJsonRequest<{ correctedCount: number; historicalCogsDelta: number }>(
    '/api/owner/products/lots/correct-costs',
    { entries },
  );
  if (res.ok) {
    const ids = new Set(entries.map(e => e.lotId));
    hydratedUnpricedLots = hydratedUnpricedLots.filter(l => !ids.has(l.lotId));
    for (const entry of entries) {
      for (const lot of stockLots) {
        if (lot.id === entry.lotId) lot.unitCost = entry.unitCost;
      }
      updateStockLotInStore(entry.lotId, { unitCost: entry.unitCost });
    }
  }
  return res;
}

// --- Tier 2: Cash Reconciliation ---

export function fetchSherErpCashReconciliationRows(): Promise<SherErpApiResult<unknown>> {
  return sendOwnerJsonRequest('/api/owner/cash-reconciliation/rows', {});
}

function normalizeCashReconPhase(phase: 'Opening' | 'Closing' | 'opening' | 'closing'): 'Opening' | 'Closing' {
  return String(phase).toLowerCase() === 'opening' ? 'Opening' : 'Closing';
}

export function fetchSherErpCashReconciliationCandidates(payload: {
  sessionId: string;
  phase: 'Opening' | 'Closing' | 'opening' | 'closing';
}): Promise<SherErpApiResult<unknown>> {
  return sendOwnerJsonRequest('/api/owner/cash-reconciliation/candidates', {
    ...payload,
    phase: normalizeCashReconPhase(payload.phase),
  });
}

export function saveSherErpCashReconciliationExplanation(payload: {
  sessionId: string;
  phase: 'Opening' | 'Closing' | 'opening' | 'closing';
  entryIds: string[];
}): Promise<SherErpApiResult<{ sessionId: string; phase: string }>> {
  return sendOwnerJsonRequest('/api/owner/cash-reconciliation/explain', {
    ...payload,
    phase: normalizeCashReconPhase(payload.phase),
  });
}

// --- Tier 2: Expense Categories & Payees CRUD ---

export function createSherErpExpenseCategory(payload: {
  name: string;
}): Promise<SherErpApiResult<{ id: string; name: string }>> {
  return sendOwnerJsonRequest('/api/owner/expenses/categories', payload);
}

export function updateSherErpExpenseCategory(
  categoryId: string,
  payload: { name: string },
): Promise<SherErpApiResult<{ id: string }>> {
  return sendOwnerJsonRequest('/api/owner/expenses/categories/update', { categoryId, payload });
}

export function setSherErpExpenseCategoryStatus(
  categoryId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult<{ id: string; status: string }>> {
  return sendOwnerJsonRequest('/api/owner/expenses/categories/status', { categoryId, status });
}

export function createSherErpExpensePayee(payload: {
  name: string;
  phone?: string;
}): Promise<SherErpApiResult<{ id: string; name: string }>> {
  return sendOwnerJsonRequest('/api/owner/expenses/payees', payload);
}

export function updateSherErpExpensePayee(
  payeeId: string,
  payload: { name: string; phone?: string },
): Promise<SherErpApiResult<{ id: string }>> {
  return sendOwnerJsonRequest('/api/owner/expenses/payees/update', { payeeId, payload });
}

export function setSherErpExpensePayeeStatus(
  payeeId: string,
  status: 'Active' | 'Inactive',
): Promise<SherErpApiResult<{ id: string; status: string }>> {
  return sendOwnerJsonRequest('/api/owner/expenses/payees/status', { payeeId, status });
}

// --- Tier 2: Party Advance Refund & Duplicate Match Search ---

export async function refundSherErpCustomerAdvance(payload: {
  customerId: string;
  amount?: number;
  method?: string;
  account?: string;
  bankAccountId?: string;
  payments?: readonly MultiLegPaymentInput[];
  date?: string;
  note?: string;
  operationId?: string;
  confirmCashOverdraft?: boolean;
}): Promise<SherErpApiResult<{ entryId: string; amount: number }>> {
  const liveAccounts = getMoneyAccountsSnapshot().accounts;
  const normalizedPayments = Array.isArray(payload.payments) && payload.payments.length > 0
    ? normalizeMultiLegPaymentPayload(payload.payments, liveAccounts)
    : undefined;
  const totalFromLegs = normalizedPayments?.reduce((s, p) => s + p.amount, 0);
  const body: Record<string, unknown> = {
    operationId: payload.operationId || crypto.randomUUID(),
    customerId: payload.customerId,
    ...(payload.date ? { date: payload.date } : {}),
    ...(payload.note !== undefined ? { note: payload.note } : {}),
    ...(payload.confirmCashOverdraft ? { confirmCashOverdraft: true } : {}),
    ...(normalizedPayments && normalizedPayments.length > 0
      ? {
          payments: normalizedPayments,
          amount: payload.amount ?? totalFromLegs,
        }
      : {
          amount: payload.amount ?? 0,
          method: payload.method || 'Cash',
          ...(payload.account ? { account: payload.account } : {}),
          ...(payload.bankAccountId ? { bankAccountId: payload.bankAccountId } : {}),
        }),
  };
  const res = await sendOwnerJsonRequest<{ entryId: string; amount: number }>(
    '/api/owner/customers/refund-advance',
    body,
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'parties', 'dashboard']);
  }
  return res;
}

/** Wave 2 Lane 2: Server-First multi-leg Supplier Advance Refund (`POST /api/owner/party-rules/supplier-advance-refund`). */
export async function refundSherErpSupplierAdvance(payload: {
  supplierId: string;
  payments: readonly MultiLegPaymentInput[];
  date?: string;
  note?: string;
  operationId?: string;
}): Promise<SherErpApiResult<{ paymentId?: string; amount?: number }>> {
  const liveAccounts = getMoneyAccountsSnapshot().accounts;
  const normalizedPayments = normalizeMultiLegPaymentPayload(payload.payments, liveAccounts);
  const res = await sendOwnerJsonRequest<{ paymentId?: string; amount?: number }>(
    '/api/owner/party-rules/supplier-advance-refund',
    {
      operationId: payload.operationId || crypto.randomUUID(),
      supplierId: payload.supplierId,
      payments: normalizedPayments,
      ...(payload.date ? { date: payload.date } : {}),
      ...(payload.note !== undefined ? { note: payload.note } : {}),
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'parties', 'dashboard']);
  }
  return res;
}

/**
 * Wave 2 Lane 2: Strictly routes advance refund by Party relationship (ADR-007 non-netting):
 * - `'Supplier'` -> `/api/owner/party-rules/supplier-advance-refund` using `sourceIds.Supplier`
 * - `'Customer'` -> `/api/owner/customers/refund-advance` using `sourceIds.Customer`
 */
export async function refundSherErpPartyAdvanceByRelationship(payload: {
  partyId: string;
  relationship: 'Customer' | 'Supplier';
  payments: readonly MultiLegPaymentInput[];
  date?: string;
  note?: string;
  operationId?: string;
  confirmCashOverdraft?: boolean;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  const party = getPartyPreviewSnapshot().parties.find((p) => p.id === payload.partyId);
  if (payload.relationship === 'Supplier') {
    const supplierId = party?.sourceIds?.Supplier || payload.partyId;
    return refundSherErpSupplierAdvance({
      supplierId,
      payments: payload.payments,
      date: payload.date,
      note: payload.note,
      operationId: payload.operationId,
    }) as Promise<SherErpApiResult<Record<string, unknown>>>;
  }
  const customerId = party?.sourceIds?.Customer || payload.partyId;
  return refundSherErpCustomerAdvance({
    customerId,
    payments: payload.payments,
    date: payload.date,
    note: payload.note,
    operationId: payload.operationId,
    confirmCashOverdraft: payload.confirmCashOverdraft,
  }) as Promise<SherErpApiResult<Record<string, unknown>>>;
}

/** S35: Non-transactional pre-print Courier / Booking Memo / Delivery Address / Invoice Note update. */
export function persistSherErpSaleDeliveryNote(payload: {
  invoiceId: string;
  expectedVersion?: number;
  operationId?: string;
  courierName?: string;
  bookingMemoNo?: string;
  deliveryAddress?: string;
  invoiceNote?: string;
}): Promise<SherErpApiResult<{
  invoiceId: string;
  version: number;
  courierName: string;
  bookingMemoNo: string;
  deliveryAddress: string;
  invoiceNote: string;
}>> {
  return sendOwnerJsonRequest('/api/owner/v2/sales/delivery-note', {
    operationId: payload.operationId || crypto.randomUUID(),
    ...payload,
  });
}

/** S17: Apply Customer Store Credit / Advance to an open Due invoice. */
export function applySherErpStoreCreditToInvoice(payload: {
  customerId: string;
  invoiceId: string;
  amount: number;
  payDate?: string;
  note?: string;
}): Promise<SherErpApiResult<{ entryId?: string; appliedAmount?: number }>> {
  return sendOwnerJsonRequest('/api/owner/customers/store-credits/apply', {
    operationId: crypto.randomUUID(),
    ...payload,
  });
}

/** S17: Void / reverse a Customer Advance Refund entry. */
export function voidSherErpCustomerAdvanceRefund(payload: {
  entryId: string;
  reason?: string;
}): Promise<SherErpApiResult<{ entryId?: string; voided?: boolean }>> {
  return sendOwnerJsonRequest('/api/owner/customers/refund-advance/void', {
    operationId: crypto.randomUUID(),
    ...payload,
  });
}

/** S26/S31: Live D1 Installments API helpers (gracefully return empty/404 until SB-SALES-03 lands). */
export async function fetchSherErpInstallments(): Promise<SherErpApiResult<{ agreements?: unknown[] }>> {
  try {
    const res = await fetch('/api/owner/installments', { credentials: 'include' });
    const json = await res.json().catch(() => null) as { success?: boolean; data?: { agreements?: unknown[] }; message?: string } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, status: res.status, message: json?.message || 'Installments endpoint unavailable.' };
    }
    return { ok: true, status: res.status, data: json.data ?? { agreements: [] } };
  } catch {
    return { ok: false, status: 0, message: 'Network unavailable.' };
  }
}

export async function fetchSherErpInstallmentDetail(
  agreementId: string,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  const cleanId = encodeURIComponent(String(agreementId || '').trim());
  if (!cleanId) return { ok: false, status: 400, message: 'Agreement ID required.' };
  try {
    const res = await fetch(`/api/owner/installments/${cleanId}`, { credentials: 'include' });
    const json = await res.json().catch(() => null) as { success?: boolean; data?: Record<string, unknown>; message?: string } | null;
    if (!res.ok || !json?.success) {
      return { ok: false, status: res.status, message: json?.message || 'Installment detail unavailable.' };
    }
    return { ok: true, status: res.status, data: json.data ?? {} };
  } catch {
    return { ok: false, status: 0, message: 'Network unavailable.' };
  }
}

export function postSherErpInstallmentAction(
  path:
    | '/api/owner/installments'
    | '/api/owner/installments/receipts'
    | '/api/owner/installments/receipts/reverse'
    | '/api/owner/installments/reschedule'
    | '/api/owner/installments/settle'
    | '/api/owner/installments/return-adjustment',
  payload: Record<string, unknown>,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(path, {
    operationId: crypto.randomUUID(),
    ...payload,
  });
}

/** S26/S31: Fetch live D1 installment agreements and hydrate UI store cleanly without breaking pre-0041 shops. */
export async function refreshSherErpInstallments(): Promise<boolean> {
  if (!liveModeActive) return false;
  const res = await fetchSherErpInstallments();
  if (!res.ok) return false;
  const rawAgreements = Array.isArray(res.data?.agreements) ? res.data.agreements : [];
  const hydrated = rawAgreements
    .map((item) => mapServerInstallmentAgreement(item))
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  hydrateInstallmentStore(hydrated);
  return true;
}

export function searchSherErpPartyMatches(payload: {
  name?: string;
  phone?: string;
}): Promise<SherErpApiResult<unknown>> {
  return sendOwnerJsonRequest('/api/owner/parties/matches', payload);
}

// --- P1: Quotations & Cheque Register ---

export function saveSherErpQuotation(payload: Record<string, unknown>): Promise<SherErpApiResult<{
  quoteId: string;
  number: string;
  total: number;
}>> {
  return sendOwnerJsonRequest('/api/owner/quotations', payload);
}

export function transitionSherErpQuotationStatus(
  quoteId: string,
  status: string,
): Promise<SherErpApiResult<{ quoteId: string; quoteStatus: string }>> {
  return sendOwnerJsonRequest('/api/owner/quotations/status', { quoteId, status });
}

export async function convertSherErpQuotationToSaleV2(payload: {
  quoteId: string;
  paymentMethod?: string;
  paid?: number;
  payments?: Array<{ method: string; bankAccountId?: string; amount: number }>;
  date?: string;
  notes?: string;
}): Promise<SherErpApiResult<{
  quoteId: string;
  invoiceId: string;
  total: number;
  paid: number;
  due: number;
}>> {
  const res = await sendOwnerJsonRequest<{
    quoteId: string;
    invoiceId: string;
    total: number;
    paid: number;
    due: number;
  }>('/api/owner/quotations/convert', payload);
  if (res.ok && res.data?.invoiceId) {
    markQuotationConverted(payload.quoteId, res.data.invoiceId);
  }
  return res;
}

export function createSherErpCheque(payload: {
  chequeId?: string;
  operationId?: string;
  direction: ChequeDirection;
  chequeNumber: string;
  bank: string;
  branch?: string;
  accountHolder?: string;
  amount: number;
  party: string;
  partyId?: string;
  receivedOrIssuedDate?: string;
  chequeDate: string;
  depositAccountId?: string;
  depositAccount?: string;
  reference?: string;
  note?: string;
}): Promise<SherErpApiResult<{ chequeId: string; chequeStatus: string; amount: number }>> {
  return sendOwnerJsonRequest('/api/owner/cheques', {
    operationId: payload.operationId || crypto.randomUUID(),
    ...payload,
  });
}

export function updateSherErpCheque(
  chequeId: string,
  payload: Record<string, unknown>,
): Promise<SherErpApiResult<{ chequeId: string }>> {
  return sendOwnerJsonRequest('/api/owner/cheques/update', { chequeId, payload });
}

export function transitionSherErpChequeStatus(payload: {
  chequeId: string;
  nextStatus: ChequeStatus;
  depositAccountId?: string;
  depositAccount?: string;
  reason?: string;
}): Promise<SherErpApiResult<{ chequeId: string; chequeStatus: string; bankEntryId?: string }>> {
  return sendOwnerJsonRequest('/api/owner/cheques/status', payload);
}

// --- Tier 3: Authoritative D1 Reports, Daybook, Delete/Edit Engines, POS Drafts & Import ---

export function fetchSherErpReportsBootstrap(): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerGetJsonRequest('/api/owner/reports/bootstrap');
}

export function fetchSherErpSalesReport(filters: {
  from?: string;
  to?: string;
  search?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/reports/sales', filters);
}

export function fetchSherErpPurchaseReport(filters: {
  from?: string;
  to?: string;
  search?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/reports/purchase', filters);
}

export function fetchSherErpProfitReport(filters: {
  from?: string;
  to?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/reports/profit', filters);
}

export function fetchSherErpStockReport(): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerGetJsonRequest('/api/owner/reports/stock');
}

export function fetchSherErpCashBankReport(filters: {
  from?: string;
  to?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/reports/cash-bank', filters);
}

export function fetchSherErpBalanceSheetReport(filters: {
  asOf?: string;
} = {}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/reports/balance-sheet', filters);
}

export function persistSherErpStockAdjustment(payload: {
  productId: string;
  delta: number;
  reason?: string;
  movementType?: 'Opening' | 'Adjustment' | 'Damage' | 'Audit';
  note?: string;
}): Promise<SherErpApiResult<{ productId: string; stock: number; referenceId: string }>> {
  return sendOwnerJsonRequest('/api/owner/products/adjust-stock', {
    productId: payload.productId,
    delta: payload.delta,
    reason: payload.reason || 'Manual Adjustment',
    movementType: payload.movementType || 'Adjustment',
    note: payload.note || '',
  });
}

function buildExpenseApiBody(expense: Expense, reason = ''): Record<string, unknown> {
  const moneySnapshot = getMoneyAccountsSnapshot();
  const liveAccounts = moneySnapshot.accounts;
  const rawPayments = Array.isArray(expense.payments) && expense.payments.length > 0
    ? expense.payments
    : [];
  const firstPayment = rawPayments[0];
  const isCash = (firstPayment?.method ?? expense.method) === 'Cash';
  const normalizedPayments = rawPayments.map((p) => {
    const method = p.method || expense.method || 'Cash';
    const isLegCash = method === 'Cash';
    const explicitId = String((p as { accountId?: string; bankAccountId?: string }).bankAccountId || (p as { accountId?: string }).accountId || '').trim();
    const label = String(p.account ?? '').trim();
    if (isLegCash) {
      return { method: 'Cash', account: CASH_DRAWER_ID, amount: p.amount };
    }
    const matched = liveAccounts.find(a =>
      a.id !== 'acc-cash' && a.id !== CASH_DRAWER_ID && a.status !== 'Inactive' && (
        (explicitId && a.id === explicitId) ||
        (!explicitId && label && (a.id === label || a.name.toLowerCase() === label.toLowerCase()))
      ),
    );
    return {
      method,
      account: label || matched?.name || '',
      ...(matched ? { bankAccountId: matched.id } : (explicitId ? { bankAccountId: explicitId } : {})),
      amount: p.amount,
    };
  });
  let bankAccountId = '';
  if (!isCash) {
    const firstNorm = normalizedPayments[0] as { bankAccountId?: string } | undefined;
    bankAccountId = firstNorm?.bankAccountId || '';
  }
  return {
    date: expense.transactionDate || toIso(expense.date),
    category: expense.category,
    categoryName: expense.category,
    payee: expense.payee,
    payeeName: expense.payee,
    amount: expense.amount,
    paid: expense.paid,
    paymentMethod: isCash ? 'Cash' : (firstPayment?.method ?? expense.method ?? 'Bank'),
    ...(bankAccountId ? { bankAccountId } : {}),
    payments: normalizedPayments,
    notes: expense.note || reason,
  };
}

/**
 * Wave 2 Lane 2: Server-First unified Expense Voucher create (single or multi-line `EXP-`,
 * optional blank/free-text Payee, per-line Due & opt-in per-line/common multi-leg `payments[]`).
 * Inserts ZERO ghost rows on error and triggers coalesced cross-screen refresh on success.
 */
export async function persistSherErpExpense(
  input: ExpenseVoucherInput,
): Promise<SherErpApiResult<{ expenseId?: string; id?: string; paid?: number; due?: number }>> {
  const liveAccounts = getMoneyAccountsSnapshot().accounts;
  const body = buildUnifiedExpenseVoucherPayload(input, liveAccounts);
  const res = await sendOwnerJsonRequest<{ expenseId?: string; id?: string; paid?: number; due?: number }>(
    '/api/owner/expenses',
    body,
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
  }
  return res;
}

/** Wave 2 Lane 2: Server-First multi-leg `Pay Due` settlement (`POST /api/owner/expenses/pay-due`). */
export async function persistSherErpExpensePayDue(payload: {
  expenseId: string;
  payments: readonly MultiLegPaymentInput[];
  date?: string;
  notes?: string;
  operationId?: string;
  confirmCashOverdraft?: boolean;
}): Promise<SherErpApiResult<{ expenseId?: string; settlementId?: string; paid?: number; due?: number }>> {
  const liveAccounts = getMoneyAccountsSnapshot().accounts;
  const normalizedPayments = normalizeMultiLegPaymentPayload(payload.payments, liveAccounts);
  const res = await sendOwnerJsonRequest<{ expenseId?: string; settlementId?: string; paid?: number; due?: number }>(
    '/api/owner/expenses/pay-due',
    {
      operationId: payload.operationId || crypto.randomUUID(),
      expenseId: payload.expenseId,
      payments: normalizedPayments,
      ...(payload.date ? { date: payload.date } : {}),
      ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
      ...(payload.confirmCashOverdraft ? { confirmCashOverdraft: true } : {}),
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
  }
  return res;
}

/** Wave 2 Lane 2: Server-First individual `Pay Due` void (`POST /api/owner/expenses/pay-due/void`). */
export async function voidSherErpExpensePayDue(payload: {
  expenseId: string;
  settlementId: string;
  reason?: string;
}): Promise<SherErpApiResult<{ expenseId?: string; settlementId?: string; paid?: number; due?: number }>> {
  const res = await sendOwnerJsonRequest<{ expenseId?: string; settlementId?: string; paid?: number; due?: number }>(
    '/api/owner/expenses/pay-due/void',
    {
      expenseId: payload.expenseId,
      settlementId: payload.settlementId,
      reason: payload.reason || 'Void expense due payment',
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
  }
  return res;
}

/** Wave 2 Lane 2: Server-First multi-leg Sales Return (`POST /api/owner/returns/batch`). */
export async function persistSherErpSalesReturn(payload: {
  invoiceId?: string;
  invoices?: readonly unknown[];
  customerId?: string;
  date?: string;
  settlementMode?: 'standard' | 'due_first';
  refundMethod?: string;
  bankAccountId?: string;
  items?: readonly unknown[];
  payments?: readonly MultiLegPaymentInput[];
  reason?: string;
  operationId?: string;
  isFullReturn?: boolean;
  skipDeliveryDeduction?: boolean;
  confirmCashOverdraft?: boolean;
}): Promise<SherErpApiResult<{ batchId?: string; totalAmount?: number; dueReduced?: number; excessRefund?: number }>> {
  const liveAccounts = getMoneyAccountsSnapshot().accounts;
  const normalizedPayments = Array.isArray(payload.payments) && payload.payments.length > 0
    ? normalizeMultiLegPaymentPayload(payload.payments, liveAccounts)
    : undefined;
  const res = await sendOwnerJsonRequest<{ batchId?: string; totalAmount?: number; dueReduced?: number; excessRefund?: number }>(
    '/api/owner/returns/batch',
    {
      operationId: payload.operationId || crypto.randomUUID(),
      ...payload,
      ...(normalizedPayments ? { payments: normalizedPayments } : {}),
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'sales', 'parties', 'dashboard']);
  }
  return res;
}

/** Wave 2 Lane 2: Server-First multi-leg Purchase Return (`POST /api/owner/purchase-returns`). */
export async function persistSherErpPurchaseReturn(payload: {
  purchaseId: string;
  date?: string;
  refundMethod?: string;
  bankAccountId?: string;
  items: readonly unknown[];
  payments?: readonly MultiLegPaymentInput[];
  reason?: string;
  notes?: string;
  operationId?: string;
  supplierReimbursesLandedCost?: boolean;
  landedCostRefundMethod?: string;
  landedCostBankAccountId?: string;
}): Promise<SherErpApiResult<{ returnId?: string; totalAmount?: number; dueReduced?: number; excessRefund?: number }>> {
  const liveAccounts = getMoneyAccountsSnapshot().accounts;
  const normalizedPayments = Array.isArray(payload.payments) && payload.payments.length > 0
    ? normalizeMultiLegPaymentPayload(payload.payments, liveAccounts)
    : undefined;
  const res = await sendOwnerJsonRequest<{ returnId?: string; totalAmount?: number; dueReduced?: number; excessRefund?: number }>(
    '/api/owner/purchase-returns',
    {
      operationId: payload.operationId || crypto.randomUUID(),
      ...payload,
      ...(normalizedPayments ? { payments: normalizedPayments } : {}),
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'purchases', 'parties', 'dashboard']);
  }
  return res;
}

/**
 * Server-First Expense Create: awaits D1 confirmation before returning so the UI
 * never displays a ghost row when the server rejects (e.g. 409 insufficient drawer).
 */
export async function persistSherErpExpenseCreate(
  expense: Expense,
): Promise<SherErpApiResult<{ expenseId?: string; id?: string; paid?: number; due?: number }>> {
  const body = buildExpenseApiBody(expense);
  const res = await sendOwnerJsonRequest<{ expenseId?: string; id?: string; paid?: number; due?: number }>('/api/owner/expenses', {
    operationId: crypto.randomUUID(),
    expenseId: expense.id,
    ...body,
  });
  if (res.ok) {
    if (body.paymentMethod === 'Cash') {
      const cashAcc = financeAccounts.find(a => a.id === 'CASH_DRAWER' || a.id === 'acc-cash');
      if (cashAcc) cashAcc.balance = Math.round((cashAcc.balance - (Number(expense.paid ?? expense.amount) || 0)) * 100) / 100;
    }
    await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
  }
  return res;
}

/** Server-First Expense Update: awaits D1 confirmation before mutating local store. */
export async function persistSherErpExpenseUpdate(
  expense: Expense,
  reason = '',
): Promise<SherErpApiResult<{ expenseId?: string; paid?: number; due?: number }>> {
  const res = await sendOwnerJsonRequest<{ expenseId?: string; paid?: number; due?: number }>('/api/owner/expenses/update', {
    expenseId: expense.id,
    payload: buildExpenseApiBody(expense, reason),
  });
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
  }
  return res;
}

/** Server-First Purchase V2 Create: awaits D1 confirmation and returns authoritative PUR-V2 ID. */
export async function persistSherErpPurchaseCreate(
  purchase: Purchase,
): Promise<SherErpApiResult<{ purchaseId?: string; total?: number; paid?: number }>> {
  const cartByProdId = new Map((purchase.cartSnapshot || []).map(c => [c.product.id, c]));
  const items = (purchase.inventoryLines && purchase.inventoryLines.length > 0)
    ? purchase.inventoryLines.map(l => {
        const snap = cartByProdId.get(l.productId);
        return {
          productId: l.productId,
          name: snap?.product?.name || l.productId,
          qty: l.quantity,
          unit: snap?.product?.unit || 'Pcs',
          unitCost: l.unitCost,
          sellingPrice: l.lotSellingPrice ?? 0,
          updateMasterSellingPrice: Boolean(l.updateMasterSellingPrice),
        };
      })
    : (purchase.cartSnapshot || []).map(c => ({
        productId: c.product.id,
        name: c.product.name,
        qty: Number(c.smallQty || c.bigQty || 1) || 1,
        unit: c.product.unit || 'Pcs',
        unitCost: Number(c.cost) || 0,
        sellingPrice: Number(c.lotSellPrice) || 0,
        updateMasterSellingPrice: Boolean(c.updateMasterSellingPrice),
      }));
  const res = await sendOwnerJsonRequest<{ purchaseId?: string; total?: number; paid?: number }>(
    '/api/owner/v2/purchases',
    {
      operationId: crypto.randomUUID(),
      purchaseId: purchase.id,
      date: purchase.transactionDate || purchase.businessDate || toIso(purchase.date),
      supplierId: purchase.supplierId || '',
      supplierName: purchase.supplier,
      supplierBillRef: purchase.memoNo || '',
      notes: purchase.notes || '',
      backdateReason: purchase.backdateReason || '',
      discount: purchase.discount ?? 0,
      total: purchase.total,
      paid: purchase.paid,
      payments: purchase.payments || [],
      extraCosts: purchase.extraCosts || [],
      items,
    },
  );
  if (res.ok) {
    const cashPaid = (purchase.payments || [])
      .filter(p => p.method === 'Cash')
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const extraCash = (purchase.extraCosts || [])
      .filter(ec => ec.method === 'Cash')
      .reduce((sum, ec) => sum + (Number(ec.amount) || 0), 0);
    if (cashPaid + extraCash > 0) {
      const cashAcc = financeAccounts.find(a => a.id === 'CASH_DRAWER' || a.id === 'acc-cash');
      if (cashAcc) cashAcc.balance = Math.round((cashAcc.balance - (cashPaid + extraCash)) * 100) / 100;
    }
  }
  return res;
}

/** Server-First Purchase V2 Delete / Void with sold-lot, active-return, cleared-cheque & lockDate guards. */
export function deleteSherErpPurchaseV2(
  purchaseId: string,
  reason = '',
  overrideLockDate = false,
): Promise<SherErpApiResult<{ purchaseId?: string; deleted?: boolean }>> {
  return sendOwnerJsonRequest('/api/owner/v2/purchases/delete', {
    purchaseId,
    reason,
    overrideLockDate,
  });
}

/**
 * Quick "Add Owner Cash" escape hatch: ensures an active Owner finance person exists
 * and posts a real Owner Deposit into the open Cash Session drawer so the user can
 * immediately retry a Cash expense or purchase without leaving the dialog.
 */
export async function persistSherErpQuickOwnerCashIn(
  amount: number,
  note = 'Quick Owner Cash top-up',
): Promise<SherErpApiResult<{ financeId?: string; personId?: string }>> {
  const cleanAmt = Math.round((Number(amount) || 0) * 100) / 100;
  if (!Number.isFinite(cleanAmt) || cleanAmt <= 0) {
    return { ok: false, status: 400, message: 'Enter a positive cash amount.' };
  }
  let ownerPerson = financePeople.find(
    p => p.status !== 'Inactive' && p.roles.some(r => r.toLowerCase() === 'owner'),
  );
  if (!ownerPerson) {
    const created = await sendOwnerJsonRequest<{ id?: string; personId?: string; name?: string }>(
      '/api/owner/finance/persons',
      {
        name: 'Shop Owner',
        roles: ['Owner'],
        phone: '',
        description: 'Owner capital account for quick cash drawer top-ups',
      },
    );
    if (!created.ok) {
      return { ok: false, status: created.status, message: created.message || 'Could not create Owner capital account.' };
    }
    const newId = asString(created.data?.id ?? created.data?.personId);
    if (!newId) {
      return { ok: false, status: 500, message: 'Owner capital account ID missing from server response.' };
    }
    ownerPerson = {
      id: newId,
      name: asString(created.data?.name) || 'Shop Owner',
      roles: ['Owner'],
      phone: '',
      status: 'Active',
      notes: 'Owner capital account for quick cash drawer top-ups',
    };
    financePeople.push(ownerPerson);
  }
  const todayIso = new Date(Date.now() + 21_600_000).toISOString().slice(0, 10);
  const txRes = await sendOwnerJsonRequest<{ financeId?: string; id?: string }>(
    '/api/owner/finance/transactions',
    {
      personId: ownerPerson.id,
      roleType: 'Owner',
      type: 'Owner Deposit',
      amount: cleanAmt,
      date: todayIso,
      paymentMethod: 'Cash',
      reference: 'QUICK-CASH-IN',
      notes: note || 'Quick Owner Cash top-up',
    },
  );
  if (!txRes.ok) {
    return { ok: false, status: txRes.status, message: txRes.message || 'Could not add Owner Cash to drawer.' };
  }
  const cashAcc = financeAccounts.find(a => a.id === 'CASH_DRAWER' || a.id === 'acc-cash');
  if (cashAcc) cashAcc.balance = Math.round((cashAcc.balance + cleanAmt) * 100) / 100;
  return {
    ok: true,
    status: txRes.status,
    data: {
      financeId: asString(txRes.data?.financeId ?? txRes.data?.id) || undefined,
      personId: ownerPerson.id,
    },
  };
}

/** Server-First Product Create: awaits D1 confirmation and returns authoritative PRD-... ID. */
export function persistSherErpProductCreate(
  product: Product,
): Promise<SherErpApiResult<{ id?: string; productId?: string }>> {
  const cleanPrice = (v: unknown) => {
    const n = Math.max(0, Number(v) || 0);
    return Number.isInteger(n) ? String(n) : n.toFixed(2);
  };
  const cleanInt = (v: unknown) => String(Math.max(0, Math.round(Number(v) || 0)));
  return sendOwnerJsonRequest<{ id?: string; productId?: string }>('/api/owner/products/create', {
    operationId: crypto.randomUUID(),
    productId: product.id,
    name: product.name,
    nameBn: product.nameBn || '',
    sku: product.sku,
    barcode: product.sku || '',
    category: product.category,
    brand: product.brand || '',
    unit: product.unit,
    sellingPrice: cleanPrice(product.sellPrice),
    purchasePrice: cleanPrice(product.purchasePrice),
    listedPrice: product.sellPrice,
    savedPurchasePrice: product.purchasePrice,
    minStock: cleanInt(product.minStock),
    stock: String(Math.max(0, Number(product.stock) || 0)),
    openingStock: product.stock,
    ...(product.tileSpec ? { tileSpec: product.tileSpec } : {}),
  });
}

/** Server-First Product Update: awaits D1 confirmation before mutating local store. */
export function persistSherErpProductUpdate(
  product: Product,
): Promise<SherErpApiResult<{ id?: string; productId?: string }>> {
  return sendOwnerJsonRequest<{ id?: string; productId?: string }>('/api/owner/products/update', {
    productId: product.id,
    payload: {
      name: product.name,
      nameBn: product.nameBn || '',
      sku: product.sku,
      category: product.category,
      brand: product.brand || '',
      unit: product.unit,
      sellingPrice: product.sellPrice,
      purchasePrice: product.purchasePrice,
      minStock: product.minStock,
      tileSpec: product.tileSpec ?? null,
    },
  });
}

function normalizePartyOpeningSide(raw: unknown): 'receivable' | 'payable' {
  return raw === 'credit' || raw === 'payable' ? 'payable' : 'receivable';
}

/** Server-First Party Opening Balance: awaits D1 confirmation before mutating local store. */
export function persistSherErpPartyOpening(payload: {
  partyId: string;
  relationship: PartyRole;
  side?: unknown;
  direction?: unknown;
  amount: number;
  date: string;
  note?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  const side = normalizePartyOpeningSide(payload.side ?? payload.direction);
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(payload.partyId)}/opening`, {
    role: payload.relationship,
    side,
    direction: side,
    amount: payload.amount,
    date: payload.date,
    notes: payload.note || '',
    note: payload.note || '',
  });
}

/** Server-First Party Create (+ optional openings or confirmed duplicate-phone role attach). */
export async function persistSherErpPartyCreate(
  party: { name: string; nameBn?: string; phone: string; area: string; roles: PartyRole[]; confirmAttachToPartyId?: string },
  openings: ReadonlyArray<{ relationship: PartyRole; side?: unknown; direction?: unknown; amount: number; date: string; note?: string }> = [],
): Promise<SherErpApiResult<{ partyId?: string; attached?: boolean; existingPartyId?: string; displayName?: string; roles?: string[] }>> {
  const res = await sendOwnerJsonRequest<{ partyId?: string; id?: string; attached?: boolean; existingPartyId?: string; displayName?: string; roles?: string[] }>('/api/owner/parties', {
    operationId: crypto.randomUUID(),
    displayName: party.name,
    nameBn: party.nameBn || '',
    phone: party.phone,
    address: party.area,
    roles: party.roles,
    ...(party.confirmAttachToPartyId ? { confirmAttachToPartyId: party.confirmAttachToPartyId } : {}),
  });
  if (!res.ok) return res;
  const partyId = asString(res.data?.partyId ?? res.data?.id);
  if (!partyId) {
    return { ok: false, status: 500, message: 'Server did not return a Party ID.' };
  }
  const positiveOpenings = openings.filter(o => o && Number(o.amount) > 0);
  for (const op of positiveOpenings) {
    const opRes = await persistSherErpPartyOpening({ ...op, partyId });
    if (!opRes.ok) {
      return {
        ok: false,
        status: opRes.status,
        message: opRes.message || 'Party created, but opening balance failed to save.',
      };
    }
  }
  await invalidateSherErpDomains(['parties', 'dashboard']);
  return { ok: true, status: res.status, data: { partyId, ...(res.data?.attached ? { attached: true } : {}) } };
}

/** Server-First Party Update (+ optional openings): awaits D1 update and each opening POST. */
export async function persistSherErpPartyUpdate(
  partyId: string,
  patch: { name: string; nameBn?: string; phone: string; area: string; roles: PartyRole[] },
  openings: ReadonlyArray<{ relationship: PartyRole; side?: unknown; direction?: unknown; amount: number; date: string; note?: string }> = [],
): Promise<SherErpApiResult<{ partyId?: string }>> {
  const res = await sendOwnerJsonRequest<{ partyId?: string }>(`/api/owner/parties/${encodeURIComponent(partyId)}/update`, {
    displayName: patch.name,
    nameBn: patch.nameBn || '',
    phone: patch.phone,
    address: patch.area,
    roles: patch.roles,
  });
  if (!res.ok) return res;
  const positiveOpenings = openings.filter(o => o && Number(o.amount) > 0);
  for (const op of positiveOpenings) {
    const opRes = await persistSherErpPartyOpening({ ...op, partyId });
    if (!opRes.ok) return opRes;
  }
  return { ok: true, status: res.status, data: { partyId } };
}

/** Server-First Party Payment: awaits D1 confirmation before mutating local ledger. */
export function persistSherErpPartyPayment(payload: {
  partyId: string;
  amount: number;
  date: string;
  payments?: unknown[];
  note?: string;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/customers/receive-payment', {
    partyId: payload.partyId,
    amount: payload.amount,
    date: payload.date,
    payments: payload.payments || [],
    note: payload.note || '',
  });
}

export function fetchSherErpDaybookBootstrap(): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerGetJsonRequest('/api/owner/daybook/bootstrap');
}

export function fetchSherErpDaybookTransactions(filters: {
  from?: string;
  to?: string;
  dateFrom?: string;
  dateTo?: string;
  module?: string;
  paymentMethod?: string;
  search?: string;
  query?: string;
  showDeleted?: boolean;
  includeDeleted?: boolean;
}): Promise<SherErpApiResult<Record<string, unknown>>> {
  const payload: Record<string, unknown> = {};
  const dateFrom = filters.dateFrom ?? filters.from;
  const dateTo = filters.dateTo ?? filters.to;
  const query = filters.query ?? filters.search;
  const includeDeleted = filters.includeDeleted ?? filters.showDeleted;
  if (dateFrom) payload.dateFrom = dateFrom;
  if (dateTo) payload.dateTo = dateTo;
  if (filters.module) payload.module = filters.module;
  if (filters.paymentMethod) payload.paymentMethod = filters.paymentMethod;
  if (query) payload.query = query;
  if (typeof includeDeleted === 'boolean') payload.includeDeleted = includeDeleted;
  return sendOwnerJsonRequest('/api/owner/daybook/transactions', payload);
}

export function fetchSherErpDeleteEngineModules(): Promise<SherErpApiResult<unknown>> {
  return sendOwnerGetJsonRequest('/api/owner/delete-engine/modules');
}

export function fetchSherErpDeletedRecords(moduleKey = ''): Promise<SherErpApiResult<unknown>> {
  return moduleKey
    ? sendOwnerJsonRequest('/api/owner/delete-engine/deleted/query', { module: moduleKey })
    : sendOwnerGetJsonRequest('/api/owner/delete-engine/deleted');
}

export async function deleteSherErpRecordByModule(payload: {
  moduleKey: string;
  recordId: string;
  reason?: string;
  clearStock?: boolean;
}): Promise<SherErpApiResult<{ deleteId?: string; recordId?: string; purchaseId?: string; moduleKey?: string; deleted?: boolean }>> {
  if (payload.moduleKey === 'purchase') {
    const res = await deleteSherErpPurchaseV2(payload.recordId, payload.reason || '');
    if (res.ok) await invalidateSherErpDomains(['bank', 'cash', 'purchases', 'parties', 'dashboard']);
    return res;
  }
  const res = await sendOwnerJsonRequest<{ deleteId?: string; recordId?: string; purchaseId?: string; moduleKey?: string; deleted?: boolean }>(
    `/api/owner/delete-engine/${encodeURIComponent(payload.moduleKey)}`,
    {
      recordId: payload.recordId,
      reason: payload.reason || '',
      clearStock: payload.clearStock === true,
    },
  );
  if (res.ok && payload.moduleKey === 'expense') {
    await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
  }
  return res;
}

export function deleteSherErpDaybookRecord(payload: {
  moduleKey: string;
  recordId: string;
  reason?: string;
}): Promise<SherErpApiResult<{ deleteId: string; recordId: string; moduleKey: string; deleted: boolean }>> {
  return sendOwnerJsonRequest('/api/owner/delete-engine/daybook', {
    moduleKey: payload.moduleKey,
    recordId: payload.recordId,
    reason: payload.reason || '',
  });
}

export function fetchSherErpEditableRecord(
  kind: string,
  recordId: string,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerGetJsonRequest(`/api/owner/edit-engine/${encodeURIComponent(kind)}/${encodeURIComponent(recordId)}`);
}

export function updateSherErpEditableRecord(payload: {
  kind: string;
  recordId: string;
  payload: Record<string, unknown>;
}): Promise<SherErpApiResult<{ kind: string; recordId: string; auditId?: string }>> {
  return sendOwnerJsonRequest(`/api/owner/edit-engine/${encodeURIComponent(payload.kind)}/update`, {
    recordId: payload.recordId,
    payload: payload.payload,
  });
}

export function updateSherErpPosDraft(payload: {
  draftId: string;
  version?: number;
  payload: Record<string, unknown>;
}): Promise<SherErpApiResult<{ draftId: string; draftNo?: string; version?: number }>> {
  return sendOwnerJsonRequest('/api/owner/pos/drafts/update', payload);
}

export function deleteSherErpPosDraft(payload: {
  draftId: string;
  version?: number;
  reason?: string;
}): Promise<SherErpApiResult<{ draftId: string; deleted: boolean }>> {
  return sendOwnerJsonRequest('/api/owner/pos/drafts/delete', payload);
}

export function fetchSherErpPosPhoneHistory(payload: {
  phone?: string;
  customerId?: string;
}): Promise<SherErpApiResult<unknown>> {
  return sendOwnerJsonRequest('/api/owner/pos/phone-history', payload);
}

export function fetchSherErpPosProfitPreview(
  payload: Record<string, unknown>,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/pos/profit-preview', payload);
}

export function previewSherErpImport(
  payload: Record<string, unknown>,
): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/import/preview', payload);
}

export function fetchSherErpImportBatches(): Promise<SherErpApiResult<unknown>> {
  return sendOwnerGetJsonRequest('/api/owner/import/batches');
}

export async function hydrateSherErpFromOfflineCache(
  options: HydrateSherErpOptions = {},
): Promise<boolean> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  activeSyncEngine = options.syncEngine ?? null;
  activeFetchImpl = fetchImpl;
  activeIsOnline = checkOnline;
  liveModeActive = true;
  installWriteHooks();

  if (checkOnline() && isOfflineSnapshotStale()) return false;

  const cached = await db.getSnapshot<RawBundle>(LIVE_SNAPSHOT_KEY).catch(() => null);
  if (!cached?.data) return false;
  applyLiveBundle(cached.data, options.businessName || 'My Business', options.displayName || 'Owner');
  return true;
}

export async function hydrateSherErpLiveStores(
  options: HydrateSherErpOptions = {},
): Promise<HydrateSherErpResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  activeSyncEngine = options.syncEngine ?? null;
  activeFetchImpl = fetchImpl;
  activeIsOnline = checkOnline;
  liveModeActive = true;
  installWriteHooks();

  const fallbackBusiness = options.businessName || 'My Business';
  const fallbackOwner = options.displayName || 'Owner';

  if (!checkOnline()) {
    const cached = await db.getSnapshot<RawBundle>(LIVE_SNAPSHOT_KEY);
    const settings = applyLiveBundle(cached?.data ?? EMPTY_BUNDLE, fallbackBusiness, fallbackOwner);
    return { status: 'ok', source: 'offline-cache', settings };
  }

  // Phase 1 (Critical): 6 core endpoints unblock cold loads fast without saturating D1
  const [
    dashRes,
    catRes,
    partiesRes,
    settingsRes,
    designRes,
    cashRes,
  ] = await Promise.all([
    safeGetJson(fetchImpl, '/api/owner/dashboard'),
    safeGetJson(fetchImpl, '/api/owner/catalog'),
    safeGetJson(fetchImpl, '/api/owner/parties'),
    safeGetJson(fetchImpl, '/api/owner/settings'),
    safeGetJson(fetchImpl, '/api/owner/settings/invoice-design'),
    safeGetJson(fetchImpl, '/api/owner/cash-session'),
  ]);

  // Fail closed on 401 (and 403 for Owner sessions; Staff sessions may legitimately get 403 on restricted modules)
  // Checked right after Phase 1 so expired sessions never fire 28 wasted secondary requests.
  const isStaff = options.isStaffSession === true;
  if (
    dashRes.status === 401 || catRes.status === 401 ||
    (!isStaff && (dashRes.status === 403 || catRes.status === 403))
  ) {
    return {
      status: 'unauthorized',
      source: 'live',
      settings: applyLiveBundle(EMPTY_BUNDLE, fallbackBusiness, fallbackOwner),
    };
  }

  const criticalDashboard = asRecord(asRecord(dashRes.body)?.data) ?? asRecord(dashRes.body) ?? {};
  const criticalCatalog = extractArray(catRes.body, 'products', 'items');
  const criticalParties = extractArray(partiesRes.body, 'parties');
  const criticalSettingsRaw = asRecord(asRecord(settingsRes.body)?.data) ?? {};
  const criticalInvoiceDesign = asRecord(asRecord(designRes.body)?.data) ?? {};
  const criticalCashSession = asRecord(asRecord(cashRes.body)?.data) ?? {};

  if (options.onCriticalReady) {
    const cached = await db.getSnapshot<RawBundle>(LIVE_SNAPSHOT_KEY).catch(() => null);
    const partialBundle: RawBundle = {
      ...(cached?.data ?? EMPTY_BUNDLE),
      dashboard: criticalDashboard,
      catalog: criticalCatalog,
      parties: criticalParties,
      settings: criticalSettingsRaw,
      invoiceDesign: criticalInvoiceDesign,
      cashSession: criticalCashSession,
    };
    const criticalSettings = applyLiveBundle(partialBundle, fallbackBusiness, fallbackOwner);
    options.onCriticalReady({ status: 'ok', source: 'live', settings: criticalSettings });
  }

  // Phase 2 (Secondary): hydrate remaining operational & history modules in the background
  const [
    lotsRes,
    vendorsRes,
    salesRes,
    draftsRes,
    returnsRes,
    purchasesRes,
    purchaseReturnsRes,
    bankRes,
    transfersRes,
    finRes,
    expRes,
    expLedgerRes,
    usersRes,
    rolesRes,
    warrantyRes,
    purchaseDraftsRes,
    auditRes,
    recycleRes,
    alertsRes,
    v2SalesRes,
    v2PurchasesRes,
    trustedDevicesRes,
    stockHistoryRes,
    unpricedLotsRes,
    expenseSettingsRes,
    expensePayeesRes,
    nextCashOpeningRes,
    quotationsRes,
    chequesRes,
  ] = await Promise.all([
    safeGetJson(fetchImpl, '/api/owner/products/lots'),
    safeGetJson(fetchImpl, '/api/owner/vendors'),
    safeGetJson(fetchImpl, '/api/owner/sales'),
    safeGetJson(fetchImpl, '/api/owner/pos/drafts'),
    safeGetJson(fetchImpl, '/api/owner/returns/history'),
    safeGetJson(fetchImpl, '/api/owner/purchases'),
    safeGetJson(fetchImpl, '/api/owner/purchase-returns'),
    safeGetJson(fetchImpl, '/api/owner/bank/accounts'),
    safeGetJson(fetchImpl, '/api/owner/bank/transfers'),
    safeGetJson(fetchImpl, '/api/owner/finance/bootstrap'),
    safeGetJson(fetchImpl, '/api/owner/expenses/bootstrap'),
    safePostJson(fetchImpl, '/api/owner/expenses/ledger', { status: 'All', limit: 200 }),
    safeGetJson(fetchImpl, '/api/owner/users'),
    safeGetJson(fetchImpl, '/api/owner/roles'),
    safeGetJson(fetchImpl, '/api/owner/warranty/bootstrap'),
    safeGetJson(fetchImpl, '/api/owner/purchase-drafts'),
    safeGetJson(fetchImpl, '/api/owner/audit/ledger'),
    safeGetJson(fetchImpl, '/api/owner/recycle-bin'),
    safeGetJson(fetchImpl, '/api/owner/alerts'),
    safeGetJson(fetchImpl, '/api/owner/v2/sales'),
    safeGetJson(fetchImpl, '/api/owner/v2/purchases'),
    options.isStaffSession
      ? Promise.resolve({ status: 403, body: null })
      : safeGetJson(fetchImpl, '/api/owner/trusted-devices'),
    safeGetJson(fetchImpl, '/api/owner/products/history'),
    safeGetJson(fetchImpl, '/api/owner/products/lots/unpriced'),
    safeGetJson(fetchImpl, '/api/owner/expenses/settings'),
    safeGetJson(fetchImpl, '/api/owner/expenses/payees'),
    safeGetJson(fetchImpl, '/api/owner/cash-session/next-opening'),
    safeGetJson(fetchImpl, '/api/owner/quotations'),
    safeGetJson(fetchImpl, '/api/owner/cheques'),
  ]);

  const mergeByKey = (primary: unknown[], secondary: unknown[], ...keys: string[]): unknown[] => {
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const item of [...primary, ...secondary]) {
      const rec = asRecord(item);
      if (!rec) continue;
      let id = '';
      for (const k of keys) {
        const val = asString(rec[k]);
        if (val) { id = val; break; }
      }
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      out.push(item);
    }
    return out;
  };

  const bundle: RawBundle = {
    dashboard: criticalDashboard,
    catalog: criticalCatalog,
    lots: extractArray(lotsRes.body, 'lots'),
    parties: criticalParties,
    vendors: extractArray(vendorsRes.body, 'vendors', 'items'),
    sales: mergeByKey(
      extractArray(v2SalesRes.body, 'sales', 'invoices'),
      extractArray(salesRes.body, 'sales', 'invoices'),
      'invoiceId', 'invoice_id', 'invoice', 'id',
    ),
    drafts: extractArray(draftsRes.body, 'drafts'),
    returns: extractArray(returnsRes.body, 'returns'),
    purchases: mergeByKey(
      extractArray(v2PurchasesRes.body, 'purchases'),
      extractArray(purchasesRes.body, 'purchases'),
      'purchaseId', 'purchase_id', 'id',
    ),
    purchaseDrafts: extractArray(purchaseDraftsRes.body, 'drafts'),
    purchaseReturns: extractArray(purchaseReturnsRes.body, 'returns', 'purchaseReturns'),
    bankAccounts: extractArray(bankRes.body, 'accounts'),
    bankTransfers: extractArray(transfersRes.body, 'transfers'),
    finance: asRecord(asRecord(finRes.body)?.data) ?? {},
    expenses: {
      ...(asRecord(asRecord(expRes.body)?.data) ?? {}),
      ...(asRecord(asRecord(expLedgerRes.body)?.data) ?? {}),
      expenses: mergeByKey(
        extractArray(expLedgerRes.body, 'expenses', 'rows'),
        extractArray(expRes.body, 'expenses', 'items'),
        'expenseId', 'id',
      ),
    },
    settings: criticalSettingsRaw,
    invoiceDesign: criticalInvoiceDesign,
    cashSession: criticalCashSession,
    users: extractArray(usersRes.body, 'users'),
    roles: extractArray(rolesRes.body, 'roles'),
    warrantyCases: extractArray(warrantyRes.body, 'cases'),
    warrantySerials: extractArray(warrantyRes.body, 'serials'),
    auditEvents: extractArray(auditRes.body, 'events'),
    recycleBin: extractArray(recycleRes.body, 'items'),
    alerts: extractArray(alertsRes.body, 'alerts'),
    trustedDevices: extractArray(trustedDevicesRes.body, 'devices'),
    stockHistory: extractArray(stockHistoryRes.body, 'movements', 'history', 'rows'),
    unpricedLots: extractArray(unpricedLotsRes.body, 'lots', 'items'),
    expenseSettings: asRecord(asRecord(expenseSettingsRes.body)?.data) ?? {},
    expensePayees: extractArray(expensePayeesRes.body, 'payees', 'items'),
    nextCashOpening: asRecord(asRecord(nextCashOpeningRes.body)?.data) ?? {},
    quotations: extractArray(quotationsRes.body, 'quotes', 'quotations'),
    cheques: extractArray(chequesRes.body, 'cheques'),
  };

  await db.putSnapshot(LIVE_SNAPSHOT_KEY, bundle);
  clearStaleSnapshotFlag();
  const shadowMirror = options.onShadowMirror ?? notifyLiveBundlePersisted;
  const syncedAtMs = Date.now();
  void Promise.resolve()
    .then(async () => {
      const resolvedShopId =
        (typeof options.shopId === 'string' && options.shopId.trim()) ||
        (await db.loadVerifiedSession().catch(() => null))?.shopId ||
        '';
      if (!resolvedShopId) return;
      await shadowMirror({ shopId: resolvedShopId, bundle, syncedAtMs });
    })
    .catch(() => undefined);
  const settings = applyLiveBundle(bundle, fallbackBusiness, fallbackOwner);
  void refreshSherErpInstallments();
  return { status: 'ok', source: 'live', settings };
}

export function fetchSherErpPartyCombinedLedger(partyId: string, payload: Record<string, unknown> = {}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/combined-ledger`, payload);
}
export function fetchSherErpPartyStatement(partyId: string, payload: Record<string, unknown> = {}): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/statement`, payload);
}
export function postSherErpPartyContraOffset(partyId: string, payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/contra-offset`, { operationId: crypto.randomUUID(), ...payload });
}
export function voidSherErpPartyContraOffset(partyId: string, contraId: string, reason: string): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/contra-offset/void`, { contraId, reason });
}
export function postSherErpCustomerSplitPayment(payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/customer-payments/split', { operationId: crypto.randomUUID(), ...payload });
}
export function updateSherErpCustomerPayment(entryId: string, payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/customer-payments/update', { entryId, ...payload });
}
export function voidSherErpCustomerPayment(entryId: string, reason: string): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/customer-payments/void', { entryId, reason });
}
export function postSherErpSupplierSplitPayment(payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/supplier-payments/split', { operationId: crypto.randomUUID(), ...payload });
}
export function updateSherErpSupplierPayment(paymentId: string, payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/supplier-payments/update', { paymentId, ...payload });
}
export function voidSherErpSupplierPayment(paymentId: string, reason: string): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/supplier-payments/void', { paymentId, reason });
}
export function updateSherErpPartyOpeningAudited(partyId: string, payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/opening-audited`, payload);
}
export function archiveSherErpPartyStrict(partyId: string, reason: string): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/archive`, { reason });
}
export function postSherErpPartyCheque(payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/cheques', { operationId: crypto.randomUUID(), ...payload });
}
export function transitionSherErpPartyChequeStatus(payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest('/api/owner/parties/cheques/status', payload);
}
export function postSherErpPartyAdjustment(partyId: string, payload: Record<string, unknown>): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/adjustments`, { operationId: crypto.randomUUID(), ...payload });
}
export function voidSherErpPartyAdjustment(partyId: string, adjustmentId: string, reason: string): Promise<SherErpApiResult<Record<string, unknown>>> {
  return sendOwnerJsonRequest(`/api/owner/parties/${encodeURIComponent(partyId)}/adjustments/void`, { adjustmentId, reason });
}

// --- Wave 1: Server-First Bank/MFS Account CRUD & Unified Cash<->Bank / Bank<->Bank Transfers ---

function syncFinanceAccountsFromMoneyStore(): void {
  const snap = getMoneyAccountsSnapshot();
  const mapped: FinanceAccount[] = snap.accounts.map((acc: MoneyAccount) => ({
    id: acc.id,
    name: acc.name,
    type: acc.type as FinanceAccount['type'],
    institution: acc.institution,
    number: acc.number,
    balance: acc.balance,
    openingBalance: acc.openingBalance,
    status: acc.status,
    lastActivity: acc.lastActivity || 'Live',
  }));
  replaceArray(financeAccounts, mapped);
  withSuppressedLiveWriteHooks(() => {
    updateFinancePreview('accounts', () => mapped);
  });
}

function syncMoneyStoreFromFinancePreview(): void {
  const currentAccounts = getFinancePreviewSnapshot().accounts;
  const cashBal = getMoneyAccountsSnapshot().accounts.find((a) => a.id === CASH_DRAWER_ID)?.balance ?? 0;
  hydrateMoneyAccounts({
    mode: liveModeActive ? 'shererp' : 'preview',
    rawBankAccounts: currentAccounts
      .filter((a) => a.id !== CASH_DRAWER_ID && a.id !== 'acc-cash')
      .map((a) => ({
        account_id: a.id,
        account_name: a.name,
        account_type: toD1MoneyAccountType(a.type),
        bank_name: a.institution || '',
        account_number: a.number || '',
        opening_balance: a.openingBalance,
        current_balance: a.balance,
        status: a.status,
        last_activity: a.lastActivity || 'Live',
      })),
    cashDrawerBalance: cashBal,
  });
}

function mergeDomainRowsByKey(
  primary: unknown[],
  secondary: unknown[],
  ...keys: string[]
): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const item of [...primary, ...secondary]) {
    const rec = asRecord(item);
    if (!rec) continue;
    let id = '';
    for (const k of keys) {
      const val = asString(rec[k]);
      if (val) {
        id = val;
        break;
      }
    }
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    out.push(item);
  }
  return out;
}

function extractCashBalanceFromSession(cs: Record<string, unknown> | null): number | null {
  if (!cs) return null;
  if (cs.expectedClosingPaisa !== undefined) {
    const val = num(cs.expectedClosingPaisa, NaN);
    return Number.isFinite(val) ? val / 100 : null;
  }
  if (cs.expectedCash !== undefined) {
    const val = num(cs.expectedCash, NaN);
    return Number.isFinite(val) ? val : null;
  }
  if (cs.expectedClosing !== undefined) {
    const val = num(cs.expectedClosing, NaN);
    return Number.isFinite(val) ? val : null;
  }
  return null;
}

let bankDomainRefresherRegistered = false;
function ensureBankDomainRefresherRegistered(): void {
  if (bankDomainRefresherRegistered) return;
  bankDomainRefresherRegistered = true;
  registerSherErpDomainRefresher(async (domains: readonly SherErpInvalidationDomain[]) => {
    if (!liveModeActive || !activeIsOnline()) return;
    const domainSet = new Set(domains);
    const needBank = domainSet.has('bank');
    const needCash = domainSet.has('cash');
    const needSales = domainSet.has('sales');
    const needPurchases = domainSet.has('purchases');
    const needExpenses = domainSet.has('expenses');
    const needParties = domainSet.has('parties');
    const needDashboard = domainSet.has('dashboard');

    const [
      bankRes,
      cashRes,
      dashRes,
      v2SalesRes,
      legacySalesRes,
      salesReturnsRes,
      v2PurchasesRes,
      legacyPurchasesRes,
      purchaseReturnsRes,
      expLedgerRes,
      partiesRes,
    ] = await Promise.all([
      needBank
        ? sendOwnerGetJsonRequest<unknown[] | { accounts?: unknown[] }>('/api/owner/bank/accounts')
        : Promise.resolve(null),
      needCash
        ? sendOwnerGetJsonRequest<Record<string, unknown>>('/api/owner/cash-session')
        : Promise.resolve(null),
      needDashboard
        ? sendOwnerGetJsonRequest<Record<string, unknown>>('/api/owner/dashboard')
        : Promise.resolve(null),
      needSales
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/v2/sales')
        : Promise.resolve(null),
      needSales
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/sales')
        : Promise.resolve(null),
      needSales
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/returns/history')
        : Promise.resolve(null),
      needPurchases
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/v2/purchases')
        : Promise.resolve(null),
      needPurchases
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/purchases')
        : Promise.resolve(null),
      needPurchases
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/purchase-returns')
        : Promise.resolve(null),
      needExpenses
        ? sendOwnerJsonRequest<Record<string, unknown>>('/api/owner/expenses/ledger', {
            status: 'All',
            limit: 200,
          })
        : Promise.resolve(null),
      needParties
        ? sendOwnerGetJsonRequest<unknown>('/api/owner/parties')
        : Promise.resolve(null),
    ]);

    const nextBundle: RawBundle | null = lastHydratedBundle ? { ...lastHydratedBundle } : null;
    let didUpdate = false;

    // 1. Bank domain
    let refreshedBankList: unknown[] | null = null;
    if (bankRes?.ok) {
      const rawList = Array.isArray(bankRes.data)
        ? bankRes.data
        : bankRes.data && typeof bankRes.data === 'object' && Array.isArray((bankRes.data as { accounts?: unknown[] }).accounts)
          ? (bankRes.data as { accounts: unknown[] }).accounts
          : null;
      if (rawList) {
        refreshedBankList = rawList;
        if (nextBundle) {
          nextBundle.bankAccounts = rawList;
          didUpdate = true;
        }
      }
    }

    // 2. Dashboard domain
    let refreshedDashCash: number | null = null;
    if (dashRes?.ok) {
      const dashObj = asRecord(dashRes.data);
      if (dashObj) {
        if (dashObj.cashBalance !== undefined) {
          const val = num(dashObj.cashBalance, NaN);
          if (Number.isFinite(val)) refreshedDashCash = val;
        }
        if (nextBundle) {
          nextBundle.dashboard = { ...nextBundle.dashboard, ...dashObj };
          didUpdate = true;
        }
      }
    }

    // 3. Cash domain (updates CashSessionContext + CASH_DRAWER balance live without reload)
    let refreshedSessionCash: number | null = null;
    if (cashRes?.ok) {
      const csObj = asRecord(cashRes.data);
      if (csObj) {
        refreshedSessionCash = extractCashBalanceFromSession(csObj);
        if (nextBundle) {
          nextBundle.cashSession = csObj;
          if (refreshedSessionCash !== null && refreshedDashCash === null) {
            nextBundle.dashboard = { ...nextBundle.dashboard, cashBalance: refreshedSessionCash };
          }
          didUpdate = true;
        }
      }
    }

    // 4. Sales & Sales Returns domain
    if (needSales) {
      if (v2SalesRes?.ok || legacySalesRes?.ok) {
        const mergedSales = mergeDomainRowsByKey(
          v2SalesRes?.ok ? extractArray(v2SalesRes.data, 'sales', 'invoices') : [],
          legacySalesRes?.ok ? extractArray(legacySalesRes.data, 'sales', 'invoices') : [],
          'invoiceId',
          'invoice_id',
          'invoice',
          'id',
        );
        if (nextBundle) {
          nextBundle.sales = mergedSales;
          didUpdate = true;
        }
      }
      if (salesReturnsRes?.ok && nextBundle) {
        nextBundle.returns = extractArray(salesReturnsRes.data, 'returns');
        didUpdate = true;
      }
    }

    // 5. Purchases & Purchase Returns domain
    if (needPurchases) {
      if (v2PurchasesRes?.ok || legacyPurchasesRes?.ok) {
        const mergedPurchases = mergeDomainRowsByKey(
          v2PurchasesRes?.ok ? extractArray(v2PurchasesRes.data, 'purchases') : [],
          legacyPurchasesRes?.ok ? extractArray(legacyPurchasesRes.data, 'purchases') : [],
          'purchaseId',
          'purchase_id',
          'id',
        );
        if (nextBundle) {
          nextBundle.purchases = mergedPurchases;
          didUpdate = true;
        }
      }
      if (purchaseReturnsRes?.ok && nextBundle) {
        nextBundle.purchaseReturns = extractArray(purchaseReturnsRes.data, 'returns', 'purchaseReturns');
        didUpdate = true;
      }
    }

    // 6. Expenses domain
    if (needExpenses && expLedgerRes?.ok && nextBundle) {
      const expObj = asRecord(expLedgerRes.data) ?? {};
      const expRows = extractArray(expLedgerRes.data, 'expenses', 'rows', 'items');
      nextBundle.expenses = {
        ...nextBundle.expenses,
        ...expObj,
        expenses: expRows,
      };
      didUpdate = true;
    }

    // 7. Parties domain
    if (needParties && partiesRes?.ok && nextBundle) {
      nextBundle.parties = extractArray(partiesRes.data, 'parties');
      didUpdate = true;
    }

    if (nextBundle && didUpdate) {
      applyLiveBundle(nextBundle, lastHydratedBusiness, lastHydratedOwner, {
        preserveSessionSources: true,
      });
    } else if (!nextBundle) {
      const resolvedCash = refreshedDashCash ?? refreshedSessionCash;
      if (refreshedBankList) {
        const currentCash =
          resolvedCash ??
          (getMoneyAccountsSnapshot().accounts.find((a) => a.id === CASH_DRAWER_ID)?.balance ?? 0);
        hydrateMoneyAccounts({
          mode: liveModeActive ? 'shererp' : 'preview',
          rawBankAccounts: refreshedBankList,
          cashDrawerBalance: currentCash,
        });
        syncFinanceAccountsFromMoneyStore();
      } else if (resolvedCash !== null) {
        updateCashDrawerBalance(resolvedCash);
        syncFinanceAccountsFromMoneyStore();
      }
    }

    if (needCash && activeIsOnline()) {
      await fetchSherErpCashReconciliationRows().catch(() => undefined);
    }
  });
}
ensureBankDomainRefresherRegistered();

export async function persistSherErpBankAccountCreate(payload: {
  accountName: string;
  bankName?: string;
  accountType: string;
  accountNumber?: string;
  openingBalance?: number;
  notes?: string;
}): Promise<SherErpApiResult<{ id?: string; bankAccountId?: string; accountName?: string }>> {
  const res = await sendOwnerJsonRequest<{ id?: string; bankAccountId?: string; accountName?: string }>(
    '/api/owner/bank/accounts',
    {
      ...payload,
      accountType: toD1MoneyAccountType(payload.accountType),
      openingBalance: Number(payload.openingBalance ?? 0) || 0,
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'dashboard']);
  }
  return res;
}

export async function persistSherErpBankAccountUpdate(payload: {
  bankAccountId: string;
  accountName?: string;
  bankName?: string;
  accountType?: string;
  accountNumber?: string;
  notes?: string;
}): Promise<SherErpApiResult<{ id?: string; bankAccountId?: string }>> {
  const res = await sendOwnerJsonRequest<{ id?: string; bankAccountId?: string }>(
    '/api/owner/bank/accounts/update',
    {
      bankAccountId: payload.bankAccountId,
      payload: {
        ...(payload.accountName !== undefined ? { accountName: payload.accountName } : {}),
        ...(payload.bankName !== undefined ? { bankName: payload.bankName } : {}),
        ...(payload.accountType ? { accountType: toD1MoneyAccountType(payload.accountType) } : {}),
        ...(payload.accountNumber !== undefined ? { accountNumber: payload.accountNumber } : {}),
        ...(payload.notes !== undefined ? { notes: payload.notes } : {}),
      },
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'dashboard']);
  }
  return res;
}

export async function persistSherErpBankAccountStatus(payload: {
  bankAccountId: string;
  status: 'Active' | 'Inactive';
}): Promise<SherErpApiResult<{ id?: string; bankAccountId?: string; status?: string }>> {
  const res = await sendOwnerJsonRequest<{ id?: string; bankAccountId?: string; status?: string }>(
    '/api/owner/bank/accounts/status',
    payload,
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'dashboard']);
  }
  return res;
}

export async function persistSherErpBankTransfer(payload: {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  chargeAmount?: number;
  date?: string;
  backdateReason?: string;
  reference?: string;
  notes?: string;
  operationId?: string;
  allowCashOverdraft?: boolean;
  overrideLockDate?: boolean;
  overrideReason?: string;
}): Promise<SherErpApiResult<{ transferId?: string; direction?: string }>> {
  const res = await sendOwnerJsonRequest<{ transferId?: string; direction?: string }>(
    '/api/owner/bank/transfers',
    {
      operationId: payload.operationId || crypto.randomUUID(),
      ...payload,
    },
  );
  if (res.ok) {
    await invalidateSherErpDomains(['bank', 'cash', 'dashboard']);
  }
  return res;
}

