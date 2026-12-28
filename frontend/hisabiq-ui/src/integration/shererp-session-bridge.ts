/**
 * SherERP Cookie-Session Bridge for HisabIQ React UI.
 * Hydrates authenticated Owner state from existing `/api/owner/auth/session` and
 * `/api/owner/app-shell` endpoints (HttpOnly `__Host-shererp-owner-session` cookie).
 * Supports offline reload continuity from IndexedDB `meta` and full wipe on logout.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
  type VerifiedOfflineSession,
} from './shererp-offline-db.ts';
import { wipeLocalSqliteOnSessionLogout } from './local-sqlite-live-bridge.ts';
import { isDayWindowEnabled } from '../utils/partyLedgerRulesUi.ts';

export interface SherErpBootSession {
  readonly staffPermissions?: Record<string, unknown>;
  readonly staffUserOverrides?: Record<string, unknown>;
  readonly status: 'authenticated' | 'signed-out';
  readonly shopId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly roleName: string;
  readonly businessName: string;
  readonly timezone: string;
  readonly currencySymbol: string;
  readonly permissions: readonly string[];
  readonly features: readonly string[];
  readonly isStaffSession: boolean;
  readonly offlineMode: boolean;
  readonly verifiedAtMs: number;
}

export interface SherErpSessionBridgeOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

export interface SherErpLogoutOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly clearServiceWorkerCaches?: () => Promise<void>;
  readonly wipeLocalSqlite?: () => Promise<void>;
}

const OWNER_CONNECTED_PERMISSIONS: readonly string[] = Object.freeze([
  'settings.setting.view', 'settings.setting.edit', 'settings.module.toggle',
  'user.account.view', 'user.account.manage', 'user.account.create', 'user.account.edit', 'user.account.disable',
  'user.role.view', 'user.role.manage',
  'catalog.product.view', 'catalog.product.manage', 'catalog.product.create', 'catalog.product.edit', 'catalog.product.delete',
  'catalog.unit.manage', 'catalog.brand.manage', 'catalog.category.manage',
  'inventory.stock.view', 'inventory.cost.view', 'inventory.stock.adjust', 'inventory.adjustment.create',
  'party.view', 'party.create', 'party.edit', 'party.delete',
  'party.customer.view', 'party.customer.manage',
  'party.supplier.view', 'party.supplier.manage',
  'party.vendor.view', 'party.vendor.manage',
  'cash.account.view', 'bank.account.view', 'cash.daily.view', 'cash.session.start', 'cash.session.close',
  'money.account.view', 'money.account.manage', 'money.movement.view', 'money.movement.create',
  'money.day.view', 'money.day.open', 'money.day.close',
  'sale.invoice.view', 'sale.invoice.create', 'sale.invoice.edit', 'sale.invoice.void',
  'sale.payment.record', 'sale.return.view', 'sale.return.create',
  'purchase.bill.view', 'purchase.bill.create', 'purchase.bill.edit', 'purchase.bill.void',
  'purchase.payment.record', 'purchase.return.view', 'purchase.return.create',
  'expense.view', 'expense.create', 'expense.edit', 'expense.delete',
  'finance.view', 'finance.create', 'finance.edit', 'finance.delete',
  'daybook.view', 'report.view', 'vendor.view', 'vendor.create', 'vendor.edit',
]);

function extractEnabledFeatures(raw: Record<string, unknown>): string[] {
  const features: string[] = [];
  const flagMap: Array<[string, string]> = [
    ['analyticsEnabled', 'analytics'],
    ['settingsEnabled', 'settings'],
    ['productsMasterEnabled', 'products'],
    ['posDraftsEnabled', 'pos-drafts'],
    ['bankCashEnabled', 'bank-cash'],
    ['expenseFinanceEnabled', 'expense-finance'],
    ['partyCounterEnabled', 'party-counter'],
    ['partiesEnabled', 'parties'],
    ['supplierCashPayEnabled', 'supplier-cash-pay'],
    ['returnsEditsEnabled', 'returns-edits'],
    ['staffVendorsEnabled', 'staff-vendors'],
    ['deleteEngineEnabled', 'delete-engine'],
    ['r2BackupEnabled', 'r2-backup'],
    ['deltaSyncEnabled', 'delta-sync'],
    ['supportAuditEnabled', 'support-audit'],
  ];
  for (const [flag, feature] of flagMap) {
    if (raw[flag] === true) features.push(feature);
  }
  features.push('offline-pwa');
  return features;
}

const STAFF_MODULE_TO_UI_PERMS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  pos: ['sale.invoice.create', 'sale.invoice.view', 'cash.daily.view', 'sale.payment.record'],
  sales: ['sale.invoice.view', 'sale.invoice.edit', 'sale.return.view', 'sale.return.create', 'sale.payment.record'],
  returns: ['sale.return.view', 'sale.return.create', 'sale.invoice.view'],
  purchases: ['purchase.bill.view', 'purchase.bill.create', 'purchase.bill.edit', 'purchase.payment.record', 'purchase.return.view'],
  products: ['catalog.product.view', 'inventory.stock.view', 'catalog.product.create', 'catalog.product.edit'],
  inventory: ['catalog.product.view', 'inventory.stock.view', 'inventory.stock.adjust'],
  customers: ['party.customer.view', 'party.customer.manage', 'party.view'],
  suppliers: ['party.supplier.view', 'party.supplier.manage', 'party.view'],
  parties: ['party.view', 'party.customer.view', 'party.supplier.view', 'party.vendor.view'],
  vendors: ['party.vendor.view', 'party.vendor.manage', 'vendor.view', 'vendor.create'],
  warranty: ['warranty.view', 'sale.invoice.view'],
  cash: ['cash.account.view', 'cash.daily.view', 'cash.session.start', 'cash.session.close', 'money.day.view'],
  bank: ['bank.account.view', 'money.account.view', 'money.movement.view', 'money.movement.create'],
  expenses: ['expense.view', 'expense.create', 'expense.record.view', 'expense.record.create'],
  finance: ['finance.view', 'finance.create', 'cash.account.view', 'bank.account.view', 'money.movement.create'],
  daybook: ['daybook.view', 'cash.daily.view'],
  reports: ['report.view', 'audit.event.view'],
  audit: ['audit.event.view'],
  settings: ['settings.setting.view', 'settings.setting.edit'],
  users: ['user.account.view'],
  roles: ['user.role.view'],
});

export function mapStaffPermissionsToConnectedCodes(
  roleName: string,
  rawPermissions: unknown,
  allowedModules: readonly string[] = [],
): string[] {
  const permsObj = rawPermissions && typeof rawPermissions === 'object' && !Array.isArray(rawPermissions)
    ? rawPermissions as Record<string, unknown>
    : {};
  if (roleName === 'Administrator' || permsObj.all === true || allowedModules.includes('*')) {
    return OWNER_CONNECTED_PERMISSIONS.filter(code => code !== 'user.role.manage');
  }
  const codes = new Set<string>();
  const addModule = (modKey: string, grant: unknown) => {
    const k = modKey.trim().toLowerCase();
    const mapped = STAFF_MODULE_TO_UI_PERMS[k];
    if (!mapped) return;
    if (grant === true) {
      for (const code of mapped) codes.add(code);
      return;
    }
    if (grant && typeof grant === 'object') {
      const g = grant as Record<string, unknown>;
      const hasAny = isDayWindowEnabled(g.view) || g.add === true || isDayWindowEnabled(g.edit) || isDayWindowEnabled(g.delete);
      if (hasAny) {
        for (const code of mapped) codes.add(code);
      }
      if (isDayWindowEnabled(g.edit) && (k === 'sales' || k === 'pos')) codes.add('sale.invoice.void');
    }
  };
  for (const [k, v] of Object.entries(permsObj)) addModule(k, v);
  for (const mod of allowedModules) addModule(mod, true);
  return Array.from(codes);
}

function toBootSession(cached: VerifiedOfflineSession, offlineMode: boolean): SherErpBootSession {
  return {
    status: 'authenticated',
    shopId: cached.shopId,
    tenantId: cached.shopId,
    userId: cached.userId,
    username: cached.username,
    displayName: cached.displayName,
    roleName: cached.roleName,
    businessName: cached.businessName,
    timezone: cached.timezone,
    currencySymbol: cached.currencySymbol,
    permissions: [...cached.permissions],
    features: [...cached.features],
    isStaffSession: cached.isStaffSession === true,
    ...(cached.staffPermissions ? { staffPermissions: cached.staffPermissions } : {}),
    ...(cached.staffUserOverrides ? { staffUserOverrides: cached.staffUserOverrides } : {}),
    offlineMode,
    verifiedAtMs: cached.verifiedAtMs,
  };
}

function signedOutResult(): SherErpBootSession {
  return {
    status: 'signed-out',
    shopId: '',
    tenantId: '',
    userId: '',
    username: '',
    displayName: '',
    roleName: '',
    businessName: '',
    timezone: 'Asia/Dhaka',
    currencySymbol: '৳',
    permissions: [],
    features: [],
    isStaffSession: false,
    offlineMode: false,
    verifiedAtMs: 0,
  };
}

export async function bootstrapSherErpSession(
  options: SherErpSessionBridgeOptions = {},
): Promise<SherErpBootSession> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline = options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  if (!checkOnline()) {
    const cached = await db.loadVerifiedSession();
    return cached ? toBootSession(cached, true) : signedOutResult();
  }

  let sessionRes: Response;
  try {
    sessionRes = await fetchImpl('/api/owner/auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
  } catch {
    const cached = await db.loadVerifiedSession();
    return cached ? toBootSession(cached, true) : signedOutResult();
  }

  if (sessionRes.status === 401 || sessionRes.status === 403) {
    // Fallback to business-scoped Staff session (__Host-shererp-staff-session)
    try {
      const staffRes = await fetchImpl('/api/owner/staff/session', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (staffRes.ok) {
        const staffBody = await staffRes.json() as {
          authenticated?: boolean;
          shopId?: string;
          role?: string;
          user?: { id?: string; name?: string; mobile?: string; role?: string };
          permissions?: Record<string, unknown>;
          userOverrides?: Record<string, unknown>;
          allowedModules?: string[];
        };
        if (staffBody?.authenticated === true && staffBody.user?.id) {
          let shopName = '';
          let currencySymbol = '৳';
          try {
            const shellRes = await fetchImpl('/api/owner/app-shell', {
              method: 'GET',
              credentials: 'same-origin',
              headers: { Accept: 'application/json' },
            });
            if (shellRes.ok) {
              const shellBody = await shellRes.json() as { data?: { shopName?: string; currencySymbol?: string } };
              if (shellBody?.data?.shopName?.trim()) shopName = shellBody.data.shopName.trim();
              if (shellBody?.data?.currencySymbol?.trim()) currencySymbol = shellBody.data.currencySymbol.trim();
            }
          } catch {
            // Non-fatal
          }
          const roleName = String(staffBody.role || staffBody.user.role || 'Staff');
          const rawStaffPermissions =
            staffBody.permissions && typeof staffBody.permissions === 'object' && !Array.isArray(staffBody.permissions)
              ? staffBody.permissions
              : undefined;
          const rawStaffUserOverrides =
            staffBody.userOverrides && typeof staffBody.userOverrides === 'object' && !Array.isArray(staffBody.userOverrides)
              ? staffBody.userOverrides
              : undefined;
          const mappedPermissions = mapStaffPermissionsToConnectedCodes(
            roleName,
            rawStaffPermissions,
            Array.isArray(staffBody.allowedModules) ? staffBody.allowedModules : [],
          );
          const verifiedStaff: VerifiedOfflineSession = {
            shopId: String(staffBody.shopId || 'shop-default'),
            userId: String(staffBody.user.id),
            username: String(staffBody.user.mobile || staffBody.user.id),
            displayName: String(staffBody.user.name || 'Staff Member'),
            roleName,
            businessName: shopName || 'HisabIQ Shop',
            timezone: 'Asia/Dhaka',
            currencySymbol,
            permissions: mappedPermissions,
            features: ['offline-pwa', 'staff-rbac'],
            isStaffSession: true,
            ...(rawStaffPermissions ? { staffPermissions: rawStaffPermissions } : {}),
            ...(rawStaffUserOverrides ? { staffUserOverrides: rawStaffUserOverrides } : {}),
            verifiedAtMs: Date.now(),
          };
          await db.saveVerifiedSession(verifiedStaff);
          return toBootSession(verifiedStaff, false);
        }
      }
    } catch {
      // Fall through to signed-out
    }
    return signedOutResult();
  }
  if (!sessionRes.ok) {
    const cached = await db.loadVerifiedSession();
    return cached ? toBootSession(cached, true) : signedOutResult();
  }

  let rawSession: Record<string, unknown>;
  try {
    rawSession = await sessionRes.json() as Record<string, unknown>;
  } catch {
    return signedOutResult();
  }

  let shopName = '';
  let currencySymbol = '৳';
  const dashboardObj = (typeof rawSession.dashboard === 'object' && rawSession.dashboard !== null)
    ? rawSession.dashboard as Record<string, unknown>
    : {};
  if (typeof dashboardObj.displayName === 'string' && dashboardObj.displayName.trim()) {
    shopName = dashboardObj.displayName.trim();
  }

  try {
    const shellRes = await fetchImpl('/api/owner/app-shell', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (shellRes.ok) {
      const shellBody = await shellRes.json() as { success?: boolean; data?: { shopName?: string; currencySymbol?: string } };
      if (shellBody?.data?.shopName && shellBody.data.shopName.trim()) {
        shopName = shellBody.data.shopName.trim();
      }
      if (shellBody?.data?.currencySymbol && shellBody.data.currencySymbol.trim()) {
        currencySymbol = shellBody.data.currencySymbol.trim();
      }
    }
  } catch {
    // Non-fatal: keep dashboard displayName and default ৳ symbol
  }

  const shopId = String(rawSession.shopId || dashboardObj.shopId || 'shop-default');
  const userId = String(rawSession.ownerSubject || rawSession.userId || 'owner');
  const roleName = String(rawSession.role || 'Owner');
  const verified: VerifiedOfflineSession = {
    shopId,
    userId,
    username: userId,
    displayName: shopName || 'Shop Owner',
    roleName,
    businessName: shopName || 'HisabIQ Shop',
    timezone: 'Asia/Dhaka',
    currencySymbol,
    permissions: [...OWNER_CONNECTED_PERMISSIONS],
    features: extractEnabledFeatures(rawSession),
    isStaffSession: false,
    verifiedAtMs: Date.now(),
  };

  await db.saveVerifiedSession(verified);
  return toBootSession(verified, false);
}

export async function clearHisabiqServiceWorkerCaches(): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
    navigator.serviceWorker.controller.postMessage({ type: 'SHERERP_CLEAR_CACHES' });
  }
  if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('shererp-hisabiq-')).map(k => caches.delete(k)));
  }
}

export async function logoutSherErpSession(options: SherErpLogoutOptions = {}): Promise<void> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const clearSw = options.clearServiceWorkerCaches ?? clearHisabiqServiceWorkerCaches;
  const wipeLocalSqlite = options.wipeLocalSqlite ?? wipeLocalSqliteOnSessionLogout;

  const cached = await db.loadVerifiedSession().catch(() => null);
  const logoutEndpoint = cached?.isStaffSession ? '/api/owner/staff/logout' : '/api/owner/auth/logout';

  try {
    await fetchImpl(logoutEndpoint, {
      method: 'POST',
      credentials: 'same-origin',
    });
  } catch {
    // Clear local offline data even if network logout fails
  }

  await db.clearAllOfflineData();
  try {
    await wipeLocalSqlite();
  } catch {
    // Never block logout if local SQLite cleanup fails
  }
  await clearSw();
}

export function registerHisabiqServiceWorker(): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return;
  }
  void navigator.serviceWorker.register('/hisabiq/sw.js', { scope: '/hisabiq' }).catch(() => undefined);
  if (typeof navigator.storage?.persist === 'function') {
    void navigator.storage.persist().catch(() => undefined);
  }
}
