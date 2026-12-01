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

export interface SherErpBootSession {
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
    ['supportAuditEnabled', 'support-audit'],
  ];
  for (const [flag, feature] of flagMap) {
    if (raw[flag] === true) features.push(feature);
  }
  features.push('offline-pwa');
  return features;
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
    businessName: shopName || 'SherERP Shop',
    timezone: 'Asia/Dhaka',
    currencySymbol,
    permissions: [...OWNER_CONNECTED_PERMISSIONS],
    features: extractEnabledFeatures(rawSession),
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

  try {
    await fetchImpl('/api/owner/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
    });
  } catch {
    // Clear local offline data even if network logout fails
  }

  await db.clearAllOfflineData();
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
