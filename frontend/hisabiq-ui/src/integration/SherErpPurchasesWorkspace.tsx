import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Package,
  Plus,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import { useSession } from './SessionProvider.tsx';
import {
  fetchSherErpPurchases,
  type SherErpPurchasesResult,
} from './shererp-sales-purchases-adapter.ts';
import { submitOfflineSafeWrite } from './shererp-write-queue.ts';

function formatMoney(amount: number, symbol = '৳'): string {
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `${symbol}${formatted}`;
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

export function SherErpPurchasesWorkspace() {
  const { offlineMode, syncEngine } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpPurchasesResult | null>(null);
  const [query, setQuery] = useState('');
  const [showQuickForm, setShowQuickForm] = useState(false);
  const [supplierName, setSupplierName] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadPurchases = useCallback(async () => {
    setLoading(true);
    const next = await fetchSherErpPurchases({
      isOnline: () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    });
    if (!mountedRef.current) return;
    setResult(next);
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadPurchases();
  }, [loadPurchases]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const filtered = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    if (!q) return payload.purchases;
    return payload.purchases.filter(
      p =>
        p.purchaseId.toLowerCase().includes(q) ||
        p.supplierName.toLowerCase().includes(q) ||
        p.paymentMethod.toLowerCase().includes(q),
    );
  }, [payload, query]);

  const handleQueuePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!syncEngine) return;
    const total = Number(billAmount);
    if (!supplierName.trim() || !Number.isFinite(total) || total <= 0) {
      setNotice(text('Enter supplier name and positive amount.', 'সরবরাহকারীর নাম ও সঠিক পরিমাণ লিখুন।'));
      return;
    }
    setSubmitting(true);
    setNotice('');
    try {
      const outcome = await submitOfflineSafeWrite(syncEngine, {
        endpoint: '/api/owner/purchases',
        payload: {
          supplierName: supplierName.trim(),
          total: Math.round(total * 100) / 100,
        },
      });
      if (!mountedRef.current) return;
      setNotice(outcome.message);
      if (outcome.status === 'synced' || outcome.status === 'queued-offline') {
        setSupplierName('');
        setBillAmount('');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <section
      aria-label={text('Purchases & Supplier Bills', 'ক্রয় ও সরবরাহকারী বিল')}
      data-shererp-purchases=""
      data-shererp-purchases-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Purchases · Offline IndexedDB Snapshot', 'ক্রয় · অফলাইন স্ন্যাপশট')
                : text('Purchases · Live Cloudflare D1', 'ক্রয় · লাইভ ক্লাউডফ্লেয়ার ডি১')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Purchases & Supplier Bills', 'ক্রয় ও সরবরাহকারী বিল')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Supplier purchase bills cached for offline review, with offline-safe FIFO outbox queueing.',
                'সরবরাহকারীর ক্রয় বিল অফলাইনে দেখার জন্য সংরক্ষিত এবং অফলাইন কিউ সমর্থিত।',
              )}
              {savedStamp ? ` · ${text('Updated', 'আপডেট')}: ${savedStamp}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="gap-1.5"
              onClick={() => setShowQuickForm(v => !v)}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              {text('Quick Purchase', 'নতুন ক্রয়')}
            </Button>
            {!offlineMode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                className="gap-1.5"
                onClick={() => { void loadPurchases(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
          </div>
        </div>
      </header>

      {showQuickForm && (
        <form onSubmit={handleQueuePurchase} className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">{text('Supplier Name', 'সরবরাহকারীর নাম')}</span>
              <input
                type="text"
                required
                value={supplierName}
                onChange={e => setSupplierName(e.target.value)}
                placeholder={text('e.g. Rahim Traders', 'যেমন: রহিম ট্রেডার্স')}
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">{text('Total Bill Amount (৳)', 'মোট বিলের পরিমাণ (৳)')}</span>
              <input
                type="number"
                min="0.01"
                step="any"
                required
                value={billAmount}
                onChange={e => setBillAmount(e.target.value)}
                placeholder="0.00"
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs tabular-nums text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <div className="flex items-end">
              <Button type="submit" size="sm" disabled={submitting} className="h-9 w-full">
                {offlineMode ? text('Queue Purchase Offline', 'অফলাইনে জমা দিন') : text('Submit Purchase', 'ক্রয় জমা দিন')}
              </Button>
            </div>
          </div>
          {notice && (
            <p role="status" className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-800 dark:text-teal-200">
              <Check className="size-3.5" aria-hidden="true" />
              {notice}
            </p>
          )}
        </form>
      )}

      {loading && !payload ? (
        <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          ))}
        </div>
      ) : payload ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-shererp-purchases-summary="">
            <SummaryCard
              icon={<ReceiptText className="size-4 text-teal-600" aria-hidden="true" />}
              label={text('Purchase Bills', 'মোট ক্রয় বিল')}
              value={String(payload.summary.totalBills)}
              sub={text('Loaded in view', 'তালিকায় রয়েছে')}
            />
            <SummaryCard
              icon={<Package className="size-4 text-sky-600" aria-hidden="true" />}
              label={text('Total Purchased', 'মোট ক্রয়')}
              value={formatMoney(payload.summary.totalAmount)}
              sub={text('Supplier bill value', 'সরবরাহকারী বিল')}
            />
            <SummaryCard
              icon={<Wallet className="size-4 text-emerald-600" aria-hidden="true" />}
              label={text('Paid to Suppliers', 'পরিশোধিত')}
              value={formatMoney(payload.summary.totalPaid)}
              sub={text('Cash & bank payments', 'নগদ ও ব্যাংক পরিশোধ')}
            />
            <SummaryCard
              icon={<Wallet className="size-4 text-rose-600" aria-hidden="true" />}
              label={text('Supplier Payable', 'বাকি পাওনা')}
              value={formatMoney(payload.summary.totalDue)}
              sub={text('Remaining payable', 'অবশিষ্ট পাওনা')}
            />
          </div>

          <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-ink">
                {text(`Purchase Bills (${filtered.length})`, `ক্রয় বিলসমূহ (${filtered.length})`)}
              </h2>
              <label className="relative flex-1 min-w-[180px] max-w-xs">
                <span className="sr-only">{text('Search purchases', 'ক্রয় খুঁজুন')}</span>
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={text('Search bill ID, supplier…', 'বিল নম্বর, সরবরাহকারী খুঁজুন…')}
                  className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                />
              </label>
            </div>

            {filtered.length === 0 ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {text('No purchase bills found.', 'কোনো ক্রয় বিল পাওয়া যায়নি।')}
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                        <th className="py-2.5 pr-3">{text('Bill / Date', 'বিল / তারিখ')}</th>
                        <th className="py-2.5 px-3">{text('Supplier', 'সরবরাহকারী')}</th>
                        <th className="py-2.5 px-3">{text('Method', 'মাধ্যম')}</th>
                        <th className="py-2.5 px-3 text-right">{text('Total', 'মোট')}</th>
                        <th className="py-2.5 px-3 text-right">{text('Paid', 'পরিশোধ')}</th>
                        <th className="py-2.5 pl-3 text-right">{text('Due', 'বাকি')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filtered.map(bill => (
                        <tr key={bill.purchaseId} data-shererp-purchase-row={bill.purchaseId} className="hover:bg-ink-50/50">
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-ink">{bill.purchaseId}</div>
                            <div className="text-[11px] tabular-nums text-ink-500">{bill.date || '—'}</div>
                          </td>
                          <td className="py-2.5 px-3 text-ink-700">
                            <div>{bill.supplierName}</div>
                            {bill.supplierId && <div className="text-[11px] text-ink-400">{bill.supplierId}</div>}
                          </td>
                          <td className="py-2.5 px-3 text-ink-600">{bill.paymentMethod}</td>
                          <td className="py-2.5 px-3 text-right font-medium tabular-nums text-ink">{formatMoney(bill.total)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-700 dark:text-emerald-300">{formatMoney(bill.paid)}</td>
                          <td className="py-2.5 pl-3 text-right tabular-nums text-rose-700 dark:text-rose-300">{formatMoney(bill.due)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-2.5 md:hidden">
                  {filtered.map(bill => (
                    <article
                      key={bill.purchaseId}
                      data-shererp-purchase-card={bill.purchaseId}
                      className="rounded-lg border border-border bg-background p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-medium text-ink">{bill.purchaseId}</h3>
                          <p className="truncate text-[11px] text-ink-500">{bill.supplierName}</p>
                        </div>
                        <span className="text-[11px] tabular-nums text-ink-500">{bill.date || '—'}</span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 border-t border-border pt-2 text-[11px] tabular-nums">
                        <div>
                          <span className="block text-ink-500">{text('Total', 'মোট')}</span>
                          <span className="font-medium text-ink">{formatMoney(bill.total)}</span>
                        </div>
                        <div>
                          <span className="block text-ink-500">{text('Paid', 'পরিশোধ')}</span>
                          <span className="text-emerald-700 dark:text-emerald-300">{formatMoney(bill.paid)}</span>
                        </div>
                        <div className="text-right">
                          <span className="block text-ink-500">{text('Due', 'বাকি')}</span>
                          <span className="text-rose-700 dark:text-rose-300">{formatMoney(bill.due)}</span>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load purchases.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে।')
            : source === 'empty-offline'
              ? text('No offline purchases snapshot cached yet. Connect once to sync.', 'এখনো অফলাইন ক্রয় স্ন্যাপশট সেভ হয়নি।')
              : (result?.error || text('Could not load purchases right now.', 'ক্রয়ের তালিকা লোড করা যায়নি।'))}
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
