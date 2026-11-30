import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Building2,
  Palette,
  Printer,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import { DesignGallery } from '../settings/magic/invoice/DesignGallery';
import { InvoiceDocument } from '../settings/magic/invoice/InvoiceDocument';
import {
  brandColors,
  contentToggles,
  invoiceDesigns,
  paperOptions,
  type InvoiceContentKey,
  type InvoiceDesignId,
  type PaperSize,
} from '../settings/magic/invoice/invoiceDesigns';
import { defaultInvoiceDesign, type InvoiceDesignSettings } from '../settings/magic/invoice/invoiceState';
import type { DocLanguage } from '../settings/magic/invoice/bangla';
import { useSession } from './SessionProvider.tsx';
import {
  fetchSherErpSettings,
  type SherErpInvoiceDesignProfile,
  type SherErpSettingsResult,
} from './shererp-settings-adapter.ts';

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

function toStudioSettings(profile: SherErpInvoiceDesignProfile): InvoiceDesignSettings {
  return {
    design: profile.design,
    paper: profile.paper,
    lang: profile.lang,
    accent: profile.accent,
    padOffset: profile.padOffset,
    footer: profile.footer,
    content: { ...profile.content },
  };
}

const DOC_LANG_OPTIONS: { id: DocLanguage; label: string; bn: string }[] = [
  { id: 'en', label: 'English', bn: 'ইংরেজি' },
  { id: 'mixed', label: 'English + Bangla', bn: 'ইংরেজি + বাংলা' },
  { id: 'bn', label: 'Full Bangla', bn: 'সম্পূর্ণ বাংলা' },
];

