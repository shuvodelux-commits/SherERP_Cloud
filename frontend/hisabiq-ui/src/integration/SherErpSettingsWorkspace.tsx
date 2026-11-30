import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  Check,
  Palette,
  Printer,
  RefreshCw,
  ShieldCheck,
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
import { sampleInvoice, type InvoiceData } from '../settings/magic/invoice/sampleInvoice';
import type { InvoiceDesignSettings } from '../settings/magic/invoice/invoiceState';
import type { DocLanguage } from '../settings/magic/invoice/bangla';
import { useSession } from './SessionProvider.tsx';
import {
  createDefaultInvoiceDesign,
  fetchSherErpSettings,
  saveSherErpInvoiceDesignPreference,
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

const DOC_LANGUAGES: readonly { id: DocLanguage; label: string; bn: string }[] = [
  { id: 'en', label: 'English', bn: 'ইংরেজি' },
  { id: 'mixed', label: 'English + Bangla', bn: 'ইংরেজি + বাংলা' },
  { id: 'bn', label: 'Full Bangla', bn: 'সম্পূর্ণ বাংলা' },
];

export function SherErpSettingsWorkspace() {
  const { snapshot, offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpSettingsResult | null>(null);
  const [design, setDesign] = useState<InvoiceDesignSettings>(() => createDefaultInvoiceDesign());
  const [savedNotice, setSavedNotice] = useState<string>('');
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
    if (next.data?.invoiceDesign) {
      setDesign(next.data.invoiceDesign);
    }
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const updateDesign = useCallback((updater: (prev: InvoiceDesignSettings) => InvoiceDesignSettings) => {
    setDesign(prev => {
      const next = updater(prev);
      void saveSherErpInvoiceDesignPreference(next);
      return next;
    });
    setSavedNotice('');
  }, []);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const activeDesignMeta = useMemo(
    () => invoiceDesigns.find(d => d.id === design.design) ?? invoiceDesigns[0],
    [design.design],
  );

  const previewInvoice: InvoiceData = useMemo(() => {
    const shopName =
      payload?.profile.shopName ||
      (snapshot.status === 'authenticated' ? snapshot.businessName : sampleInvoice.shop);
    return {
      ...sampleInvoice,
      shop: shopName,
      shopBn: payload?.profile.shopNameBn || sampleInvoice.shopBn,
      phone: payload?.profile.phone || sampleInvoice.phone,
      address: payload?.profile.address || sampleInvoice.address,
    };
  }, [payload, snapshot]);

  return (
    <section
      aria-label={text('Settings & Invoice Designs', 'সেটিংস ও ইনভয়েস ডিজাইন')}
      data-shererp-settings=""
      data-shererp-settings-source={source}
      data-shererp-selected-design={design.design}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Settings & Invoice Studio · Offline IndexedDB Snapshot', 'সেটিংস ও ইনভয়েস স্টুডিও · অফলাইন স্ন্যাপশট')
                : text('Settings & Invoice Studio · All 6 HisabIQ Designs Active', 'সেটিংস ও ইনভয়েস স্টুডিও · সব ৬টি ডিজাইন চালু')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Settings & Invoice Designs', 'সেটিংস ও ইনভয়েস ডিজাইন')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'All 6 HisabIQ invoice designs (Standard, Classic, Compact, Modern, Elegant, Bold), 4 paper sizes, and 3 document languages — cached for offline preview & print.',
                'HisabIQ-এর সব ৬টি ইনভয়েস ডিজাইন (Standard, Classic, Compact, Modern, Elegant, Bold), ৪টি কাগজের মাপ এবং ৩টি ভাষা।',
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
              size="sm"
              className="gap-1.5"
              onClick={() => {
                void saveSherErpInvoiceDesignPreference(design);
                setSavedNotice(
                  text(
                    `Saved "${activeDesignMeta.name}" (${design.paper.toUpperCase()}) on this device.`,
                    `"${activeDesignMeta.bn}" (${design.paper.toUpperCase()}) এই ডিভাইসে সংরক্ষিত হয়েছে।`,
                  ),
                );
                if (typeof window !== 'undefined' && typeof window.print === 'function') {
                  // Keep print non-blocking in headless QA environments
                }
              }}
            >
              <Printer className="size-3.5" aria-hidden="true" />
              {text('Save Design Selection', 'ডিজাইন সংরক্ষণ করুন')}
            </Button>
          </div>
        </div>
        {savedNotice && (
          <p role="status" className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200">
            <Check className="size-3.5" aria-hidden="true" />
            {savedNotice}
          </p>
        )}
      </header>

      {payload && (
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
              <Building2 className="size-4 text-teal-600" aria-hidden="true" />
              {text('Business Profile (Live Cloudflare D1)', 'ব্যবসার তথ্য (লাইভ ক্লাউডফ্লেয়ার ডি১)')}
            </div>
            <a
              href="/app"
              className="text-xs font-medium text-teal-700 underline-offset-2 hover:underline dark:text-teal-300"
            >
              {text('Edit shop profile in Classic ERP (/app)', 'পুরোনো ইআরপিতে পরিবর্তন করুন (/app)')}
            </a>
          </div>
          <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-ink-500">{text('Shop Name', 'দোকানের নাম')}</dt>
              <dd className="mt-0.5 font-medium text-ink">
                {payload.profile.shopName}
                {payload.profile.shopNameBn ? ` · ${payload.profile.shopNameBn}` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-ink-500">{text('Phone', 'ফোন')}</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-ink">{payload.profile.phone || '—'}</dd>
            </div>
            <div>
              <dt className="text-ink-500">{text('Address', 'ঠিকানা')}</dt>
              <dd className="mt-0.5 font-medium text-ink">{payload.profile.address || '—'}</dd>
            </div>
            <div>
              <dt className="text-ink-500">{text('Currency', 'মুদ্রা')}</dt>
              <dd className="mt-0.5 font-medium text-ink">{payload.profile.currencySymbol}</dd>
            </div>
          </dl>
        </div>
      )}

      {source === 'unauthorized' ? (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {text(
            'Your Owner session expired. Sign in again to load live shop settings and invoice designs.',
            'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ সেটিংস দেখতে পুনরায় সাইন-ইন করুন।',
          )}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Controls Column */}
          <div className="space-y-4 lg:col-span-6">
            <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink">
                  {text(`Choose Invoice Design (${invoiceDesigns.length})`, `ইনভয়েস ডিজাইন বাছুন (${invoiceDesigns.length}টি)`)}
                </h2>
                <span className="text-[11px] font-medium text-teal-700 dark:text-teal-300">
                  {activeDesignMeta.name} · {activeDesignMeta.bn}
                </span>
              </div>
              <DesignGallery
                value={design}
                premium={true}
                onPick={(id: InvoiceDesignId) => {
                  const meta = invoiceDesigns.find(d => d.id === id);
                  updateDesign(prev => ({
                    ...prev,
                    design: id,
                    paper: meta && meta.papers.includes(prev.paper) ? prev.paper : (meta?.papers[0] ?? 'a4'),
                  }));
                }}
              />
            </div>

            <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-ink">{text('Paper Format', 'কাগজের মাপ')}</h3>
                <div className="grid grid-cols-2 gap-2">
                  {paperOptions.map(opt => {
                    const supported = activeDesignMeta.papers.includes(opt.id);
                    const active = design.paper === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!supported}
                        data-shererp-paper={opt.id}
                        onClick={() => updateDesign(prev => ({ ...prev, paper: opt.id as PaperSize }))}
                        className={
                          'rounded-lg border p-2.5 text-left text-xs transition-colors ' +
                          (active
                            ? 'border-teal-600 bg-teal-50/70 text-teal-900 dark:bg-teal-950/40 dark:text-teal-100'
                            : 'border-border bg-background text-ink-600 hover:text-ink') +
                          (!supported ? ' opacity-45 cursor-not-allowed' : '')
                        }
                      >
                        <span className="block font-medium">{opt.label}</span>
                        <span className="block text-[11px] text-ink-500">{opt.helper}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {design.paper === 'pad' && (
                <div className="space-y-1.5">
                  <label htmlFor="shererp-pad-offset" className="flex items-center justify-between text-xs font-medium text-ink">
                    <span>{text('Business Pad top margin (mm)', 'প্যাডের উপরের ফাঁকা জায়গা (মিমি)')}</span>
                    <span className="tabular-nums text-ink-500">{design.padOffset} mm</span>
                  </label>
                  <input
                    id="shererp-pad-offset"
                    type="range"
                    min={0}
                    max={90}
                    step={2}
                    value={design.padOffset}
                    onChange={e => updateDesign(prev => ({ ...prev, padOffset: Number(e.target.value) }))}
                    className="w-full accent-teal-600"
                  />
                </div>
              )}

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-ink">{text('Invoice Language', 'ইনভয়েসের ভাষা')}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {DOC_LANGUAGES.map(l => (
                    <button
                      key={l.id}
                      type="button"
                      data-shererp-doc-lang={l.id}
                      onClick={() => updateDesign(prev => ({ ...prev, lang: l.id }))}
                      className={
                        'rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ' +
                        (design.lang === l.id
                          ? 'border-teal-600 bg-teal-600 text-white'
                          : 'border-border bg-background text-ink-600 hover:text-ink')
                      }
                    >
                      {text(l.label, l.bn)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <Palette className="size-3.5 text-teal-600" aria-hidden="true" />
                  {text('Brand Accent Color', 'ব্র্যান্ড রঙ')}
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  {brandColors.map(color => (
                    <button
                      key={color.id}
                      type="button"
                      title={color.label}
                      aria-label={color.label}
                      data-shererp-accent={color.id}
                      onClick={() => updateDesign(prev => ({ ...prev, accent: color.hex }))}
                      style={{ backgroundColor: color.hex }}
                      className={
                        'size-7 rounded-full border-2 transition-transform ' +
                        (design.accent.toLowerCase() === color.hex.toLowerCase()
                          ? 'scale-110 border-ink ring-2 ring-teal-500/40'
                          : 'border-white dark:border-slate-800')
                      }
                    />
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-ink">{text('Fields Shown on Invoice', 'ইনভয়েসে যা দেখাবে')}</h3>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {contentToggles.map(toggle => (
                    <label
                      key={toggle.key}
                      className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1.5 text-[11px] text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(design.content[toggle.key as InvoiceContentKey])}
                        onChange={e =>
                          updateDesign(prev => ({
                            ...prev,
                            content: { ...prev.content, [toggle.key]: e.target.checked },
                          }))
                        }
                        className="accent-teal-600"
                      />
                      <span className="truncate">{text(toggle.label, toggle.bn)}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="shererp-invoice-footer" className="block text-xs font-semibold text-ink">
                  {text('Footer Thank-You Note', 'নিচের ধন্যবাদ বার্তা')}
                </label>
                <input
                  id="shererp-invoice-footer"
                  type="text"
                  value={design.footer}
                  onChange={e => updateDesign(prev => ({ ...prev, footer: e.target.value }))}
                  placeholder={text('Thank you for your business!', 'আমাদের সাথে কেনাকাটার জন্য ধন্যবাদ!')}
                  className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Live Preview Column */}
          <div className="lg:col-span-6">
            <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3 lg:sticky lg:top-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-ink">
                  {text('Live Invoice Preview', 'লাইভ ইনভয়েস প্রিভিউ')}
                </h2>
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-medium text-ink-600">
                  {activeDesignMeta.name} · {design.paper.toUpperCase()}
                </span>
              </div>
              <div
                data-shererp-invoice-preview=""
                className="overflow-x-auto rounded-lg border border-border bg-ink-50/70 p-3 dark:bg-slate-900/50"
              >
                <div className="mx-auto w-fit shadow-sm">
                  <InvoiceDocument
                    design={design.design}
                    paper={design.paper}
                    lang={design.lang}
                    accent={design.accent}
                    content={design.content}
                    padOffset={design.padOffset}
                    footer={design.footer}
                    offline={offlineMode}
                    invoice={previewInvoice}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
