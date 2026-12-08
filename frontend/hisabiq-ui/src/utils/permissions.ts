import type { TransactionSource } from '../types/transactions.ts';
import type { AuditSourceRecord } from '../types/audit';
type PermissionSource = TransactionSource | AuditSourceRecord['source'];

export type PermissionGroup = 'sales' | 'purchases' | 'expenses' | 'finance' | 'accounts' | 'products';
export type SourceAction = 'view' | 'edit' | 'delete';
export type DaybookAction = 'open' | 'edit' | 'delete';
export type AuditAction = 'view' | 'correct' | 'delete';

export function sourcePermissionGroup(source: PermissionSource): PermissionGroup {
  if (source === 'sale' || source === 'sale-return' || source === 'customer-payment') return 'sales';
  if (source === 'purchase' || source === 'purchase-return' || source === 'supplier-payment') return 'purchases';
  if (source === 'expense') return 'expenses';
  if (source === 'finance' || source === 'transfer' || source === 'cheque') return 'finance';
  if (source === 'stock-adjustment') return 'products';
  return 'accounts';
}

function has(granted: ReadonlySet<string>, permission: string) {
  return granted.has(permission);
}

function sourcePermission(source: PermissionSource, action: SourceAction) {
  return sourcePermissionGroup(source) + '.' + action;
}

export function canDaybookAction(action: DaybookAction, source: TransactionSource, granted: ReadonlySet<string>) {
  if (!has(granted, 'daybook.view')) return false;
  if (action === 'open') return has(granted, sourcePermission(source, 'view'));
  if (action === 'edit') return has(granted, sourcePermission(source, 'edit'));
  return has(granted, sourcePermission(source, 'delete'));
}

export function canAuditAction(action: AuditAction, source: PermissionSource, granted: ReadonlySet<string>) {
  if (!has(granted, 'audit.view')) return false;
  if (action === 'view') return true;
  if (action === 'correct') return has(granted, 'audit.correct') && has(granted, sourcePermission(source, 'edit'));
  return has(granted, 'audit.delete') && has(granted, sourcePermission(source, 'delete'));
}

export const demoPermissions: ReadonlySet<string> = new Set([
  'daybook.view',
  'audit.view',
  'audit.correct',
  'audit.delete',
  'sales.view', 'sales.edit', 'sales.delete',
  'purchases.view', 'purchases.edit', 'purchases.delete',
  'expenses.view', 'expenses.edit', 'expenses.delete',
  'finance.view', 'finance.edit', 'finance.delete',
  'accounts.view', 'accounts.edit', 'accounts.delete',
  'products.view', 'products.edit', 'products.delete'
]);


export function daybookActionAvailability(source: TransactionSource, granted: ReadonlySet<string>) {
  return {
    open: canDaybookAction('open', source, granted),
    edit: canDaybookAction('edit', source, granted),
    delete: canDaybookAction('delete', source, granted)
  };
}

export function auditActionAvailability(source: PermissionSource, granted: ReadonlySet<string>) {
  return {
    view: canAuditAction('view', source, granted),
    correct: canAuditAction('correct', source, granted),
    delete: canAuditAction('delete', source, granted)
  };
}

export type SessionPermissionInput = {
  readonly status?: string;
  readonly roleName?: string;
  readonly permissions?: readonly string[];
} | null | undefined;

export function resolveGrantedPermissions(
  snapshot: SessionPermissionInput,
  liveMode: boolean,
): ReadonlySet<string> {
  if (!liveMode) return demoPermissions;
  if (!snapshot || snapshot.status !== 'authenticated') return new Set<string>();
  const raw = new Set(snapshot.permissions ?? []);
  const granted = new Set<string>();
  const isOwner = String(snapshot.roleName ?? '').trim().toLowerCase() === 'owner';

  if (isOwner) {
    for (const p of demoPermissions) granted.add(p);
    granted.add('parties.view');
    granted.add('parties.edit');
    granted.add('parties.delete');
    return granted;
  }

  for (const p of raw) granted.add(p);
  if (raw.has('daybook.view')) granted.add('daybook.view');
  if (raw.has('audit.view') || raw.has('daybook.view') || raw.has('report.view')) granted.add('audit.view');
  if (raw.has('audit.correct') || raw.has('audit.edit')) granted.add('audit.correct');
  if (raw.has('audit.delete')) granted.add('audit.delete');

  if (raw.has('sale.invoice.view') || raw.has('sale.return.view')) granted.add('sales.view');
  if (raw.has('sale.invoice.edit') || raw.has('sale.payment.record') || raw.has('sale.return.create')) granted.add('sales.edit');
  if (raw.has('sale.invoice.void')) granted.add('sales.delete');

  if (raw.has('purchase.bill.view') || raw.has('purchase.return.view')) granted.add('purchases.view');
  if (raw.has('purchase.bill.edit') || raw.has('purchase.payment.record') || raw.has('purchase.return.create')) granted.add('purchases.edit');
  if (raw.has('purchase.bill.void')) granted.add('purchases.delete');

  if (raw.has('expense.view')) granted.add('expenses.view');
  if (raw.has('expense.edit') || raw.has('expense.create')) granted.add('expenses.edit');
  if (raw.has('expense.delete')) granted.add('expenses.delete');

  if (raw.has('finance.view')) granted.add('finance.view');
  if (raw.has('finance.edit') || raw.has('finance.create')) granted.add('finance.edit');
  if (raw.has('finance.delete')) granted.add('finance.delete');

  if (raw.has('money.account.view') || raw.has('money.movement.view') || raw.has('cash.account.view') || raw.has('bank.account.view')) granted.add('accounts.view');
  if (raw.has('money.account.manage') || raw.has('money.movement.create')) granted.add('accounts.edit');
  if (raw.has('money.account.manage')) granted.add('accounts.delete');

  if (raw.has('catalog.product.view') || raw.has('inventory.stock.view')) granted.add('products.view');
  if (raw.has('catalog.product.edit') || raw.has('catalog.product.manage') || raw.has('inventory.stock.adjust')) granted.add('products.edit');
  if (raw.has('catalog.product.delete') || raw.has('catalog.product.manage')) granted.add('products.delete');

  if (raw.has('party.view') || raw.has('party.customer.view') || raw.has('party.supplier.view') || raw.has('party.vendor.view')) granted.add('parties.view');
  if (raw.has('party.edit') || raw.has('party.create') || raw.has('party.customer.manage') || raw.has('party.supplier.manage') || raw.has('party.vendor.manage')) granted.add('parties.edit');
  if (raw.has('party.delete')) granted.add('parties.delete');

  return granted;
}