export function SherErpSettingsWorkspace() {
  const { snapshot, offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpSettingsResult | null>(null);
  const [draft, setDraft] = useState<InvoiceDesignSettings>(defaultInvoiceDesign);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    const next = await fetchSherErpSettings({
      isOnline: () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    });
    if (!mountedRef.current) return;
    setResult(next);
    if (next.data) {
      setDraft(toStudioSettings(next.data.invoiceDesign));
    }
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);
  const activeDesignMeta = invoiceDesigns.find(d => d.id === draft.design) ?? invoiceDesigns[0];

  const handlePickDesign = (id: InvoiceDesignId) => {
    const meta = invoiceDesigns.find(d => d.id === id);
    setDraft(prev => {
      const nextPaper = meta && !meta.papers.includes(prev.paper) ? meta.papers[0] : prev.paper;
      return { ...prev, design: id, paper: nextPaper };
    });
  };

  const handleToggleContent = (key: InvoiceContentKey) => {
    setDraft(prev => ({
      ...prev,
      content: { ...prev.content, [key]: !prev.content[key] },
    }));
  };

  const shopName =
    payload?.shop.shopName ||
    (snapshot.status === 'authenticated' ? snapshot.businessName : '');

  return (
    <section
      aria-label={text('Settings & Invoice Designs', 'সেটিংস ও ইনভয়েস ডিজাইন')}
      data-shererp-settings=""
      data-shererp-settings-source={source}
      data-shererp-invoice-design={draft.design}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Settings & Invoice Studio · Offline IndexedDB Snapshot', 'সেটিংস ও ইনভয়েস স্টুডিও · অফলাইন স্ন্যাপশট')
                : text('Settings & Invoice Studio · Live Cloudflare D1', 'সেটিংস ও ইনভয়েস স্টুডিও · লাইভ ক্লাউডফ্লেয়ার ডি১')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Settings & All 6 Invoice Designs', 'সেটিংস ও ৬টি ইনভয়েস ডিজাইন')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'All 6 HisabIQ_ui invoice templates (Standard, Classic, Compact, Modern, Elegant, Bold) across A4, 80mm, 58mm, and Business Pad.',
                'HisabIQ_ui-এর সব ৬টি ইনভয়েস ডিজাইন (সাধারণ, ক্লাসিক, কমপ্যাক্ট, আধুনিক, মার্জিত, বোল্ড) — A4, 80mm, 58mm ও বিজনেস প্যাড।',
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
                onClick={() => { void loadSettings(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => { window.print(); }}
            >
              <Printer className="size-3.5" aria-hidden="true" />
              {text('Print Preview', 'প্রিন্ট প্রিভিউ')}
            </Button>
            <a
              href="/app"
              className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
            >
              {text('Classic ERP (/app)', 'পুরোনো ইআরপি (/app)')}
            </a>
          </div>
        </div>
      </header>

      {loading && !payload ? (
        <div role="status" className="grid gap-4 lg:grid-cols-2">
          <div className="h-64 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          <div className="h-64 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
        </div>
      ) : payload ? (
        <>
          <div className="rounded-xl border border-border bg-card p-4 shadow-card">
            <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
              <Building2 className="size-4 text-teal-600" aria-hidden="true" />
              {text('Shop Profile (Synced from Cloudflare D1)', 'দোকানের তথ্য (ক্লাউডফ্লেয়ার ডি১)')}
            </div>
            <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-ink-500">{text('Business Name', 'দোকানের নাম')}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {shopName || '—'}
                  {payload.shop.shopNameBn ? ` (${payload.shop.shopNameBn})` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-ink-500">{text('Phone', 'ফোন')}</dt>
                <dd className="mt-0.5 tabular-nums text-ink">{payload.shop.phone || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-500">{text('Address', 'ঠিকানা')}</dt>
                <dd className="mt-0.5 text-ink">{payload.shop.address || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-500">{text('Currency / Prefix', 'মুদ্রা / প্রিফিক্স')}</dt>
                <dd className="mt-0.5 font-medium text-ink">
                  {payload.shop.currencySymbol} · {payload.shop.invoicePrefix} · {payload.shop.timezone}
                </dd>
              </div>
            </dl>
          </div>

          <div className="grid gap-5 lg:grid-cols-12">
            {/* Controls column */}
            <div className="min-w-0 space-y-4 lg:col-span-6">
              <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">
                      {text('Choose Invoice Design (All 6 Unlocked)', 'ইনভয়েস ডিজাইন বাছাই (সব ৬টি চালু)')}
                    </h2>
                    <p className="text-xs text-ink-500">
                      {activeDesignMeta.name} ({activeDesignMeta.bn}) — {activeDesignMeta.description}
                    </p>
                  </div>
                </div>
                <DesignGallery
                  value={draft}
                  premium={true}
                  onPick={handlePickDesign}
                />
              </div>

              <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
                <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
                  <Palette className="size-4 text-teal-600" aria-hidden="true" />
                  {text('Paper, Language & Accent', 'কাগজ, ভাষা ও রঙ')}
                </div>

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-ink-600">
                    {text('Paper Format', 'কাগজের সাইজ')}
                  </span>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {paperOptions.map(opt => {
                      const supported = activeDesignMeta.papers.includes(opt.id);
                      const active = draft.paper === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={!supported}
                          data-shererp-paper={opt.id}
                          onClick={() => setDraft(prev => ({ ...prev, paper: opt.id as PaperSize }))}
                          className={
                            'rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ' +
                            (active
                              ? 'border-teal-600 bg-teal-600 text-white'
                              : supported
                                ? 'border-border bg-background text-ink hover:bg-ink-50'
                                : 'cursor-not-allowed border-border bg-ink-50/40 text-ink-400 opacity-60')
                          }
                        >
                          <div className="font-medium">{opt.label}</div>
                          <div className={'text-[10px] ' + (active ? 'text-white/85' : 'text-ink-500')}>
                            {opt.helper}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {draft.paper === 'pad' && (
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-ink-600">
                      {text(`Business Pad Top Space: ${draft.padOffset} mm`, `বিজনেস প্যাডের উপরের ফাঁকা: ${draft.padOffset} মিমি`)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={draft.padOffset}
                      onChange={e => setDraft(prev => ({ ...prev, padOffset: Number(e.target.value) }))}
                      className="w-full accent-teal-600"
                    />
                  </label>
                )}

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-ink-600">
                    {text('Invoice Language', 'ইনভয়েসের ভাষা')}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {DOC_LANG_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        data-shererp-doc-lang={opt.id}
                        onClick={() => setDraft(prev => ({ ...prev, lang: opt.id }))}
                        className={
                          'rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ' +
                          (draft.lang === opt.id
                            ? 'border-teal-600 bg-teal-600 text-white'
                            : 'border-border bg-background text-ink-600 hover:text-ink')
                        }
                      >
                        {text(opt.label, opt.bn)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-ink-600">
                    {text('Brand Accent Color', 'ব্র্যান্ড রঙ')}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {brandColors.map(color => (
                      <button
                        key={color.id}
                        type="button"
                        aria-label={color.label}
                        title={color.label}
                        onClick={() => setDraft(prev => ({ ...prev, accent: color.hex }))}
                        style={{ backgroundColor: color.hex }}
                        className={
                          'size-7 rounded-full border-2 transition-transform ' +
                          (draft.accent.toLowerCase() === color.hex.toLowerCase()
                            ? 'scale-110 border-ink ring-2 ring-teal-500/40'
                            : 'border-white shadow-sm')
                        }
                      />
                    ))}
                  </div>
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-ink-600">
                    {text('Invoice Footer / Thank-You Line', 'ইনভয়েস ফুটার বার্তা')}
                  </span>
                  <input
                    type="text"
                    value={draft.footer}
                    maxLength={240}
                    onChange={e => setDraft(prev => ({ ...prev, footer: e.target.value }))}
                    placeholder={text('Thank you for your business!', 'আমাদের সাথে কেনাকাটার জন্য ধন্যবাদ!')}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
                <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
                  <SlidersHorizontal className="size-4 text-teal-600" aria-hidden="true" />
                  {text('What to Show on Invoice', 'ইনভয়েসে যা দেখানো হবে')}
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {contentToggles.map(toggle => (
                    <label
                      key={toggle.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(draft.content[toggle.key])}
                        onChange={() => handleToggleContent(toggle.key)}
                        className="size-3.5 rounded border-border accent-teal-600"
                      />
                      <span className="truncate">{text(toggle.label, toggle.bn)}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {/* Live Preview column (scrollable container prevents 390px page overflow) */}
            <div className="min-w-0 lg:col-span-6">
              <div className="sticky top-4 rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-ink">
                    {text('Live Invoice Preview', 'লাইভ ইনভয়েস প্রিভিউ')}
                  </h2>
                  <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-medium text-teal-800 dark:bg-teal-950/60 dark:text-teal-200">
                    {activeDesignMeta.name} · {draft.paper.toUpperCase()}
                  </span>
                </div>
                <div
                  data-shererp-invoice-preview=""
                  className="max-w-full overflow-x-auto rounded-lg border border-border bg-ink-100/60 p-3"
                >
                  <div className="mx-auto w-fit shadow-md">
                    <InvoiceDocument
                      design={draft.design}
                      paper={draft.paper}
                      lang={draft.lang}
                      accent={draft.accent}
                      content={draft.content}
                      padOffset={draft.padOffset}
                      footer={draft.footer}
                      offline={offlineMode}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load live shop settings & invoice designs.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ সেটিংস দেখতে পুনরায় সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline settings snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো সেটিংস স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load settings & invoice designs right now.', 'সেটিংস ও ইনভয়েস ডিজাইন লোড করা যায়নি।'))}
        </div>
      )}
    </section>
  );
}
