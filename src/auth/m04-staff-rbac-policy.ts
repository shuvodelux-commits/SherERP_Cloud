/**
 * M04/M03 (M13-W2 TypeScript): Server-Enforced Staff RBAC Route Policy & Permission Evaluator.
 *
 * Fail-closed policy mapping every `/api/owner/*` HTTP route + method to its
 * required `{ module, action, ownerOnly }` authorization tuple.
 *
 * Security invariants:
 * - Unknown `/api/owner/*` paths fail closed (`ownerOnly: true`).
 * - Owner-only security/admin/financial-integrity endpoints (Owner Google auth,
 *   Quick-PIN/trusted devices, Support audit, Delete/Edit Engine, Staff invites,
 *   audit event writes, recycle-bin restore, historical FIFO cost corrections,
 *   party/supplier opening balances, and supplier cash payouts) are NEVER
 *   accessible to Staff sessions — even `Administrator` staff.
 * - Module-scoped endpoints require an active, unrevoked Shop D1 staff session
 *   whose role grants the required module + action (`view` | `add` | `edit` | `delete`).
 */
import type {
  StaffModulePermissionEntry,
  StaffPermissionMap,
  StaffSessionSnapshot,
} from '../types/worker-env.js';

export const STAFF_SESSION_COOKIE = '__Host-shererp-staff-session' as const;
export const STAFF_SHOP_COOKIE = '__Host-shererp-staff-shop' as const;

export type StaffAction = 'view' | 'add' | 'edit' | 'delete';

export type StaffRouteRequirement =
  | { readonly ownerOnly: true; readonly module: null; readonly action: null }
  | { readonly ownerOnly: false; readonly module: string; readonly action: StaffAction };

export interface StaffRouteAccessDecision {
  readonly allowed: boolean;
  readonly reason: 'owner-only' | 'permission-denied' | 'permitted';
  readonly requirement: StaffRouteRequirement;
}

export interface StaffDeleteWindowDecision {
  readonly allowed: boolean;
  readonly reason:
    | 'unauthenticated'
    | 'admin-freedom'
    | 'permission-denied'
    | 'permitted'
    | 'delete-disabled'
    | 'invalid-date'
    | 'outside-delete-window';
  readonly window: string;
  readonly ageDays?: number;
  readonly maxDays?: number;
}

const MODULE_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  pos: ['pos', 'sales'],
  sales: ['sales', 'pos'],
  returns: ['returns', 'sales', 'pos'],
  purchases: ['purchases', 'purchase'],
  products: ['products', 'inventory', 'catalog'],
  customers: ['customers', 'parties', 'sales'],
  suppliers: ['suppliers', 'parties', 'purchases'],
  parties: ['parties', 'customers', 'suppliers'],
  warranty: ['warranty', 'sales', 'products'],
  cash: ['cash', 'cashSession', 'finance', 'pos'],
  bank: ['bank', 'finance', 'accounts'],
  expenses: ['expenses', 'expense', 'finance'],
  finance: ['finance'],
  vendors: ['vendors', 'parties'],
  reports: ['reports', 'analytics', 'daybook'],
  daybook: ['daybook', 'reports', 'cash'],
  audit: ['audit'],
  settings: ['settings'],
  users: ['users', 'team', 'settings'],
  roles: ['roles', 'team', 'settings'],
  dashboard: ['dashboard', 'pos', 'sales', 'reports'],
});

const OWNER_ONLY_PREFIXES = Object.freeze([
  '/api/owner/auth/',
  '/api/owner/portal/',
  '/api/owner/backup/',
  '/api/owner/trusted-device',
  '/api/owner/quick-login',
  '/api/owner/support',
  '/api/owner/delete-engine',
  '/api/owner/edit-engine',
  '/api/owner/users/invite',
  '/api/owner/users/reissue-invite',
  '/api/owner/products/lots/correct-cost',
] as const);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENABLED_TIME_WINDOWS = new Set(['same', '1', '3', '7', '15', '30', 'unlimited']);

