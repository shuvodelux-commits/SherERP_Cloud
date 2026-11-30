import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Building2,
  Check,
  FileText,
  Palette,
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
import { useSession } from './SessionProvider.tsx';
import {
  fetchSherErpSettings,
  saveLocalInvoiceDesignSnapshot,
  type SherErpSettingsPayload,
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
  { id: 'mixed', label: 'English + Bangla', bn: 'দ্বিভাষিক' },
  { id: 'en', label: 'English only', bn: 'শুধু ইংরেজি' },
  { id: 'bn', label: 'Full Bangla', bn: 'সম্পূর্ণ বাংলা' },
];

export function SherErpSettingsWorkspace() {
  const { snapshot, offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpSettingsResult | null>(null);
  const [draft, setDraft] = useState<InvoiceDesignSettings>(defaultInvoiceDesign);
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

  const persistDraftLocally = useCallback(
    async (nextDesign: InvoiceDesignSettings, noticeText: string) => {
      setDraft(nextDesign);
      if (!payload) return;
      const nextPayload: SherErpSettingsPayload = {
        ...payload,
        invoiceDesign: nextDesign,
      };
      const updatedAtMs = await saveLocalInvoiceDesignSnapshot(nextPayload);
      if (!mountedRef.current) return;
      setResult(prev =>
        prev
          ? { ...prev, data: nextPayload, updatedAtMs }
          : { source: 'live', data: nextPayload, updatedAtMs },
      );
      setSavedNotice(noticeText);
    },
    [payload],
  );

  const handlePickDesign = (id: InvoiceDesignId) => {
    const meta = invoiceDesigns.find(d => d.id === id);
    const nextPaper: PaperSize =
      meta && !meta.papers.includes(draft.paper) ? meta.papers[0] : draft.paper;
    const next: InvoiceDesignSettings = { ...draft, design: id, paper: nextPaper };
    void persistDraftLocally(
      next,
      text(
        `Active preview switched to ${meta?.name ?? id} and cached offline.`,
        `${meta?.bn ?? id} ডিজাইন নির্বাচিত হয়েছে এবং অফলাইন ক্যাশে সংরক্ষিত।`,
      ),
    );
  };

  const handlePickPaper = (paper: PaperSize) => {
    const next: InvoiceDesignSettings = { ...draft, paper };
    void persistDraftLocally(
      next,
      text(`Paper layout set to ${paper.toUpperCase()}.`, `কাগজের মাপ ${paper.toUpperCase()} নির্বাচিত।`),
    );
  };

  const handlePickLang = (lang: DocLanguage) => {
    const next: InvoiceDesignSettings = { ...draft, lang };
    void persistDraftLocally(
      next,
      text('Invoice document language updated.', 'চালানের ভাষা পরিবর্তন করা হয়েছে।'),
    );
  };

  const handlePickAccent = (accent: string) => {
    const next: InvoiceDesignSettings = { ...draft, accent };
    void persistDraftLocally(
      next,
      text('Brand accent color updated.', 'ব্র্যান্ডের রঙ পরিবর্তন করা হয়েছে।'),
    );
  };

  const handleToggleContent = (key: InvoiceContentKey) => {
    const next: InvoiceDesignSettings = {
      ...draft,
      content: { ...draft.content, [key]: !draft.content[key] },
    };
    void persistDraftLocally(
      next,
      text('Invoice visible sections updated.', 'চালানের দৃশ্যমান অংশ হালনাগাদ হয়েছে।'),
    );
  };

  const handleShowAllContent = () => {
    const allTrue = Object.fromEntries(
      contentToggles.map(t => [t.key, true]),
    ) as Record<InvoiceContentKey, boolean>;
    void persistDraftLocally(
      { ...draft, content: allTrue },
      text('All 15 invoice fields enabled.', 'চালানের সব ১৫টি তথ্য চালু করা হয়েছে।'),
    );
  };

  const handleResetDefaults = () => {
    void persistDraftLocally(
      defaultInvoiceDesign,
      text('Reset invoice studio preview to defaults.', 'ডিফল্ট ইনভয়েস ডিজাইনে ফেরত নেওয়া হয়েছে।'),
    );
  };

  const currentDesignMeta = invoiceDesigns.find(d => d.id === draft.design) ?? invoiceDesigns[0];
  const businessName =
    payload?.profile.shopName ||
    (snapshot.status === 'authenticated' ? snapshot.businessName : 'SherERP Shop');

  return (
    <section
      aria-label={text('Settings & All Invoice Designs', 'সেটিংস ও সব ইনভয়েস ডিজাইন')}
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
                : text('Settings & Invoice Studio · All 6 HisabIQ Designs Unlocked', 'সেটিংস ও ইনভয়েস স্টুডিও · ৬টি ডিজাইনই সক্রিয়')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Shop Settings & Invoice Design Studio', 'দোকানের সেটিংস ও ইনভয়েস ডিজাইন স্টুডিও')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'All 6 HisabIQ invoice templates (Standard, Classic, Compact, Modern, Elegant, Bold) and 4 paper sizes (A4, 80mm, 58mm, Business Pad) are unlocked for live preview and offline caching.',
                'HisabIQ-এর ৬টি ইনভয়েস ডিজাইন (সাধারণ, ক্লাসিক, কমপ্যাক্ট, আধুনিক, মার্জিত, বোল্ড) এবং ৪টি কাগজের মাপ (A4, 80mm, 58mm, বিজনেস প্যাড) সম্পূর্ণ আনলক করা আছে।',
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
          <div className="h-64 animate-pulse rounded-xl border border-border bg-card p-5 shadow-card" />
          <div className="h-64 animate-pulse rounded-xl border border-border bg-card p-5 shadow-card" />
        </div>
      ) : payload ? (
        <>
          {/* Shop Profile Summary */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <Building2 className="size-4 text-teal-600" aria-hidden="true" />
                {text('Shop Profile & Defaults', 'দোকানের তথ্য ও ডিফল্ট')}
              </div>
              <span className="text-[11px] text-ink-500">
                {payload.profile.currencySymbol} · {payload.profile.timezone}
              </span>
            </div>
            <dl className="mt-3 grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-ink-500">{text('Shop Name', 'দোকানের নাম')}</dt>
                <dd className="mt-0.5 font-medium text-ink">{businessName}</dd>
              </div>
              <div>
                <dt className="text-ink-500">{text('Bangla Name', 'বাংলা নাম')}</dt>
                <dd className="mt-0.5 font-bn font-medium text-ink">{payload.profile.shopNameBn || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-500">{text('Phone', 'ফোন')}</dt>
                <dd className="mt-0.5 tabular-nums font-medium text-ink">{payload.profile.phone || '—'}</dd>
              </div>
              <div>
                <dt className="text-ink-500">{text('Address', 'ঠিকানা')}</dt>
                <dd className="mt-0.5 font-medium text-ink">{payload.profile.address || '—'}</dd>
              </div>
            </dl>
          </div>

          {savedNotice && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 rounded-lg border border-teal-300/70 bg-teal-50/90 px-3.5 py-2 text-xs font-medium text-teal-900 dark:border-teal-700/60 dark:bg-teal-950/50 dark:text-teal-100"
            >
              <Check className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{savedNotice}</span>
            </div>
          )}

          {/* Main Studio Grid: Controls + Sticky Live InvoiceDocument Preview */}
          <div className="grid gap-5 lg:grid-cols-12" data-shererp-invoice-studio="">
            <div className="space-y-5 lg:col-span-7">
              {/* 1. All 6 Invoice Designs Gallery */}
              <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-ink">
                      {text('1. Choose Invoice Design (All 6 Templates)', '১. ইনভয়েস ডিজাইন বাছাই করুন (সব ৬টি টেমপ্লেট)')}
                    </h2>
                    <p className="text-xs text-ink-500">
                      {text(
                        `Selected: ${currentDesignMeta.name} (${currentDesignMeta.bn}) — ${currentDesignMeta.description}`,
                        `নির্বাচিত: ${currentDesignMeta.bn} (${currentDesignMeta.name})`,
                      )}
                    </p>
                  </div>
                  <span className="rounded-full bg-teal-100 px-2.5 py-0.5 text-[11px] font-medium text-teal-800 dark:bg-teal-950/60 dark:text-teal-200">
                    {text('6 / 6 Unlocked', '৬ / ৬ আনলক')}
                  </span>
                </div>

                <div data-shererp-design-gallery="" data-selected-design={draft.design}>
                  <DesignGallery
                    value={draft}
                    premium={true}
                    onPick={handlePickDesign}
                  />
                </div>
              </div>

              {/* 2. Paper Size & Document Language */}
              <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <FileText className="size-4 text-teal-600" aria-hidden="true" />
                  {text('2. Paper Format & Document Language', '২. কাগজের মাপ ও চালানের ভাষা')}
                </div>

                <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={text('Paper size', 'কাগজের মাপ')}>
                  {paperOptions.map(opt => {
                    const supported = currentDesignMeta.papers.includes(opt.id);
                    const active = draft.paper === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={!supported}
                        data-shererp-paper-option={opt.id}
                        onClick={() => handlePickPaper(opt.id)}
                        className={
                          'rounded-lg border p-2.5 text-left transition-colors ' +
                          (active
                            ? 'border-teal-600 bg-teal-50/70 text-ink dark:bg-teal-950/40'
                            : 'border-border bg-background text-ink-700 hover:bg-ink-50/50') +
                          (!supported ? ' cursor-not-allowed opacity-45' : '')
                        }
                      >
                        <div className="flex items-center justify-between text-xs font-medium">
                          <span>{opt.label}</span>
                          {active && <Check className="size-3.5 text-teal-600" aria-hidden="true" />}
                        </div>
                        <p className="mt-0.5 text-[11px] text-ink-500">
                          {opt.helper}
                          {!supported ? ` (${text('not used by ' + currentDesignMeta.name, currentDesignMeta.bn + '-এ প্রযোজ্য নয়')})` : ''}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {draft.paper === 'pad' && (
                  <label className="block space-y-1 text-xs">
                    <span className="font-medium text-ink-700">
                      {text(`Business Pad Top Offset: ${draft.padOffset} mm`, `প্যাডের উপরের ফাঁকা জায়গা: ${draft.padOffset} মিমি`)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={draft.padOffset}
                      onChange={e => {
                        const padOffset = Number(e.target.value) || 0;
                        void persistDraftLocally(
                          { ...draft, padOffset },
                          text(`Pad offset updated to ${padOffset} mm.`, `প্যাড অফসেট ${padOffset} মিমি সেট করা হয়েছে।`),
                        );
                      }}
                      className="w-full accent-teal-600"
                    />
                  </label>
                )}

                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-ink-700">
                    {text('Document Language', 'চালানের ভাষা')}
                  </span>
                  <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={text('Invoice language', 'চালানের ভাষা')}>
                    {DOC_LANGUAGES.map(item => {
                      const active = draft.lang === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          data-shererp-doc-lang={item.id}
                          onClick={() => handlePickLang(item.id)}
                          className={
                            'rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ' +
                            (active
                              ? 'border-teal-600 bg-teal-600 text-white'
                              : 'border-border bg-background text-ink-600 hover:text-ink')
                          }
                        >
                          {text(item.label, item.bn)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* 3. Brand Color, Footer & Visible Fields */}
              <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                    <Palette className="size-4 text-teal-600" aria-hidden="true" />
                    {text('3. Brand Accent, Footer & Visible Fields', '৩. ব্র্যান্ড রঙ, ফুটার ও দৃশ্যমান তথ্য')}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={handleShowAllContent}>
                      {text('Show all', 'সব দেখান')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={handleResetDefaults}>
                      <RotateCcw className="size-3" aria-hidden="true" />
                      {text('Reset', 'রিসেট')}
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label={text('Brand accent color', 'ব্র্যান্ডের রঙ')}>
                  {brandColors.map(color => {
                    const active = draft.accent.toLowerCase() === color.hex.toLowerCase();
                    return (
                      <button
                        key={color.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={color.label}
                        onClick={() => handlePickAccent(color.hex)}
                        className={
                          'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ' +
                          (active
                            ? 'border-ink bg-ink-50 text-ink'
                            : 'border-border bg-background text-ink-600 hover:text-ink')
                        }
                      >
                        <span
                          aria-hidden="true"
                          style={{ backgroundColor: color.hex }}
                          className="size-3.5 rounded-full border border-black/10"
                        />
                        <span>{color.label}</span>
                      </button>
                    );
                  })}
                </div>

                <label className="block space-y-1 text-xs">
                  <span className="font-medium text-ink-700">
                    {text('Thank-you / Footer Line', 'ধন্যবাদ বা ফুটার বার্তা')}
                  </span>
                  <input
                    type="text"
                    value={draft.footer}
                    onChange={e => {
                      const footer = e.target.value;
                      void persistDraftLocally(
                        { ...draft, footer },
                        text('Invoice footer message updated.', 'চালানের ফুটার বার্তা হালনাগাদ হয়েছে।'),
                      );
                    }}
                    placeholder={text('e.g. Goods once sold are exchangeable within 7 days.', 'যেমন: বিক্রিত মাল ৭ দিনের মধ্যে পরিবর্তনযোগ্য।')}
                    className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                  />
                </label>

                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {contentToggles.map(toggle => {
                    const checked = Boolean(draft.content[toggle.key]);
                    return (
                      <label
                        key={toggle.key}
                        className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-ink-700 hover:bg-ink-50/50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleContent(toggle.key)}
                          className="size-3.5 rounded border-border accent-teal-600"
                        />
                        <span className="truncate">{text(toggle.label, toggle.bn)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Column: Live Rendered HisabIQ InvoiceDocument */}
            <div className="lg:col-span-5">
              <div className="sticky top-4 rounded-xl border border-border bg-card p-4 shadow-card space-y-3">
                <div className="flex items-center justify-between gap-2 border-b border-border pb-2.5">
                  <div>
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-500">
                      {text('Live Document Preview', 'লাইভ চালান প্রিভিউ')}
                    </h2>
                    <p className="text-xs font-medium text-ink">
                      {currentDesignMeta.name} ({currentDesignMeta.bn}) · {draft.paper.toUpperCase()}
                    </p>
                  </div>
                  <span className="rounded-md bg-ink-100 px-2 py-0.5 text-[11px] font-medium text-ink-700">
                    {draft.lang.toUpperCase()}
                  </span>
                </div>

                <div
                  data-shererp-invoice-preview=""
                  data-design={draft.design}
                  data-paper={draft.paper}
                  className="overflow-x-auto rounded-lg border border-border bg-slate-100/80 p-3 dark:bg-slate-900/60"
                >
                  <div className="mx-auto w-fit origin-top">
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
            ? text('Your Owner session expired. Sign in again to load settings & invoice designs.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। সেটিংস ও ইনভয়েস ডিজাইন দেখতে পুনরায় সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline settings snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো সেটিংস স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load settings right now.', 'সেটিংস লোড করা যায়নি।'))}
        </div>
      )}
    </section>
  );
}
