import type { IntegrationMode } from './config.ts';
import type { SessionSnapshot } from './session.ts';

/**
 * Pure helper to resolve effective permission codes.
 * In connected mode, permissions come strictly from the server-verified SessionSnapshot
 * (never from local preview/demo role fixtures).
 */
export function resolveEffectivePermissions(
  mode: IntegrationMode,
  snapshot: SessionSnapshot,
  previewPermissions: readonly string[],
): readonly string[] {
  if (mode === 'connected') {
    return snapshot.status === 'authenticated' ? snapshot.permissions : [];
  }
  if (mode === 'shererp' && snapshot.status === 'authenticated' && snapshot.features.includes('staff-rbac')) {
    return snapshot.permissions;
  }
  return previewPermissions;
}

/**
 * Maps ERP navigation group/child permission identifiers onto the canonical
 * permission codes defined in worker/src/domain/permissions.ts (ALL_PERMISSIONS).
 */
export const CONNECTED_NAV_PERMISSION_MAP: Record<string, readonly string[]> = {
  team: ['user.account.view', 'user.role.view'],
  money: ['cash.account.view', 'cash.daily.view', 'bank.account.view', 'money.account.manage', 'audit.event.view'],
  export: ['settings.setting.view', 'audit.event.view'],
  notifications: ['settings.setting.view'],
  pos: ['sale.invoice.create', 'sale.invoice.view'],
  sales: ['sale.invoice.view'],
  counter: ['cash.daily.view', 'sale.payment.record', 'purchase.payment.record'],
  purchases: ['purchase.bill.view'],
  vendor: ['party.vendor.view', 'party.vendor.manage'],
  products: [
    'catalog.product.view',
    'inventory.stock.view',
    'catalog.unit.manage',
    'catalog.brand.manage',
    'catalog.category.manage',
  ],
  parties: [
    'party.customer.view',
    'party.customer.manage',
    'party.supplier.view',
    'party.supplier.manage',
    'party.vendor.view',
    'party.vendor.manage',
  ],
  expenses: ['expense.record.view', 'expense.record.create', 'expense.view', 'expense.create'],
  finance: ['cash.account.view', 'cash.daily.view', 'bank.account.view', 'money.movement.create', 'finance.view'],
  accounts: ['money.account.manage', 'audit.event.view'],
  daybook: ['cash.daily.view', 'audit.event.view', 'money.movement.create', 'daybook.view'],
  warranty: ['sale.invoice.view', 'warranty.view'],
  reports: ['audit.event.view', 'settings.setting.view', 'report.view'],
  settings: ['settings.setting.view', 'user.account.view', 'user.role.view'],
};

/**
 * Evaluates whether an authenticated connected user can access a navigation item
 * using server-owned permissions and role metadata (never preview team fixtures).
 */
export function resolveConnectedNavAccess(
  snapshot: SessionSnapshot,
  permission: string,
): boolean {
  if (snapshot.status !== 'authenticated') return false;
  if (permission === 'owner') {
    const role = snapshot.roleName.trim().toLowerCase();
    return role === 'owner' || snapshot.permissions.includes('user.role.manage');
  }
  const requiredAny = CONNECTED_NAV_PERMISSION_MAP[permission];
  if (requiredAny) {
    return requiredAny.some((code) => snapshot.permissions.includes(code));
  }
  return snapshot.permissions.includes(permission);
}
