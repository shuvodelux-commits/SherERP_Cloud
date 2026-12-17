/**
 * Shared route chunk loaders & background prefetcher for instant zero-flash navigation.
 * Keeps Vite code-splitting while ensuring core ERP modules open immediately on click.
 */

type Loader = () => Promise<unknown>;

export const routeLoaders = {
  dashboard: () => import('../pages/Dashboard'),
  pos: () => import('../pages/Pos'),
  sales: () => import('../pages/SalesWithSmsReceipt'),
  purchases: () => import('../pages/Purchases'),
  purchaseEditor: () => import('../pages/PurchaseEditor'),
  products: () => import('../pages/Products'),
  parties: () => import('../pages/Parties'),
  expenses: () => import('../pages/Expenses'),
  finance: () => import('../pages/Finance'),
  daybook: () => import('../pages/Daybook'),
  accounts: () => import('../pages/Accounts'),
  vendors: () => import('../pages/Vendors'),
  vendorV2: () => import('../pages/VendorV2'),
  quotations: () => import('../pages/Quotations'),
  warranty: () => import('../pages/Warranty'),
  reconciliation: () => import('../pages/Reconciliation'),
  reports: () => import('../pages/Reports'),
  auditLedger: () => import('../pages/AuditLedger'),
  recycleBin: () => import('../pages/RecycleBin'),
  globalSearch: () => import('../pages/GlobalSearch'),
  notifications: () => import('../pages/SmsAlertsCenter'),
  settings: () => import('../settings/TenantSettingsPage'),
} as const;

const pathPrefixToLoader: ReadonlyArray<[string, Loader]> = [
  ['/app/dashboard', routeLoaders.dashboard],
  ['/app/pos', routeLoaders.pos],
  ['/app/sales', routeLoaders.sales],
  ['/app/purchases/new', routeLoaders.purchaseEditor],
  ['/app/purchases', routeLoaders.purchases],
  ['/app/products', routeLoaders.products],
  ['/app/parties', routeLoaders.parties],
  ['/app/expenses', routeLoaders.expenses],
  ['/app/finance', routeLoaders.finance],
  ['/app/counter', routeLoaders.finance],
  ['/app/daybook', routeLoaders.daybook],
  ['/app/accounts', routeLoaders.accounts],
  ['/app/vendors', routeLoaders.vendors],
  ['/app/vendor-v2', routeLoaders.vendorV2],
  ['/app/quotations', routeLoaders.quotations],
  ['/app/warranty', routeLoaders.warranty],
  ['/app/reconciliation', routeLoaders.reconciliation],
  ['/app/reports', routeLoaders.reports],
  ['/app/audit-ledger', routeLoaders.auditLedger],
  ['/app/recycle-bin', routeLoaders.recycleBin],
  ['/app/search', routeLoaders.globalSearch],
  ['/app/notifications', routeLoaders.notifications],
  ['/app/settings', routeLoaders.settings],
];

const preloaded = new WeakSet<Loader>();
let idleScheduled = false;

export function preloadRoute(path: string): void {
  const clean = path.split('?')[0].split('#')[0];
  for (const [prefix, loader] of pathPrefixToLoader) {
    if (clean === prefix || clean.startsWith(prefix + '/')) {
      if (preloaded.has(loader)) return;
      preloaded.add(loader);
      void loader().catch(() => {
        preloaded.delete(loader);
      });
      return;
    }
  }
}

const CORE_IDLE_QUEUE: readonly Loader[] = [
  routeLoaders.pos,
  routeLoaders.sales,
  routeLoaders.purchases,
  routeLoaders.products,
  routeLoaders.parties,
  routeLoaders.expenses,
  routeLoaders.finance,
  routeLoaders.daybook,
  routeLoaders.reports,
  routeLoaders.settings,
  routeLoaders.vendors,
  routeLoaders.accounts,
];

/** Warm core ERP route chunks in parallel batches during browser idle time so menu clicks open in 0ms. */
export function preloadCoreRoutesOnIdle(): void {
  if (idleScheduled || typeof window === 'undefined') return;
  idleScheduled = true;

  const BATCH_SIZE = 3;
  const runBatch = (index: number) => {
    if (index >= CORE_IDLE_QUEUE.length) return;
    for (const loader of CORE_IDLE_QUEUE.slice(index, index + BATCH_SIZE)) {
      if (!preloaded.has(loader)) {
        preloaded.add(loader);
        void loader().catch(() => {
          preloaded.delete(loader);
        });
      }
    }
    const schedule = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof schedule === 'function') {
      schedule(() => runBatch(index + BATCH_SIZE), { timeout: 600 });
    } else {
      window.setTimeout(() => runBatch(index + BATCH_SIZE), 80);
    }
  };

  window.setTimeout(() => runBatch(0), 150);
}
