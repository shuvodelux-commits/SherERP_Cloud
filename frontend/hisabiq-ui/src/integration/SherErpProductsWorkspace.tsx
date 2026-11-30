import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Boxes,
  Layers,
  Package,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import { useSession } from './SessionProvider.tsx';
import {
  fetchSherErpProducts,
  type SherErpCatalogProduct,
  type SherErpProductsResult,
} from './shererp-products-adapter.ts';

function formatMoney(amount: number | null, symbol = '৳'): string {
  if (amount === null || !Number.isFinite(amount)) return '—';
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${symbol}${formatted}`;
}

function formatQty(qty: number): string {
  return new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(Number.isFinite(qty) ? qty : 0);
}

function formatDhakaTime(ms: number | null): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

type FilterStatus = 'all' | 'active' | 'low-stock' | 'inactive';
type ActiveTab = 'catalog' | 'lots';

export function SherErpProductsWorkspace() {
  const { offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpProductsResult | null>(null);
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<FilterStatus>('all');
  const [activeTab, setActiveTab] = useState<ActiveTab>('catalog');

  const loadProducts = useCallback(async () => {
    setLoading(true);
    const next = await fetchSherErpProducts({
      isOnline: () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    });
    setResult(next);
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const filteredProducts = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    return payload.products.filter((item: SherErpCatalogProduct) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      const isInactive = item.status.toLowerCase() === 'inactive';
      if (statusFilter === 'active' && isInactive) return false;
      if (statusFilter === 'inactive' && !isInactive) return false;
      if (statusFilter === 'low-stock' && !item.isLowStock) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.nameBn.toLowerCase().includes(q) ||
        item.productId.toLowerCase().includes(q) ||
        item.sku.toLowerCase().includes(q) ||
        item.barcode.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.brand.toLowerCase().includes(q)
      );
    });
  }, [payload, query, categoryFilter, statusFilter]);

  const filteredLots = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    if (!q) return payload.lots;
    return payload.lots.filter(
      lot =>
        lot.lotId.toLowerCase().includes(q) ||
        lot.productId.toLowerCase().includes(q) ||
        lot.productName.toLowerCase().includes(q) ||
        lot.purchaseId.toLowerCase().includes(q),
    );
  }, [payload, query]);

  return (
    <section
      aria-label={text('Products & Inventory', 'পণ্য ও স্টক')}
      data-shererp-products=""
      data-shererp-products-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Products & Inventory · Offline IndexedDB Snapshot', 'পণ্য ও স্টক · অফলাইন স্ন্যাপশট')
                : text('Products & Inventory · Live Cloudflare D1 Catalog', 'পণ্য ও স্টক · লাইভ ক্লাউডফ্লেয়ার ডি১')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Products & Inventory', 'পণ্য ও স্টক')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Live catalog and FIFO stock lots cached for offline browsing. For product writes, use Classic ERP (/app) until write sync is enabled.',
                'লাইভ পণ্য তালিকা ও FIFO স্টক লট অফলাইনে দেখার জন্য সংরক্ষিত। নতুন পণ্য যোগ/সম্পাদনার জন্য পুরোনো ইআরপি (/app) ব্যবহার করুন।',
              )}
              {savedStamp ? ` · ${text('Updated', 'আপডেট')}: ${savedStamp}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!offlineMode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                className="gap-1.5"
                onClick={() => { void loadProducts(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
            <a
              href="/app"
              className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
            >
              {text('Manage in Classic ERP (/app)', 'পুরোনো ইআরপি (/app)')}
            </a>
          </div>
        </div>
      </header>

      {loading && !payload ? (
        <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          ))}
        </div>
      ) : payload ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-shererp-products-summary="">
            <SummaryCard
              icon={<Package className="size-4 text-teal-600" aria-hidden="true" />}
              label={text('Total Products', 'মোট পণ্য')}
              value={String(payload.summary.totalProducts)}
              sub={text(`${payload.summary.activeProducts} active`, `${payload.summary.activeProducts}টি সক্রিয়`)}
            />
            <SummaryCard
              icon={<AlertTriangle className="size-4 text-amber-600" aria-hidden="true" />}
              label={text('Low / Out of Stock', 'কম / শেষ স্টক')}
              value={String(payload.summary.lowStockCount)}
              sub={text('Active items at or below minimum', 'সর্বনিম্ন সীমার নিচে সক্রিয় পণ্য')}
            />
            <SummaryCard
              icon={<Boxes className="size-4 text-sky-600" aria-hidden="true" />}
              label={text('Stock Units', 'মোট স্টক পরিমাণ')}
              value={formatQty(payload.summary.totalStockUnits)}
              sub={text('Sum of active base units', 'সক্রিয় পণ্যের মোট ইউনিট')}
            />
            <SummaryCard
              icon={<Layers className="size-4 text-emerald-600" aria-hidden="true" />}
              label={text('Estimated Stock Value', 'আনুমানিক স্টক মূল্য')}
              value={formatMoney(payload.summary.totalStockValue)}
              sub={text('Cost or listed price basis', 'ক্রয়মূল্য বা বিক্রয়মূল্য অনুযায়ী')}
            />
          </div>

          <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-lg border border-border bg-background p-1">
                <button
                  type="button"
                  data-shererp-products-tab="catalog"
                  onClick={() => setActiveTab('catalog')}
                  className={
                    'rounded-md px-3 py-1.5 text-xs font-medium transition-colors ' +
                    (activeTab === 'catalog'
                      ? 'bg-teal-600 text-white'
                      : 'text-ink-600 hover:text-ink')
                  }
                >
                  {text(`Catalog (${filteredProducts.length})`, `পণ্য তালিকা (${filteredProducts.length})`)}
                </button>
                <button
                  type="button"
                  data-shererp-products-tab="lots"
                  onClick={() => setActiveTab('lots')}
                  className={
                    'rounded-md px-3 py-1.5 text-xs font-medium transition-colors ' +
                    (activeTab === 'lots'
                      ? 'bg-teal-600 text-white'
                      : 'text-ink-600 hover:text-ink')
                  }
                >
                  {text(`FIFO Stock Lots (${filteredLots.length})`, `FIFO স্টক লট (${filteredLots.length})`)}
                </button>
              </div>

              <div className="flex flex-1 flex-wrap items-center justify-end gap-2 min-w-[220px]">
                <label className="relative flex-1 min-w-[180px] max-w-xs">
                  <span className="sr-only">{text('Search products', 'পণ্য খুঁজুন')}</span>
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={text('Search name, SKU, ID, brand…', 'নাম, SKU, আইডি, ব্র্যান্ড খুঁজুন…')}
                    data-shererp-products-search=""
                    className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                  />
                </label>

                {activeTab === 'catalog' && (
                  <>
                    <select
                      aria-label={text('Filter by category', 'ক্যাটাগরি ফিল্টার')}
                      value={categoryFilter}
                      onChange={e => setCategoryFilter(e.target.value)}
                      className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs text-ink focus:border-teal-600 focus:outline-none"
                    >
                      <option value="all">{text('All Categories', 'সব ক্যাটাগরি')}</option>
                      {payload.categories.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>

                    <select
                      aria-label={text('Filter by status', 'স্ট্যাটাস ফিল্টার')}
                      value={statusFilter}
                      onChange={e => setStatusFilter(e.target.value as FilterStatus)}
                      className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs text-ink focus:border-teal-600 focus:outline-none"
                    >
                      <option value="all">{text('All Status', 'সব স্ট্যাটাস')}</option>
                      <option value="active">{text('Active', 'সক্রিয়')}</option>
                      <option value="low-stock">{text('Low Stock', 'কম স্টক')}</option>
                      <option value="inactive">{text('Inactive', 'নিষ্ক্রিয়')}</option>
                    </select>
                  </>
                )}
              </div>
            </div>

            {activeTab === 'catalog' ? (
              filteredProducts.length === 0 ? (
                <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                  {payload.products.length === 0
                    ? text('No products found in this shop yet.', 'এই দোকানে এখনো কোনো পণ্য যোগ করা হয়নি।')
                    : text('No products match the current search or filters.', 'বর্তমান ফিল্টারে কোনো পণ্য পাওয়া যায়নি।')}
                </div>
              ) : (
                <>
                  {/* Desktop table */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                          <th className="py-2.5 pr-3">{text('Product', 'পণ্য')}</th>
                          <th className="py-2.5 px-3">{text('Category / Brand', 'ক্যাটাগরি / ব্র্যান্ড')}</th>
                          <th className="py-2.5 px-3">{text('Unit', 'ইউনিট')}</th>
                          <th className="py-2.5 px-3 text-right">{text('Sell Price', 'বিক্রয়মূল্য')}</th>
                          <th className="py-2.5 px-3 text-right">{text('Purchase Cost', 'ক্রয়মূল্য')}</th>
                          <th className="py-2.5 px-3 text-right">{text('Stock', 'স্টক')}</th>
                          <th className="py-2.5 pl-3 text-right">{text('Status', 'স্ট্যাটাস')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {filteredProducts.map(item => (
                          <tr key={item.productId} data-shererp-product-row={item.productId} className="hover:bg-ink-50/50">
                            <td className="py-2.5 pr-3">
                              <div className="font-medium text-ink">{item.name}</div>
                              <div className="text-[11px] text-ink-500">
                                {item.productId}
                                {item.nameBn ? ` · ${item.nameBn}` : ''}
                                {item.sku ? ` · SKU: ${item.sku}` : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-ink-600">
                              <div>{item.category || '—'}</div>
                              {item.brand && <div className="text-[11px] text-ink-400">{item.brand}</div>}
                            </td>
                            <td className="py-2.5 px-3 text-ink-600">{item.unit}</td>
                            <td className="py-2.5 px-3 text-right font-medium tabular-nums text-ink">
                              {formatMoney(item.listedPrice)}
                            </td>
                            <td className="py-2.5 px-3 text-right tabular-nums text-ink-600">
                              {formatMoney(item.savedPurchasePrice)}
                            </td>
                            <td className="py-2.5 px-3 text-right font-medium tabular-nums">
                              <span className={item.isLowStock ? 'text-amber-700 dark:text-amber-300' : 'text-ink'}>
                                {formatQty(item.stock)}
                              </span>
                            </td>
                            <td className="py-2.5 pl-3 text-right">
                              <StatusBadge status={item.status} isLowStock={item.isLowStock} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile cards (390px zero-overflow layout) */}
                  <div className="space-y-2.5 md:hidden">
                    {filteredProducts.map(item => (
                      <article
                        key={item.productId}
                        data-shererp-product-card={item.productId}
                        className="rounded-lg border border-border bg-background p-3 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h2 className="truncate text-sm font-medium text-ink">{item.name}</h2>
                            <p className="truncate text-[11px] text-ink-500">
                              {item.productId}
                              {item.category ? ` · ${item.category}` : ''}
                              {item.brand ? ` · ${item.brand}` : ''}
                            </p>
                          </div>
                          <StatusBadge status={item.status} isLowStock={item.isLowStock} />
                        </div>
                        <div className="grid grid-cols-3 gap-2 border-t border-border pt-2 text-[11px]">
                          <div>
                            <span className="block text-ink-500">{text('Sell', 'বিক্রয়')}</span>
                            <span className="font-medium tabular-nums text-ink">{formatMoney(item.listedPrice)}</span>
                          </div>
                          <div>
                            <span className="block text-ink-500">{text('Cost', 'ক্রয়')}</span>
                            <span className="tabular-nums text-ink-600">{formatMoney(item.savedPurchasePrice)}</span>
                          </div>
                          <div className="text-right">
                            <span className="block text-ink-500">{text('Stock', 'স্টক')}</span>
                            <span className={'font-medium tabular-nums ' + (item.isLowStock ? 'text-amber-700 dark:text-amber-300' : 'text-ink')}>
                              {formatQty(item.stock)} {item.unit}
                            </span>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                </>
              )
            ) : !payload.lotsAvailable ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {text(
                  'FIFO stock lots endpoint is not enabled for this shop yet.',
                  'এই দোকানে FIFO স্টক লট সুবিধাটি এখনো চালু হয়নি।',
                )}
              </div>
            ) : filteredLots.length === 0 ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {text('No stock lots recorded yet.', 'এখনো কোনো স্টক লট রেকর্ড হয়নি।')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                      <th className="py-2.5 pr-3">{text('Lot / Purchase', 'লট / ক্রয়')}</th>
                      <th className="py-2.5 px-3">{text('Product', 'পণ্য')}</th>
                      <th className="py-2.5 px-3">{text('Date', 'তারিখ')}</th>
                      <th className="py-2.5 px-3 text-right">{text('Remaining', 'অবশিষ্ট')}</th>
                      <th className="py-2.5 pl-3 text-right">{text('Unit Cost', 'ক্রয়মূল্য')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredLots.map(lot => (
                      <tr key={lot.lotId} data-shererp-lot-row={lot.lotId} className="hover:bg-ink-50/50">
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-ink">{lot.lotId}</div>
                          {lot.purchaseId && <div className="text-[11px] text-ink-500">{lot.purchaseId}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-ink-600">
                          <div>{lot.productName || lot.productId}</div>
                          {lot.productName && <div className="text-[11px] text-ink-400">{lot.productId}</div>}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-ink-600">{lot.purchasedOn || '—'}</td>
                        <td className="py-2.5 px-3 text-right font-medium tabular-nums text-ink">
                          {formatQty(lot.remainingQty)}
                        </td>
                        <td className="py-2.5 pl-3 text-right tabular-nums text-ink-600">
                          {formatMoney(lot.unitCost)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load live products & inventory.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ পণ্য দেখতে পুনরায় সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline products snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো পণ্যের অফলাইন স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load products catalog right now.', 'পণ্য তালিকা লোড করা যায়নি।'))}
        </div>
      )}
    </section>
  );
}

function SummaryCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: JSX.Element;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-card">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink-500">
        <span className="truncate">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums text-ink">{value}</p>
      <p className="mt-1 truncate text-[11px] text-ink-500">{sub}</p>
    </div>
  );
}

function StatusBadge({ status, isLowStock }: { status: string; isLowStock: boolean }) {
  const { text } = useUiCopy();
  const isInactive = status.toLowerCase() === 'inactive';
  if (isInactive) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-medium text-ink-600">
        {text('Inactive', 'নিষ্ক্রিয়')}
      </span>
    );
  }
  if (isLowStock) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
        {text('Low Stock', 'কম স্টক')}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
      {text('Active', 'সক্রিয়')}
    </span>
  );
}