function isActionGrantValueEnabled(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') {
    return ENABLED_TIME_WINDOWS.has(value.trim().toLowerCase());
  }
  return false;
}

function asPermissionMap(perms: unknown): StaffPermissionMap | null {
  return perms && typeof perms === 'object' && !Array.isArray(perms)
    ? (perms as StaffPermissionMap)
    : null;
}

/**
 * Resolves the required RBAC tuple for an `/api/owner/*` request.
 * Unknown paths fail closed with `{ ownerOnly: true }`.
 */
export function resolveStaffRouteRequirement(
  method: unknown,
  pathname: unknown,
): StaffRouteRequirement {
  const m = String(method || 'GET').toUpperCase();
  const path = String(pathname || '');
  const isRead = m === 'GET' || m === 'HEAD';

  if (!path.startsWith('/api/owner/')) {
    return { ownerOnly: true, module: null, action: null };
  }

  for (const prefix of OWNER_ONLY_PREFIXES) {
    if (path === prefix || path.startsWith(prefix)) {
      return { ownerOnly: true, module: null, action: null };
    }
  }

  // Feature/Receipt-Print Usage Quota Consume (Owner or authorized Staff POS cashier)
  if (path === '/api/owner/usage/consume') {
    return m === 'POST'
      ? { ownerOnly: false, module: 'pos', action: 'view' }
      : { ownerOnly: true, module: null, action: null };
  }

  // Dashboard & Operational Alerts
  if (path === '/api/owner/dashboard' || path === '/api/owner/app-shell') {
    return isRead
      ? { ownerOnly: false, module: 'dashboard', action: 'view' }
      : { ownerOnly: true, module: null, action: null };
  }
  if (path === '/api/owner/alerts') {
    return isRead
      ? { ownerOnly: false, module: 'dashboard', action: 'view' }
      : { ownerOnly: true, module: null, action: null };
  }
  if (path === '/api/owner/alerts/acknowledge') {
    return { ownerOnly: false, module: 'dashboard', action: 'edit' };
  }

  // M12 Phase 3 Read-Only Delta Sync (POST JSON body only; per-slice RBAC enforced in route handler)
  if (path === '/api/owner/sync/delta') {
    return m === 'POST'
      ? { ownerOnly: false, module: 'dashboard', action: 'view' }
      : { ownerOnly: true, module: null, action: null };
  }

  // Full Transactions V2
  if (path === '/api/owner/v2/sales') {
    return { ownerOnly: false, module: 'pos', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/v2/sales/void') {
    return { ownerOnly: false, module: 'sales', action: 'edit' };
  }
  if (path === '/api/owner/v2/sales/delivery-note') {
    return { ownerOnly: false, module: 'sales', action: 'edit' };
  }
  if (path === '/api/owner/v2/purchases') {
    return { ownerOnly: false, module: 'purchases', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/v2/purchases/delete') {
    return { ownerOnly: false, module: 'purchases', action: 'delete' };
  }
  if (path === '/api/owner/v2/supplier-payments') {
    return { ownerOnly: false, module: 'purchases', action: isRead ? 'view' : 'add' };
  }

  // POS & Sales
  if (path.startsWith('/api/owner/pos/')) {
    if (path === '/api/owner/pos/phone-history' || path === '/api/owner/pos/profit-preview') {
      return { ownerOnly: false, module: 'pos', action: 'view' };
    }
    if (path === '/api/owner/pos/drafts/delete') {
      return { ownerOnly: false, module: 'pos', action: 'delete' };
    }
    if (path === '/api/owner/pos/drafts/update') {
      return { ownerOnly: false, module: 'pos', action: 'edit' };
    }
    return { ownerOnly: false, module: 'pos', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/sales' || path.startsWith('/api/owner/sales/')) {
    return { ownerOnly: false, module: 'sales', action: isRead ? 'view' : 'edit' };
  }

  // Quotations & Estimates
  if (path === '/api/owner/quotations' || path.startsWith('/api/owner/quotations/')) {
    if (path === '/api/owner/quotations/convert') return { ownerOnly: false, module: 'pos', action: 'add' };
    if (path === '/api/owner/quotations/status') return { ownerOnly: false, module: 'sales', action: 'edit' };
    return { ownerOnly: false, module: 'sales', action: isRead ? 'view' : 'add' };
  }

  // Installments / EMI
  if (path === '/api/owner/installments' || path.startsWith('/api/owner/installments/')) {
    if (path.endsWith('/reverse')) return { ownerOnly: false, module: 'sales', action: 'delete' };
    if (path.endsWith('/reschedule') || path.endsWith('/settle') || path.endsWith('/return-adjustment')) {
      return { ownerOnly: false, module: 'sales', action: 'edit' };
    }
    return { ownerOnly: false, module: 'sales', action: isRead ? 'view' : 'add' };
  }

  // Cheque Register
  if (path === '/api/owner/cheques' || path.startsWith('/api/owner/cheques/')) {
    if (path.endsWith('/update') || path.endsWith('/status')) {
      return { ownerOnly: false, module: 'finance', action: 'edit' };
    }
    return { ownerOnly: false, module: 'finance', action: isRead ? 'view' : 'add' };
  }

  // Returns
  if (path.startsWith('/api/owner/returns') || path.startsWith('/api/owner/purchase-returns')) {
    const mod = path.startsWith('/api/owner/purchase-returns') ? 'purchases' : 'returns';
    if (path === '/api/owner/returns/search-customers' || path === '/api/owner/purchase-returns/search') {
      return { ownerOnly: false, module: mod, action: 'view' };
    }
    if (path.endsWith('/delete')) return { ownerOnly: false, module: mod, action: 'delete' };
    if (path.endsWith('/edit') || path.endsWith('/update')) return { ownerOnly: false, module: mod, action: 'edit' };
    return { ownerOnly: false, module: mod, action: isRead ? 'view' : 'add' };
  }

  // Purchases & Purchase Drafts
  if (path === '/api/owner/purchases' || path.startsWith('/api/owner/purchase')) {
    if (path === '/api/owner/purchase-drafts/list') {
      return { ownerOnly: false, module: 'purchases', action: 'view' };
    }
    if (path.endsWith('/delete')) {
      return { ownerOnly: false, module: 'purchases', action: 'delete' };
    }
    if (path.endsWith('/update') || path.endsWith('/status')) {
      return { ownerOnly: false, module: 'purchases', action: 'edit' };
    }
    return { ownerOnly: false, module: 'purchases', action: isRead ? 'view' : 'add' };
  }

  // Products, Catalog & Bulk Import
  if (path === '/api/owner/catalog' || path.startsWith('/api/owner/products')) {
    if (path === '/api/owner/products/lots/query' || path === '/api/owner/products/history/query') {
      return { ownerOnly: false, module: 'products', action: 'view' };
    }
    if (path.endsWith('/delete')) return { ownerOnly: false, module: 'products', action: 'delete' };
    if (path.endsWith('/update') || path.endsWith('/update-price') || path.endsWith('/adjust-stock') || path.endsWith('/status')) {
      return { ownerOnly: false, module: 'products', action: 'edit' };
    }
    return { ownerOnly: false, module: 'products', action: isRead ? 'view' : 'add' };
  }
  if (path.startsWith('/api/owner/import/')) {
    if (path === '/api/owner/import/batches' || path === '/api/owner/import/preview') {
      return { ownerOnly: false, module: 'products', action: 'view' };
    }
    return { ownerOnly: false, module: 'products', action: 'add' };
  }

  // Warranty & Serials
  if (path.startsWith('/api/owner/warranty') || path.startsWith('/api/owner/serials')) {
    if (path === '/api/owner/warranty/list') return { ownerOnly: false, module: 'warranty', action: 'view' };
    if (path.endsWith('/status')) return { ownerOnly: false, module: 'warranty', action: 'edit' };
    return { ownerOnly: false, module: 'warranty', action: isRead ? 'view' : 'add' };
  }

  // Customers, Suppliers, Parties & Counter
  if (path === '/api/owner/customers' || path.startsWith('/api/owner/customers/')) {
    if (path.endsWith('/delete') || path.endsWith('/void')) return { ownerOnly: false, module: 'customers', action: 'delete' };
    if (path.endsWith('/update')) return { ownerOnly: false, module: 'customers', action: 'edit' };
    return { ownerOnly: false, module: 'customers', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/suppliers' || path.startsWith('/api/owner/suppliers/')) {
    if (path.endsWith('/opening') || path.endsWith('/cash-pay')) {
      return { ownerOnly: true, module: null, action: null };
    }
    if (path.endsWith('/update') || path.endsWith('/status')) {
      return { ownerOnly: false, module: 'suppliers', action: 'edit' };
    }
    return { ownerOnly: false, module: 'suppliers', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/parties' || path.startsWith('/api/owner/parties/')) {
    if (path.endsWith('/opening')) return { ownerOnly: true, module: null, action: null };
    if (path === '/api/owner/parties/photo') {
      return m === 'POST'
        ? { ownerOnly: false, module: 'parties', action: 'edit' }
        : { ownerOnly: true, module: null, action: null };
    }
    if (path.endsWith('/combined-ledger') || path.endsWith('/statement')) {
      return { ownerOnly: false, module: 'parties', action: 'view' };
    }
    if (path.endsWith('/delete') || path.endsWith('/void') || path.endsWith('/archive')) {
      return { ownerOnly: false, module: 'parties', action: 'delete' };
    }
    if (
      path.endsWith('/update') ||
      path.endsWith('/status') ||
      path.endsWith('/opening-audited') ||
      path.endsWith('/adjustments')
    ) {
      return { ownerOnly: false, module: 'parties', action: 'edit' };
    }
    return { ownerOnly: false, module: 'parties', action: isRead ? 'view' : 'add' };
  }
  if (path.startsWith('/api/owner/counter/') || path.startsWith('/api/owner/ledger/')) {
    return { ownerOnly: false, module: 'parties', action: 'view' };
  }

  // Cash Session, Cash Reconciliation, Bank, Expenses & Finance
  if (path === '/api/owner/cash-session' || path.startsWith('/api/owner/cash-session/')) {
    return { ownerOnly: false, module: 'cash', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/cash-reconciliation/rows' || path === '/api/owner/cash-reconciliation/candidates') {
    return { ownerOnly: false, module: 'cash', action: 'view' };
  }
  if (path.startsWith('/api/owner/bank/')) {
    if (path === '/api/owner/bank/ledger') {
      return { ownerOnly: false, module: 'bank', action: 'view' };
    }
    if (path.endsWith('/update') || path.endsWith('/status')) {
      return { ownerOnly: false, module: 'bank', action: 'edit' };
    }
    return { ownerOnly: false, module: 'bank', action: isRead ? 'view' : 'add' };
  }
  if (path === '/api/owner/expenses' || path.startsWith('/api/owner/expenses/')) {
    if (path === '/api/owner/expenses/ledger') {
      return { ownerOnly: false, module: 'expenses', action: 'view' };
    }
    if (path.endsWith('/update') || path.endsWith('/void')) return { ownerOnly: false, module: 'expenses', action: 'edit' };
    return { ownerOnly: false, module: 'expenses', action: isRead ? 'view' : 'add' };
  }
  if (path.startsWith('/api/owner/finance/')) {
    if (path === '/api/owner/finance/ledger') {
      return { ownerOnly: false, module: 'finance', action: 'view' };
    }
    if (path.endsWith('/reverse')) return { ownerOnly: false, module: 'finance', action: 'delete' };
    if (path.endsWith('/update') || path.endsWith('/status')) return { ownerOnly: false, module: 'finance', action: 'edit' };
    return { ownerOnly: false, module: 'finance', action: isRead ? 'view' : 'add' };
  }

  // Vendors
  if (path === '/api/owner/vendors' || path.startsWith('/api/owner/vendors/')) {
    return { ownerOnly: false, module: 'vendors', action: isRead ? 'view' : 'add' };
  }

  // Daybook, Reports, Audit Ledger & Recycle Bin
  if (path.startsWith('/api/owner/daybook')) {
    return { ownerOnly: false, module: 'daybook', action: 'view' };
  }
  if (path.startsWith('/api/owner/reports')) {
    return { ownerOnly: false, module: 'reports', action: 'view' };
  }
  if (path.startsWith('/api/owner/audit/')) {
    if (path === '/api/owner/audit/events') return { ownerOnly: true, module: null, action: null };
    return { ownerOnly: false, module: 'audit', action: 'view' };
  }
  if (path === '/api/owner/recycle-bin') {
    return { ownerOnly: false, module: 'audit', action: 'view' };
  }
  if (path === '/api/owner/recycle-bin/restore') {
    return { ownerOnly: true, module: null, action: null };
  }

  // SMS Alerts & Reminders
  if (path === '/api/owner/sms/settings') {
    return isRead
      ? { ownerOnly: false, module: 'parties', action: 'view' }
      : { ownerOnly: false, module: 'settings', action: 'edit' };
  }
  if (path === '/api/owner/sms/logs') {
    return isRead
      ? { ownerOnly: false, module: 'parties', action: 'view' }
      : { ownerOnly: true, module: null, action: null };
  }
  if (path === '/api/owner/sms/send') {
    return { ownerOnly: false, module: 'parties', action: 'add' };
  }
  if (path === '/api/owner/sms/logs/clear') {
    return { ownerOnly: true, module: null, action: null };
  }

  // Settings & Invoice Profile
  if (
    path === '/api/owner/settings' ||
    path.startsWith('/api/owner/settings/') ||
    path === '/api/owner/invoice-profile'
  ) {
    return { ownerOnly: false, module: 'settings', action: isRead ? 'view' : 'edit' };
  }

  // Staff/Role Directory Reads (non-invite)
  if (path === '/api/owner/users' || path === '/api/owner/roles') {
    return isRead
      ? { ownerOnly: false, module: 'users', action: 'view' }
      : { ownerOnly: true, module: null, action: null };
  }

  // Default: fail closed (Owner-only)
  return { ownerOnly: true, module: null, action: null };
}

function moduleGrantsAction(entry: unknown, action: string): boolean {
  if (entry === true) return true;
  if (!entry || typeof entry !== 'object') return false;
  const rec = entry as StaffModulePermissionEntry;
  if (action === 'view') {
    return Boolean(
      isActionGrantValueEnabled(rec.view) ||
      rec.add === true ||
      isActionGrantValueEnabled(rec.edit) ||
      isActionGrantValueEnabled(rec.delete),
    );
  }
  if (action === 'edit') {
    return isActionGrantValueEnabled(rec.edit);
  }
  if (action === 'delete') {
    return isActionGrantValueEnabled(rec.delete);
  }
  return rec[action] === true;
}

/**
 * Evaluates whether a validated Staff session is permitted to access `(module, action)`.
 */
export function hasStaffModulePermission(
  staffSession: StaffSessionSnapshot | null | undefined,
  module: string | null | undefined,
  action: StaffAction | string = 'view',
): boolean {
  if (!staffSession || staffSession.authenticated !== true) return false;
  const perms = asPermissionMap(staffSession.permissions);
  if (staffSession.role === 'Administrator' || perms?.all === true) {
    return true;
  }
  if (typeof module !== 'string' || !module) return false;
  if (!perms) return false;

  // If the Owner explicitly configured permissions for this exact module, treat it as authoritative
  // so restricting e.g. `returns: { add: false }` is never bypassed by `pos: { add: true }`.
  if (Object.hasOwn(perms, module)) {
    return moduleGrantsAction(perms[module], action);
  }

  const candidates = MODULE_ALIASES[module] || [module];
  for (const key of candidates) {
    if (Object.hasOwn(perms, key) && moduleGrantsAction(perms[key], action)) {
      return true;
    }
  }
  return false;
}

/**
 * Full route-level RBAC decision for a validated Staff session.
 */
export function evaluateStaffRouteAccess(
  method: unknown,
  pathname: unknown,
  staffSession: StaffSessionSnapshot | null | undefined,
): StaffRouteAccessDecision {
  const requirement = resolveStaffRouteRequirement(method, pathname);
  if (requirement.ownerOnly) {
    return {
      allowed: false,
      reason: 'owner-only',
      requirement,
    };
  }
  if (!hasStaffModulePermission(staffSession, requirement.module, requirement.action)) {
    return {
      allowed: false,
      reason: 'permission-denied',
      requirement,
    };
  }
  return {
    allowed: true,
    reason: 'permitted',
    requirement,
  };
}

/**
 * Enforces Owner-configured per-module Staff Delete Windows from Settings -> Roles:
 * `'disabled'`/`'none'` (denied), `'same'` (0 days), `'1'`, `'3'`, `'7'`, `'15'`, `'30'`, `'unlimited'`.
 * Owners/Administrators (or `permissions.all === true`) always operate in full freedom mode.
 */
export function evaluateStaffDeleteWindow(
  staffSession: StaffSessionSnapshot | null | undefined,
  moduleKey: unknown,
  recordDateIso: unknown,
  todayIso: unknown,
): StaffDeleteWindowDecision {
  if (!staffSession || staffSession.authenticated !== true) {
    return { allowed: false, reason: 'unauthenticated', window: 'disabled' };
  }
  const perms = asPermissionMap(staffSession.permissions);
  if (staffSession.role === 'Administrator' || perms?.all === true) {
    return { allowed: true, reason: 'admin-freedom', window: 'unlimited' };
  }
  if (!perms || typeof moduleKey !== 'string' || !moduleKey) {
    return { allowed: false, reason: 'permission-denied', window: 'disabled' };
  }

  let entry: unknown = null;
  if (Object.hasOwn(perms, moduleKey)) {
    entry = perms[moduleKey];
  } else {
    for (const candidate of MODULE_ALIASES[moduleKey] || [moduleKey]) {
      if (Object.hasOwn(perms, candidate)) {
        entry = perms[candidate];
        break;
      }
    }
  }
  if (!entry || typeof entry !== 'object') {
    return { allowed: false, reason: 'permission-denied', window: 'disabled' };
  }
  const win = (entry as StaffModulePermissionEntry).delete;
  if (win === true || win === 'unlimited') {
    return { allowed: true, reason: 'permitted', window: 'unlimited' };
  }
  if (!win || win === 'disabled' || win === 'none') {
    return { allowed: false, reason: 'delete-disabled', window: 'disabled' };
  }
  if (
    typeof recordDateIso !== 'string' || !ISO_DATE_RE.test(recordDateIso) ||
    typeof todayIso !== 'string' || !ISO_DATE_RE.test(todayIso)
  ) {
    return { allowed: false, reason: 'invalid-date', window: String(win) };
  }
  const maxDays = win === 'same' ? 0 : Number.parseInt(String(win), 10);
  if (!Number.isSafeInteger(maxDays) || maxDays < 0) {
    return { allowed: false, reason: 'delete-disabled', window: String(win) };
  }
  const recMs = Date.parse(`${recordDateIso}T00:00:00Z`);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const ageDays = Math.floor((todayMs - recMs) / 86_400_000);
  if (ageDays < 0 || ageDays > maxDays) {
    return { allowed: false, reason: 'outside-delete-window', window: String(win), ageDays, maxDays };
  }
  return { allowed: true, reason: 'permitted', window: String(win), ageDays, maxDays };
}
