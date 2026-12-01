/**
 * MVP navigation gate for `magic-saas` Control Center.
 *
 * Keeps all optional SaaS modules (billing, subscriptions, invoices, packages,
 * SMS admin, tickets, KB, announcements, reports) intact in the codebase while
 * exposing ONLY the core MVP tabs (Approvals Inbox, Businesses, Read-Only
 * Support, Audit Log) until optional modules are enabled later.
 */
export const MAGIC_SAAS_MVP_ROUTES = Object.freeze([
  '/saas/home',
  '/saas/tenants',
  '/saas/support',
  '/saas/audit',
]);

const MVP_ROUTE_SET = new Set<string>(MAGIC_SAAS_MVP_ROUTES);

export interface NavItemLike {
  readonly to: string;
  readonly label: string;
}

export interface NavGroupLike<T extends NavItemLike = NavItemLike> {
  readonly label: string;
  readonly items: readonly T[];
}

export function isMagicSaasMvpRoute(path: string): boolean {
  if (MVP_ROUTE_SET.has(path)) return true;
  return path.startsWith('/saas/tenants/');
}

export function filterMagicSaasNavForMvp<
  T extends NavItemLike,
  G extends NavGroupLike<T>,
>(groups: readonly G[], mvpOnly = true): G[] {
  if (!mvpOnly) return groups.map(g => ({ ...g, items: [...g.items] }));
  return groups
    .map(group => ({
      ...group,
      items: group.items.filter(item => MVP_ROUTE_SET.has(item.to)),
    }))
    .filter(group => group.items.length > 0);
}
