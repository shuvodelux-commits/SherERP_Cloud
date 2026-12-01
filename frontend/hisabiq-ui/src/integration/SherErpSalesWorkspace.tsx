import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CloudOff,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingCart,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import { InvoiceDocument } from '../settings/magic/invoice/InvoiceDocument';
import {
  invoiceDesigns,
  paperOptions,
  type InvoiceDesignId,
  type PaperSize,
} from '../settings/magic/invoice/invoiceDesigns';
import type { InvoiceDesignSettings } from '../settings/magic/invoice/invoiceState';
import { useSession } from './SessionProvider.tsx';
import {
  buildInvoiceDataFromSale,
  fetchSherErpSales,
  type SherErpSaleRecord,
  type SherErpSalesResult,
} from './shererp-sales-purchases-adapter.ts';
import {
  createDefaultInvoiceDesign,
  fetchSherErpSettings,
  type SherErpShopProfile,
} from './shererp-settings-adapter.ts';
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

export function SherErpSalesWorkspace({ initialTab = 'history' }: { initialTab?: 'history' | 'pos' }) {
  const { offlineMode, syncEngine } = useSession();
  const { text } = useUiCopy();
  const [activeTab, setActiveTab] = useState<'history' | 'pos'>(initialTab);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpSalesResult | null>(null);
  const [query, setQuery] = useState('');
  const [selectedSale, setSelectedSale] = useState<SherErpSaleRecord | null>(null);
  const [invoiceDesign, setInvoiceDesign] = useState<InvoiceDesignSettings>(() => createDefaultInvoiceDesign());
  const [shopProfile, setShopProfile] = useState<SherErpShopProfile | null>(null);

  // Phase 8: Offline-safe Quick POS Draft / Sale composer state
  const [customerName, setCustomerName] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [itemRate, setItemRate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [queueNotice, setQueueNotice] = useState<string>('');
  const mountedRef = useRef(true);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSalesAndDesign = useCallback(async () => {
    setLoading(true);
    const isOnline = () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
    const [salesRes, settingsRes] = await Promise.all([
      fetchSherErpSales({ isOnline }),
      fetchSherErpSettings({ isOnline }),
    ]);
    if (!mountedRef.current) return;
    setResult(salesRes);
    if (settingsRes.data) {
      setInvoiceDesign(settingsRes.data.invoiceDesign);
      setShopProfile(settingsRes.data.profile);
    }
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadSalesAndDesign();
  }, [loadSalesAndDesign]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const filteredSales = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    if (!q) return payload.sales;
    return payload.sales.filter(
      s =>
        s.invoiceId.toLowerCase().includes(q) ||
        s.customerName.toLowerCase().includes(q) ||
        s.customerPhone.toLowerCase().includes(q) ||
        s.paymentMethod.toLowerCase().includes(q),
    );
  }, [payload, query]);

  const handleQueueSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!syncEngine) return;
    const qty = Number(itemQty);
    const rate = Number(itemRate);
    if (!itemName.trim() || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(rate) || rate < 0) {
      setQueueNotice(text('Enter item name, positive quantity, and valid rate.', 'পণ্যের নাম, পরিমাণ ও দর লিখুন।'));
      return;
    }
    setSubmitting(true);
    setQueueNotice('');
    try {
      const outcome = await submitOfflineSafeWrite(syncEngine, {
        endpoint: '/api/owner/pos/drafts',
        payload: {
          customerName: customerName.trim() || 'Walk-in Customer',
          items: [{ name: itemName.trim(), qty, rate, lineTotal: Math.round(qty * rate * 100) / 100 }],
          total: Math.round(qty * rate * 100) / 100,
        },
      });
      if (!mountedRef.current) return;
      setQueueNotice(outcome.message);
      if (outcome.status === 'synced' || outcome.status === 'queued-offline') {
        setCustomerName('');
        setItemName('');
        setItemQty('1');
        setItemRate('');
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  return (
    <section
      aria-label={text('Sales & POS', 'বিক্রি ও পিওএস')}
      data-shererp-sales=""
      data-shererp-sales-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Sales & POS · Offline IndexedDB + FIFO Queue Active', 'বিক্রি ও পিওএস · অফলাইন ক্যাশ ও কিউ চালু')
                : text('Sales & POS · Live Cloudflare D1 + 6 Invoice Designs', 'বিক্রি ও পিওএস · লাইভ ডি১ + ৬টি ইনভয়েস ডিজাইন')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {activeTab === 'pos'
                ? text('POS / Quick Sale (Offline-Safe Queue)', 'পিওএস / নতুন বিক্রি (অফলাইন-সেফ)')
                : text('Sales Invoices & 6-Design Print', 'বিক্রি তালিকা ও ৬-ডিজাইন প্রিন্ট')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Browse live or cached sales invoices, print with any of the 6 HisabIQ designs, or queue new POS drafts offline.',
                'লাইভ বা অফলাইন ক্যাশড বিক্রি দেখুন, ৬টি ডিজাইনে প্রিন্ট করুন অথবা অফলাইনে নতুন পিওএস ড্রাফট সেভ করুন।',
              )}
              {savedStamp ? ` · ${text('Updated', 'আপডেট')}: ${savedStamp}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-background p-1">
              <button
                type="button"
                data-shererp-sales-tab="history"
                onClick={() => setActiveTab('history')}
                className={
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ' +
                  (activeTab === 'history' ? 'bg-teal-600 text-white' : 'text-ink-600 hover:text-ink')
                }
              >
                <ReceiptText className="size-3.5" aria-hidden="true" />
                {text('Invoices', 'বিলসমূহ')}
              </button>
              <button
                type="button"
                data-shererp-sales-tab="pos"
                onClick={() => setActiveTab('pos')}
                className={
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors ' +
                  (activeTab === 'pos' ? 'bg-teal-600 text-white' : 'text-ink-600 hover:text-ink')
                }
              >
                <ShoppingCart className="size-3.5" aria-hidden="true" />
                {text('Quick POS', 'দ্রুত পিওএস')}
              </button>
            </div>
            {!offlineMode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                className="gap-1.5"
                onClick={() => { void loadSalesAndDesign(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
          </div>
        </div>
      </header>

      {activeTab === 'pos' ? (
        <div className="rounded-xl border border-border bg-card p-5 shadow-card space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-ink">
                {text('Quick POS Draft (Offline-First FIFO Outbox)', 'দ্রুত পিওএস ড্রাফট (অফলাইন সিঙ্ক কিউ)')}
              </h2>
              <p className="text-xs text-ink-500">
                {text(
                  'Submits to /api/owner/pos/drafts immediately when online, or queues in IndexedDB when offline and replays automatically on reconnect.',
                  'অনলাইনে সরাসরি সেভ হয়, আর অফলাইনে IndexedDB-তে জমা হয়ে ইন্টারনেট এলে স্বয়ংক্রিয়ভাবে সিঙ্ক হয়।',
                )}
              </p>
            </div>
            {offlineMode && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-900">
                <CloudOff className="size-3" aria-hidden="true" />
                {text('Offline Queue Mode', 'অফলাইন কিউ মোড')}
              </span>
            )}
          </div>

          <form onSubmit={handleQueueSale} data-shererp-pos-form="" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">{text('Customer Name', 'ক্রেতার নাম')}</span>
              <input
                type="text"
                value={customerName}
                onChange={e => setCustomerName(e.target.value)}
                placeholder={text('Walk-in Customer', 'সাধারণ ক্রেতা')}
                data-shererp-pos-customer=""
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">{text('Product / Item', 'পণ্যের নাম')}</span>
              <input
                type="text"
                required
                value={itemName}
                onChange={e => setItemName(e.target.value)}
                placeholder={text('e.g. BSRM MS Rod 12mm', 'যেমন: বিএসআরএম রড ১২ মিমি')}
                data-shererp-pos-item=""
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">{text('Quantity', 'পরিমাণ')}</span>
              <input
                type="number"
                min="0.001"
                step="any"
                required
                value={itemQty}
                onChange={e => setItemQty(e.target.value)}
                data-shererp-pos-qty=""
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs tabular-nums text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="font-medium text-ink">{text('Unit Rate (৳)', 'দর (৳)')}</span>
              <input
                type="number"
                min="0"
                step="any"
                required
                value={itemRate}
                onChange={e => setItemRate(e.target.value)}
                placeholder="0.00"
                data-shererp-pos-rate=""
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs tabular-nums text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-3 pt-1">
              <p className="text-xs text-ink-500">
                {text('Line Total', 'মোট')}:{' '}
                <strong className="tabular-nums text-ink">
                  {formatMoney((Number(itemQty) || 0) * (Number(itemRate) || 0))}
                </strong>
              </p>
              <Button
                type="submit"
                size="sm"
                disabled={submitting}
                data-shererp-pos-submit=""
                className="gap-1.5"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                {offlineMode
                  ? text('Save Offline to Sync Queue', 'অফলাইন কিউতে সেভ করুন')
                  : text('Submit POS Draft', 'পিওএস ড্রাফট সেভ করুন')}
              </Button>
            </div>
          </form>

          {queueNotice && (
            <p
              role="status"
              data-shererp-pos-notice=""
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-50 px-3 py-2 text-xs font-medium text-teal-900 dark:bg-teal-950/50 dark:text-teal-100"
            >
              <Check className="size-3.5" aria-hidden="true" />
              {queueNotice}
            </p>
          )}
        </div>
      ) : loading && !payload ? (
        <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map(idx => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          ))}
        </div>
      ) : payload ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-shererp-sales-summary="">
            <SummaryCard
              icon={<ReceiptText className="size-4 text-teal-600" aria-hidden="true" />}
              label={text('Invoices', 'মোট বিল')}
              value={String(payload.summary.totalInvoices)}
              sub={text('Loaded in view', 'তালিকায় রয়েছে')}
            />
            <SummaryCard
              icon={<TrendingUp className="size-4 text-emerald-600" aria-hidden="true" />}
              label={text('Total Sales', 'মোট বিক্রি')}
              value={formatMoney(payload.summary.totalSales)}
              sub={text('Net invoice value', 'নিট বিলের পরিমাণ')}
            />
            <SummaryCard
              icon={<Wallet className="size-4 text-sky-600" aria-hidden="true" />}
              label={text('Collected', 'আদায়')}
              value={formatMoney(payload.summary.totalPaid)}
              sub={text('Cash, Bank & MFS', 'নগদ, ব্যাংক ও এমএফএস')}
            />
            <SummaryCard
              icon={<ShoppingCart className="size-4 text-amber-600" aria-hidden="true" />}
              label={text('Due Balance', 'বাকি')}
              value={formatMoney(payload.summary.totalDue)}
              sub={text('Unpaid invoice balance', 'অপরিশোধিত বাকি')}
            />
          </div>

          <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-ink">
                {text(`Sales History (${filteredSales.length})`, `বিক্রির তালিকা (${filteredSales.length})`)}
              </h2>
              <label className="relative flex-1 min-w-[180px] max-w-xs">
                <span className="sr-only">{text('Search invoices', 'বিল খুঁজুন')}</span>
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={text('Search invoice ID, customer…', 'বিল নম্বর, ক্রেতা খুঁজুন…')}
                  className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                />
              </label>
            </div>

            {filteredSales.length === 0 ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {text('No sales invoices found.', 'কোনো বিক্রির বিল পাওয়া যায়নি।')}
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                        <th className="py-2.5 pr-3">{text('Invoice / Date', 'বিল / তারিখ')}</th>
                        <th className="py-2.5 px-3">{text('Customer', 'ক্রেতা')}</th>
                        <th className="py-2.5 px-3 text-right">{text('Total', 'মোট')}</th>
                        <th className="py-2.5 px-3 text-right">{text('Paid', 'জমা')}</th>
                        <th className="py-2.5 px-3 text-right">{text('Due', 'বাকি')}</th>
                        <th className="py-2.5 pl-3 text-right">{text('Print', 'প্রিন্ট')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredSales.map(sale => (
                        <tr key={sale.invoiceId} data-shererp-sale-row={sale.invoiceId} className="hover:bg-ink-50/50">
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-ink">{sale.invoiceId}</div>
                            <div className="text-[11px] tabular-nums text-ink-500">{sale.date || '—'}</div>
                          </td>
                          <td className="py-2.5 px-3 text-ink-700">
                            <div>{sale.customerName}</div>
                            {sale.customerPhone && <div className="text-[11px] tabular-nums text-ink-400">{sale.customerPhone}</div>}
                          </td>
                          <td className="py-2.5 px-3 text-right font-medium tabular-nums text-ink">{formatMoney(sale.total)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-emerald-700 dark:text-emerald-300">{formatMoney(sale.paid)}</td>
                          <td className="py-2.5 px-3 text-right tabular-nums text-amber-700 dark:text-amber-300">{formatMoney(sale.due)}</td>
                          <td className="py-2.5 pl-3 text-right">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-shererp-print-sale={sale.invoiceId}
                              className="h-7 gap-1 px-2 text-xs"
                              onClick={() => setSelectedSale(sale)}
                            >
                              <Printer className="size-3" aria-hidden="true" />
                              {text('6-Design Print', 'প্রিন্ট')}
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="space-y-2.5 md:hidden">
                  {filteredSales.map(sale => (
                    <article
                      key={sale.invoiceId}
                      data-shererp-sale-card={sale.invoiceId}
                      className="rounded-lg border border-border bg-background p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-medium text-ink">{sale.invoiceId}</h3>
                          <p className="truncate text-[11px] text-ink-500">{sale.customerName}</p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 gap-1 px-2 text-xs"
                          onClick={() => setSelectedSale(sale)}
                        >
                          <Printer className="size-3" aria-hidden="true" />
                          {text('Print', 'প্রিন্ট')}
                        </Button>
                      </div>
                      <div className="grid grid-cols-3 gap-2 border-t border-border pt-2 text-[11px] tabular-nums">
                        <div>
                          <span className="block text-ink-500">{text('Total', 'মোট')}</span>
                          <span className="font-medium text-ink">{formatMoney(sale.total)}</span>
                        </div>
                        <div>
                          <span className="block text-ink-500">{text('Paid', 'জমা')}</span>
                          <span className="text-emerald-700 dark:text-emerald-300">{formatMoney(sale.paid)}</span>
                        </div>
                        <div className="text-right">
                          <span className="block text-ink-500">{text('Due', 'বাকি')}</span>
                          <span className="text-amber-700 dark:text-amber-300">{formatMoney(sale.due)}</span>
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
            ? text('Your Owner session expired. Sign in again to load sales.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে।')
            : source === 'empty-offline'
              ? text('No offline sales snapshot cached yet. Connect once to sync.', 'এখনো অফলাইন বিক্রির স্ন্যাপশট সেভ হয়নি।')
              : (result?.error || text('Could not load sales right now.', 'বিক্রির তালিকা লোড করা যায়নি।'))}
        </div>
      )}

      {/* Live 6-Design Invoice Print Preview Panel */}
      {selectedSale && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={text('Invoice Print Preview', 'ইনভয়েস প্রিন্ট প্রিভিউ')}
          data-shererp-sale-invoice-modal=""
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6"
        >
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-ink">
                  {selectedSale.invoiceId} · {selectedSale.customerName}
                </h2>
                <p className="text-[11px] text-ink-500">
                  {text('Switch between all 6 HisabIQ designs & 4 paper formats before printing.', 'প্রিন্ট করার আগে যেকোনো ডিজাইন ও কাগজের মাপ বেছে নিন।')}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" className="gap-1" onClick={() => { if (typeof window !== 'undefined') window.print(); }}>
                  <Printer className="size-3.5" aria-hidden="true" />
                  {text('Print', 'প্রিন্ট')}
                </Button>
                <button
                  type="button"
                  aria-label={text('Close preview', 'বন্ধ করুন')}
                  data-shererp-close-invoice-modal=""
                  onClick={() => setSelectedSale(null)}
                  className="rounded-lg border border-border p-1.5 text-ink-600 hover:bg-ink-50"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2">
              {invoiceDesigns.map(d => (
                <button
                  key={d.id}
                  type="button"
                  data-shererp-modal-design={d.id}
                  onClick={() =>
                    setInvoiceDesign(prev => ({
                      ...prev,
                      design: d.id as InvoiceDesignId,
                      paper: d.papers.includes(prev.paper) ? prev.paper : (d.papers[0] ?? 'a4'),
                    }))
                  }
                  className={
                    'rounded-md border px-2 py-1 text-[11px] font-medium ' +
                    (invoiceDesign.design === d.id
                      ? 'border-teal-600 bg-teal-600 text-white'
                      : 'border-border bg-card text-ink-600')
                  }
                >
                  {d.name}
                </button>
              ))}
              <select
                aria-label={text('Paper size', 'কাগজের মাপ')}
                value={invoiceDesign.paper}
                onChange={e => setInvoiceDesign(prev => ({ ...prev, paper: e.target.value as PaperSize }))}
                className="ml-auto h-7 rounded-md border border-border bg-card px-2 text-[11px] text-ink"
              >
                {paperOptions.map(p => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>

            <div className="flex-1 overflow-auto bg-ink-50/70 p-4 dark:bg-slate-900/50">
              <div className="mx-auto w-fit shadow-sm">
                <InvoiceDocument
                  design={invoiceDesign.design}
                  paper={invoiceDesign.paper}
                  lang={invoiceDesign.lang}
                  accent={invoiceDesign.accent}
                  content={invoiceDesign.content}
                  padOffset={invoiceDesign.padOffset}
                  footer={invoiceDesign.footer}
                  offline={offlineMode}
                  invoice={buildInvoiceDataFromSale(selectedSale, shopProfile)}
                />
              </div>
            </div>
          </div>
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
