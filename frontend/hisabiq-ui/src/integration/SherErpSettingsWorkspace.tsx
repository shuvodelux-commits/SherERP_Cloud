import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  FileText,
  Printer,
  RefreshCw,
  RotateCcw,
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
import {
  defaultInvoiceDesign,
  type InvoiceDesignSettings,
} from '../settings/magic/invoice/invoiceState';
import type { DocLanguage } from '../settings/magic/invoice/bangla';
import { sampleInvoice, type InvoiceData } from '../settings/magic/invoice/sampleInvoice';
import { useSession } from './SessionProvider.tsx';
import {
  fetchSherErpSettings,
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
      setDraft(next.data.invoiceDesign);
    }
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const selectedDesignMeta = useMemo(
    () => invoiceDesigns.find(d => d.id === draft.design) ?? invoiceDesigns[0],
    [draft.design],
  );

  const previewInvoice: InvoiceData = useMemo(() => {
    const fallbackName =
      snapshot.status === 'authenticated' && snapshot.businessName
        ? snapshot.businessName
        : sampleInvoice.business.name;
    const b = payload?.branding;
    return {
      ...sampleInvoice,
      business: {
        name: b?.shopName || fallbackName,
        nameBn: b?.shopNameBn || sampleInvoice.business.nameBn,
        phone: b?.phone || sampleInvoice.business.phone,
        address: b?.address || sampleInvoice.business.address,
        addressBn: b?.addressBn || sampleInvoice.business.addressBn,
      },
    };
  }, [payload, snapshot]);

  const handlePickDesign = (id: InvoiceDesignId) => {
    const meta = invoiceDesigns.find(d => d.id === id);
    const allowedPapers = meta?.papers ?? (['a4', '80mm', '58mm', 'pad'] as PaperSize[]);
    setDraft(prev => ({
      ...prev,
      design: id,
      paper: allowedPapers.includes(prev.paper) ? prev.paper : allowedPapers[0],
    }));
  };

  const toggleContent = (key: InvoiceContentKey) => {
    setDraft(prev => ({
      ...prev,
      content: {
        ...prev.content,
        [key]: !prev.content[key],
      },
    }));
  };

  return (
    <section
      aria-label={text('Settings & Invoice Designs', 'সেটিংস ও ইনভয়েস ডিজাইন')}
      data-shererp-settings=""
      data-shererp-settings-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Settings & Invoice Studio · Offline IndexedDB Snapshot', 'সেটিংস ও ইনভয়েস স্টুডিও · অফলাইন স্ন্যাপশট')
                : text('Settings & Invoice Studio · All 6 HisabIQ Designs', 'সেটিংস ও ইনভয়েস স্টুডিও · সব ৬টি HisabIQ ডিজাইন')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Shop Settings & Invoice Design Studio', 'দোকানের সেটিংস ও ইনভয়েস ডিজাইন স্টুডিও')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Includes all 6 HisabIQ invoice designs (Standard, Classic, Compact, Modern, Elegant, Bold), 4 paper sizes, Bangla/English labels, and live print preview.',
                'HisabIQ-এর সব ৬টি ইনভয়েস ডিজাইন (সাধারণ, ক্লাসিক, কমপ্যাক্ট, আধুনিক, মার্জিত, বোল্ড), ৪টি কাগজের মাপ এবং বাংলা/ইংরেজি প্রিভিউ।',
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
            <a
              href="/app"
              className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
            >
              {text('Save in Classic ERP (/app)', 'পুরোনো ইআরপিতে সেভ (/app)')}
            </a>
          </div>
        </div>
      </header>

      {loading && !payload ? (
        <div role="status" className="grid gap-4 lg:grid-cols-2">
          <div className="h-64 animate-pulse rounded-xl border border-border bg-card p-5 shadow-card" />
          <div className="h-64 animate-pulse rounded-xl border border-border bg-card p-5 shadow-card" />
        </div>
      ) : payload ? (
        <>
          <div className="rounded-xl border border-border bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {payload.branding.logoDataUri ? (
                  <img
                    src={payload.branding.logoDataUri}
                    alt={payload.branding.shopName}
                    className="size-12 rounded-lg border border-border object-contain bg-white p-1"
                  />
                ) : (
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-teal-700">
                    <Building2 className="size-6" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold text-ink">
                    {payload.branding.shopName}
                    {payload.branding.shopNameBn ? ` · ${payload.branding.shopNameBn}` : ''}
                  </h2>
                  <p className="truncate text-xs text-ink-500">
                    {payload.branding.phone || text('No phone set', 'ফোন নম্বর নেই')}
                    {payload.branding.address ? ` · ${payload.branding.address}` : ''}
                    {` · ${payload.branding.currencySymbol} · ${payload.branding.timezone}`}
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-3 py-1 text-xs font-medium text-teal-800 dark:bg-teal-950/60 dark:text-teal-200">
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                {text(`${invoiceDesigns.length} Designs Unlocked`, `সব ${invoiceDesigns.length}টি ডিজাইন চালু`)}
              </span>
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] items-start">
            {/* Left column: All 6 HisabIQ Invoice Designs + Paper + Language + Color + Content */}
            <div className="space-y-5">
              <div className="rounded-xl border border-border bg-card p-5 shadow-card space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">
                      {text('1. Choose Invoice Design (All 6 Templates)', '১. ইনভয়েস ডিজাইন বাছাই করুন (সব ৬টি)')}
                    </h2>
                    <p className="text-xs text-ink-500">
                      {text(
                        `Active: ${selectedDesignMeta.name} (${selectedDesignMeta.bn}) — ${selectedDesignMeta.description}`,
                        `নির্বাচিত: ${selectedDesignMeta.bn} (${selectedDesignMeta.name})`,
                      )}
                    </p>
                  </div>
                  {payload && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      onClick={() => setDraft(payload.invoiceDesign)}
                    >
                      <RotateCcw className="size-3" aria-hidden="true" />
                      {text('Reset', 'রিসেট')}
                    </Button>
                  )}
                </div>

                <DesignGallery
                  value={draft}
                  premium={true}
                  onPick={handlePickDesign}
                />
              </div>

              <div className="rounded-xl border border-border bg-card p-5 shadow-card space-y-4">
                <h2 className="text-sm font-semibold text-ink">
                  {text('2. Paper Format, Language & Brand Accent', '২. কাগজের মাপ, ভাষা ও ব্র্যান্ড রঙ')}
                </h2>

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-ink-600">
                    {text('Paper Size', 'কাগজের মাপ')}
                  </span>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {paperOptions.map(opt => {
                      const supported = selectedDesignMeta.papers.includes(opt.id);
                      const active = draft.paper === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={!supported}
                          data-shererp-paper={opt.id}
                          onClick={() => setDraft(prev => ({ ...prev, paper: opt.id }))}
                          className={
                            'rounded-lg border p-2.5 text-left transition-colors ' +
                            (!supported
                              ? 'cursor-not-allowed border-border/50 bg-background/40 opacity-45'
                              : active
                                ? 'border-teal-600 bg-teal-50/70 text-ink dark:bg-teal-950/40'
                                : 'border-border bg-background text-ink-600 hover:border-ink-300 hover:text-ink')
                          }
                        >
                          <div className="text-xs font-semibold">{opt.label}</div>
                          <div className="text-[11px] text-ink-500">{opt.helper}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {draft.paper === 'pad' && (
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-ink-600">
                      {text(`Business Pad Top Offset: ${draft.padOffset}mm`, `প্যাডের উপরের ফাঁকা জায়গা: ${draft.padOffset}mm`)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={80}
                      value={draft.padOffset}
                      onChange={e => setDraft(prev => ({ ...prev, padOffset: Number(e.target.value) }))}
                      className="w-full accent-teal-600"
                    />
                  </label>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-ink-600">
                      {text('Document Language', 'ইনভয়েসের ভাষা')}
                    </span>
                    <div className="inline-flex w-full rounded-lg border border-border bg-background p-1">
                      {(
                        [
                          { id: 'mixed', label: 'EN + বাংলা' },
                          { id: 'en', label: 'English' },
                          { id: 'bn', label: 'বাংলা' },
                        ] as { id: DocLanguage; label: string }[]
                      ).map(item => (
                        <button
                          key={item.id}
                          type="button"
                          data-shererp-doc-lang={item.id}
                          onClick={() => setDraft(prev => ({ ...prev, lang: item.id }))}
                          className={
                            'flex-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors ' +
                            (draft.lang === item.id
                              ? 'bg-teal-600 text-white'
                              : 'text-ink-600 hover:text-ink')
                          }
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-ink-600">
                      {text('Brand Accent Color', 'ব্র্যান্ডের রঙ')}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {brandColors.map(color => {
                        const active = draft.accent.toLowerCase() === color.hex.toLowerCase();
                        return (
                          <button
                            key={color.id}
                            type="button"
                            aria-label={color.label}
                            title={color.label}
                            onClick={() => setDraft(prev => ({ ...prev, accent: color.hex }))}
                            style={{ backgroundColor: color.hex }}
                            className={
                              'size-7 rounded-full border-2 transition-transform ' +
                              (active
                                ? 'scale-110 border-ink ring-2 ring-teal-500/40'
                                : 'border-white/80 hover:scale-105')
                            }
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-ink-600">
                    {text('Footer / Thank-You Note', 'নিচের ধন্যবাদ বার্তা')}
                  </span>
                  <input
                    type="text"
                    value={draft.footer}
                    onChange={e => setDraft(prev => ({ ...prev, footer: e.target.value }))}
                    placeholder={text('Thank you for your business!', 'আমাদের সাথে কেনাকাটার জন্য ধন্যবাদ!')}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                  />
                </label>
              </div>

              <div className="rounded-xl border border-border bg-card p-5 shadow-card space-y-3">
                <h2 className="text-sm font-semibold text-ink">
                  {text('3. Invoice Fields & Sections', '৩. ইনভয়েসে যা যা দেখাবে')}
                </h2>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {contentToggles.map(toggle => (
                    <label
                      key={toggle.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-ink hover:bg-ink-50/60"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(draft.content[toggle.key])}
                        onChange={() => toggleContent(toggle.key)}
                        className="size-3.5 rounded accent-teal-600"
                      />
                      <span className="truncate">{text(toggle.label, toggle.bn)}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {/* Right column: Sticky Live InvoiceDocument Preview */}
            <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3 lg:sticky lg:top-4">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <FileText className="size-4 text-teal-600" aria-hidden="true" />
                  <span>
                    {text(
                      `Live Preview · ${selectedDesignMeta.name} (${draft.paper.toUpperCase()})`,
                      `লাইভ প্রিভিউ · ${selectedDesignMeta.bn} (${draft.paper.toUpperCase()})`,
                    )}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-xs"
                  onClick={() => { if (typeof window !== 'undefined') window.print(); }}
                >
                  <Printer className="size-3.5" aria-hidden="true" />
                  {text('Print Test', 'প্রিন্ট টেস্ট')}
                </Button>
              </div>

              <div
                data-shererp-invoice-preview=""
                data-shererp-active-design={draft.design}
                className="overflow-x-auto rounded-lg border border-border bg-slate-100/80 p-3 dark:bg-slate-900/60"
              >
                <div className="mx-auto w-fit shadow-sm">
                  <InvoiceDocument
                    design={draft.design}
                    paper={draft.paper}
                    lang={draft.lang}
                    accent={draft.accent}
                    content={draft.content}
                    padOffset={draft.padOffset}
                    footer={draft.footer}
                    offline={offlineMode}
                    invoice={previewInvoice}
                  />
                </div>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load settings & invoice designs.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ সেটিংস দেখতে পুনরায় সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline settings snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো সেটিংস স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load settings right now.', 'সেটিংস লোড করা যায়নি।'))}
        </div>
      )}
    </section>
  );
}
