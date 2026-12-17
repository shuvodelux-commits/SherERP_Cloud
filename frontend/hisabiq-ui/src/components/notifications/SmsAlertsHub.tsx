import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  CheckCircle2,
  Clock,
  MessageSquare,
  Phone,
  RotateCcw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { getPartyPreviewSnapshot, subscribePartyPreview } from '../../data/partyPreviewStore';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import { useUiCopy } from '../../i18n/useUiCopy';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store';
import {
  clearSherErpSmsLogs,
  dispatchSherErpSmsReminder,
  fetchSherErpSmsBootstrap,
  saveSherErpSmsConfig,
  type SmsGatewayStatus,
} from '../../integration/shererp-sms-client';
import {
  SMS_ALERT_TYPES,
  SMS_PROVIDER_OPTIONS,
  SMS_TEMPLATE_VARIABLES,
  appendSmsOutboxEntry,
  buildNativeSmsUrl,
  clearSmsOutbox,
  countSmsSegments,
  defaultSmsTemplates,
  extractReminderCandidates,
  formatSmsTaka,
  hydrateSmsReminderState,
  readSmsReminderState,
  renderSmsTemplate,
  saveSmsAlertConfig,
  subscribeSmsReminderState,
  type SmsAlertConfig,
  type SmsAlertTypeId,
  type SmsLanguage,
  type SmsReminderCandidate,
} from '../../notifications/smsReminderEngine';
import { SmsReminderDialog } from './SmsReminderDialog';

type HubTab = 'reminders' | 'templates' | 'outbox' | 'provider';
type RoleFilter = 'All' | 'Customer' | 'Borrower' | 'Lender' | 'Supplier';

const ROLE_BADGE_CLASS: Record<SmsReminderCandidate['role'], string> = {
  Customer: 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-200',
  Borrower: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-200',
  Lender: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200',
  Supplier: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-200',
};

export function SmsAlertsHub() {
  const { text, language } = useUiCopy();
  const { state: tenant } = useTenantSettings();
  const partySnap = useSyncExternalStore(subscribePartyPreview, getPartyPreviewSnapshot, getPartyPreviewSnapshot);
  const [smsTick, setSmsTick] = useState(0);
  const smsState = useSyncExternalStore(
    subscribeSmsReminderState,
    () => readSmsReminderState(),
    () => readSmsReminderState(),
  );
  void smsTick;

  const [activeTab, setActiveTab] = useState<HubTab>('reminders');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('All');
  const [query, setQuery] = useState('');
  const [dialogTarget, setDialogTarget] = useState<SmsReminderCandidate | null>(null);
  const [editingTemplateType, setEditingTemplateType] = useState<SmsAlertTypeId>('customer_due');
  const [draftConfig, setDraftConfig] = useState<SmsAlertConfig>(() => readSmsReminderState().config);
  const [gatewayStatus, setGatewayStatus] = useState<SmsGatewayStatus | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);

  const liveMode = isSherErpLiveModeActive();

  // Hydrate Shop D1 SMS settings, outbox history & live gateway status in live mode
  useEffect(() => {
    if (!liveMode) return;
    let active = true;
    void fetchSherErpSmsBootstrap().then((res) => {
      if (!active || res.source !== 'live') return;
      if (res.gateway) setGatewayStatus(res.gateway);
      const hydrated = hydrateSmsReminderState({
        config: res.config,
        outbox: res.logs,
      });
      if (res.config) setDraftConfig(hydrated.config);
      setSmsTick((t) => t + 1);
    });
    return () => {
      active = false;
    };
  }, [liveMode]);

  const biz = tenant.sections.business;
  const shopName = language === 'Bangla' ? (biz.nameBn || biz.name || 'HisabIQ') : (biz.name || 'HisabIQ');
  const shopPhone = biz.phone || '';
  const todayIso = new Date().toISOString().slice(0, 10);

  const candidates = useMemo(
    () => extractReminderCandidates(partySnap.parties),
    [partySnap.parties],
  );

  const filteredCandidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return candidates.filter((c) => {
      if (roleFilter !== 'All' && c.role !== roleFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.nameBn && c.nameBn.toLowerCase().includes(q)) ||
        c.phone.toLowerCase().includes(q) ||
        c.area.toLowerCase().includes(q)
      );
    });
  }, [candidates, roleFilter, query]);

  const totals = useMemo(() => {
    let customerDue = 0;
    let borrowerRec = 0;
    let lenderPay = 0;
    let supplierPay = 0;
    for (const c of candidates) {
      if (c.role === 'Customer') customerDue += c.amount;
      else if (c.role === 'Borrower') borrowerRec += c.amount;
      else if (c.role === 'Lender') lenderPay += c.amount;
      else if (c.role === 'Supplier') supplierPay += c.amount;
    }
    return { customerDue, borrowerRec, lenderPay, supplierPay };
  }, [candidates]);

  const handleQueueVisible = async () => {
    if (filteredCandidates.length === 0) return;
    const lang: SmsLanguage = smsState.config.defaultLanguage;
    let queued = 0;
    for (const item of filteredCandidates) {
      const tpl = smsState.config.templates[item.defaultAlertType][lang];
      const msg = renderSmsTemplate(tpl, {
        shop: shopName,
        party: lang === 'bn' ? (item.nameBn || item.name) : item.name,
        amount: item.amount,
        date: todayIso,
        phone: shopPhone,
      });
      const phoneVal = item.normalizedPhone ?? (item.phone || null);
      if (liveMode) {
        const res = await dispatchSherErpSmsReminder({
          mode: 'queue',
          partyId: item.partyId,
          partyName: item.name,
          role: item.role,
          phone: phoneVal,
          alertType: item.defaultAlertType,
          language: lang,
          message: msg,
        });
        if (res.ok && res.entry) {
          appendSmsOutboxEntry(res.entry);
          queued += 1;
          continue;
        }
      }
      appendSmsOutboxEntry({
        partyId: item.partyId,
        partyName: item.name,
        role: item.role,
        phone: phoneVal,
        alertType: item.defaultAlertType,
        language: lang,
        message: msg,
        status: 'queued_provider_pending',
      });
      queued += 1;
    }
    setSmsTick((t) => t + 1);
    toast.success(
      text(
        `Queued ${queued} SMS reminder(s) in Outbox`,
        `${queued}টি SMS রিমাইন্ডার আউটবক্সে কিউ করা হয়েছে`,
      ),
    );
  };

  const handleSaveConfig = async () => {
    const saved = saveSmsAlertConfig(draftConfig);
    setDraftConfig(saved);
    setSmsTick((t) => t + 1);
    if (liveMode) {
      setSavingConfig(true);
      try {
        const res = await saveSherErpSmsConfig(saved);
        if (res.gateway) setGatewayStatus(res.gateway);
        if (!res.ok) {
          toast.error(res.message || text('Could not sync SMS settings to cloud', 'SMS সেটিংস সার্ভারে সেভ হয়নি'));
          return;
        }
        if (res.config) {
          const synced = saveSmsAlertConfig(res.config);
          setDraftConfig(synced);
        }
      } finally {
        setSavingConfig(false);
      }
    }
    toast.success(text('SMS alert settings & templates saved', 'SMS সেটিংস ও টেমপ্লেট সেভ হয়েছে'));
  };

  const handleResetTemplates = async () => {
    const next: SmsAlertConfig = {
      ...draftConfig,
      templates: defaultSmsTemplates(),
    };
    setDraftConfig(next);
    saveSmsAlertConfig(next);
    setSmsTick((t) => t + 1);
    if (liveMode) {
      await saveSherErpSmsConfig(next);
    }
    toast.success(text('Restored default Bangla & English SMS templates', 'ডিফল্ট বাংলা ও ইংরেজি টেমপ্লেট ফিরিয়ে আনা হয়েছে'));
  };

  const handleClearOutbox = async () => {
    if (liveMode) {
      const res = await clearSherErpSmsLogs();
      if (!res.ok && res.status === 403) {
        toast.error(text('Only the shop owner can clear SMS outbox history', 'শুধুমাত্র দোকানের মালিক আউটবক্স মুছতে পারবেন'));
        return;
      }
    }
    clearSmsOutbox();
    setSmsTick((t) => t + 1);
    toast.success(text('SMS outbox cleared', 'আউটবক্স পরিষ্কার করা হয়েছে'));
  };

  const activeTemplatePair = draftConfig.templates[editingTemplateType];
  const samplePreviewBn = renderSmsTemplate(activeTemplatePair.bn, {
    shop: shopName,
    party: 'রহমান ট্রেডার্স',
    amount: 18500,
    date: todayIso,
    phone: shopPhone || '01711-234567',
  });
  const samplePreviewEn = renderSmsTemplate(activeTemplatePair.en, {
    shop: shopName,
    party: 'Rahman Traders',
    amount: 18500,
    date: todayIso,
    phone: shopPhone || '01711-234567',
  });

  const providerMeta =
    SMS_PROVIDER_OPTIONS.find((p) => p.id === smsState.config.providerId) ?? SMS_PROVIDER_OPTIONS[0];

  return (
    <div data-sms-alerts-hub="" className="space-y-4">
      {/* Compact KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium text-ink-500">{text('Customer Dues', 'গ্রাহকের বকেয়া')}</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-ink">৳{formatSmsTaka(totals.customerDue)}</p>
          <p className="text-[11px] text-ink-500">
            {candidates.filter((c) => c.role === 'Customer').length} {text('customer(s) ready', 'জন গ্রাহক')}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium text-ink-500">{text('Borrower Loans', 'ঋণগ্রহীতার পাওনা')}</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-sky-700 dark:text-sky-300">
            ৳{formatSmsTaka(totals.borrowerRec)}
          </p>
          <p className="text-[11px] text-ink-500">
            {candidates.filter((c) => c.role === 'Borrower').length} {text('borrower(s)', 'জন ঋণগ্রহীতা')}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium text-ink-500">{text('Lender & Supplier', 'ঋণদাতা ও সরবরাহকারী')}</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-amber-700 dark:text-amber-300">
            ৳{formatSmsTaka(totals.lenderPay + totals.supplierPay)}
          </p>
          <p className="text-[11px] text-ink-500">
            {candidates.filter((c) => c.role === 'Lender' || c.role === 'Supplier').length}{' '}
            {text('account(s)', 'টি হিসাব')}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium text-ink-500">{text('SMS Outbox', 'SMS আউটবক্স')}</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-ink">{smsState.outbox.length}</p>
          <p className="truncate text-[11px] text-teal-700 dark:text-teal-300">
            {gatewayStatus?.configured ? `${gatewayStatus.provider} · Live` : providerMeta.name}
          </p>
        </div>
      </div>

      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-2 shadow-card">
        <div className="inline-flex flex-wrap items-center gap-1" role="tablist" aria-label="SMS Alerts sections">
          {([
            ['reminders', 'Due & Loan Reminders', 'বকেয়া ও ঋণ স্মরণ', Send],
            ['templates', 'SMS Templates', 'মেসেজ টেমপ্লেট', MessageSquare],
            ['outbox', `Outbox (${smsState.outbox.length})`, `আউটবক্স (${smsState.outbox.length})`, Clock],
            ['provider', 'SMS Provider', 'SMS গেটওয়ে', Settings2],
          ] as const).map(([id, en, bn, Icon]) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-sms-tab={id}
                onClick={() => setActiveTab(id)}
                className={
                  'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors duration-200 ' +
                  (active
                    ? 'bg-teal-600 text-white shadow-sm'
                    : 'text-ink-600 hover:bg-ink-50 hover:text-ink')
                }
              >
                <Icon className="size-3.5" aria-hidden="true" />
                <span>{text(en, bn)}</span>
              </button>
            );
          })}
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-ink-50 px-2.5 py-1 text-[11px] text-ink-600">
          <ShieldCheck className="size-3.5 text-teal-600" aria-hidden="true" />
          {gatewayStatus?.configured
            ? text(`Live SMS Gateway active (${gatewayStatus.provider})`, `লাইভ SMS গেটওয়ে চালু (${gatewayStatus.provider})`)
            : smsState.config.providerId === 'none'
              ? text('Phone SMS & Queue active · Add gateway anytime', 'ফোন SMS ও কিউ চালু · পরে গেটওয়ে যুক্ত করুন')
              : text(`Prepared for ${providerMeta.name} (API pending)`, `${providerMeta.name} নির্বাচিত (API বাকি)`)}
        </span>
      </div>

      {/* TAB 1: Due, Overdue, Borrower, Lender & Supplier Reminders */}
      {activeTab === 'reminders' && (
        <section className="rounded-xl border border-border bg-card shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['All', 'Customer', 'Borrower', 'Lender', 'Supplier'] as const).map((r) => {
                const count = r === 'All' ? candidates.length : candidates.filter((c) => c.role === r).length;
                const active = roleFilter === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRoleFilter(r)}
                    className={
                      'inline-flex h-8 items-center gap-1 rounded-full border px-3 text-xs font-medium transition-colors ' +
                      (active
                        ? 'border-teal-600 bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-200'
                        : 'border-border bg-background text-ink-600 hover:bg-ink-50')
                    }
                  >
                    <span>{r}</span>
                    <span className="text-[10.5px] opacity-75">({count})</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={text('Search name or phone…', 'নাম বা ফোন খুঁজুন…')}
                  className="h-8 w-48 rounded-full border border-border bg-background pl-8 pr-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <button
                type="button"
                disabled={filteredCandidates.length === 0}
                onClick={() => void handleQueueVisible()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-teal-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Clock className="size-3.5" aria-hidden="true" />
                <span>{text('Queue All Visible', 'সবগুলো কিউ করুন')}</span>
              </button>
            </div>
          </div>

          {filteredCandidates.length === 0 ? (
            <div className="p-10 text-center text-xs text-ink-500">
              {text(
                'No due, borrower, lender, or supplier balances match this filter.',
                'এই ফিল্টারে কোনো বকেয়া, ঋণগ্রহীতা বা ঋণদাতার হিসাব পাওয়া যায়নি।',
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-ink-50/60 text-[11px] font-medium text-ink-500">
                    <th className="px-4 py-2.5">{text('Party', 'পার্টি')}</th>
                    <th className="px-3 py-2.5">{text('Role', 'ধরন')}</th>
                    <th className="px-3 py-2.5">{text('Mobile', 'মোবাইল')}</th>
                    <th className="px-3 py-2.5 text-right">{text('Balance', 'স্থিতি')}</th>
                    <th className="px-4 py-2.5 text-right">{text('SMS Action', 'SMS অ্যাকশন')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredCandidates.map((item) => (
                    <tr key={`${item.partyId}-${item.role}`} className="hover:bg-ink-50/50">
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-ink">{item.name}</p>
                        {(item.nameBn || item.area) && (
                          <p className="text-[11px] text-ink-500">
                            {item.nameBn ? `${item.nameBn}` : ''}
                            {item.nameBn && item.area ? ' · ' : ''}
                            {item.area}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${ROLE_BADGE_CLASS[item.role]}`}
                        >
                          {item.role}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-ink-600">
                        {item.normalizedPhone ? (
                          <span className="inline-flex items-center gap-1">
                            <Phone className="size-3 text-teal-600" aria-hidden="true" />
                            {item.phone}
                          </span>
                        ) : (
                          <span className="text-[11px] text-amber-700 dark:text-amber-300">
                            {item.phone || text('Missing phone', 'ফোন নেই')}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-ink">
                        ৳{formatSmsTaka(item.amount)}
                        <span className="block text-[10px] font-normal text-ink-500">
                          {item.direction === 'receivable'
                            ? text('To receive', 'পাওনা')
                            : text('To pay', 'দেনা')}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => setDialogTarget(item)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-full border border-teal-600/40 bg-teal-50/70 px-3 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-600 hover:text-white dark:bg-teal-950/50 dark:text-teal-200"
                        >
                          <MessageSquare className="size-3.5" aria-hidden="true" />
                          <span>{text('Send SMS', 'SMS পাঠান')}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: Editable Bangla & English SMS Templates */}
      {activeTab === 'templates' && (
        <section className="grid gap-4 lg:grid-cols-12">
          <div className="space-y-1.5 rounded-xl border border-border bg-card p-3 shadow-card lg:col-span-4">
            <p className="px-2 py-1 text-xs font-semibold text-ink">
              {text('Alert Types', 'এসএমএস ধরন')}
            </p>
            {SMS_ALERT_TYPES.map((t) => {
              const selected = editingTemplateType === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setEditingTemplateType(t.id)}
                  className={
                    'flex w-full flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ' +
                    (selected
                      ? 'border-teal-600 bg-teal-50/70 text-teal-900 dark:bg-teal-950/50 dark:text-teal-100'
                      : 'border-transparent hover:bg-ink-50 text-ink-700')
                  }
                >
                  <span className="text-xs font-semibold">{text(t.label, t.labelBn)}</span>
                  <span className="mt-0.5 text-[11px] text-ink-500">{text(t.description, t.descriptionBn)}</span>
                </button>
              );
            })}
          </div>

          <div className="space-y-4 rounded-xl border border-border bg-card p-4 shadow-card lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-ink">
                  {SMS_ALERT_TYPES.find((t) => t.id === editingTemplateType)?.label}
                </h3>
                <p className="text-xs text-ink-500">
                  {text('Use dynamic variables below — they auto-fill per customer, borrower, or lender.', 'নিচের ভেরিয়েবলগুলো প্রতিটি পার্টির জন্য স্বয়ংক্রিয়ভাবে পূরণ হবে।')}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SMS_TEMPLATE_VARIABLES.map((v) => (
                  <span
                    key={v.token}
                    className="rounded-full border border-border bg-ink-50 px-2 py-0.5 font-mono text-[10.5px] text-ink-700"
                    title={v.label}
                  >
                    {v.token}
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink">Bangla Template · বাংলা টেমপ্লেট</span>
                <textarea
                  rows={3}
                  value={activeTemplatePair.bn}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      templates: {
                        ...prev.templates,
                        [editingTemplateType]: { ...prev.templates[editingTemplateType], bn: e.target.value },
                      },
                    }))
                  }
                  className="w-full rounded-xl border border-border bg-background p-2.5 text-xs text-ink focus:border-teal-600 focus:outline-none"
                />
                <span className="block text-[11px] text-ink-500">
                  Preview: {samplePreviewBn} ({countSmsSegments(samplePreviewBn).segments} SMS)
                </span>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink">English Template</span>
                <textarea
                  rows={3}
                  value={activeTemplatePair.en}
                  onChange={(e) =>
                    setDraftConfig((prev) => ({
                      ...prev,
                      templates: {
                        ...prev.templates,
                        [editingTemplateType]: { ...prev.templates[editingTemplateType], en: e.target.value },
                      },
                    }))
                  }
                  className="w-full rounded-xl border border-border bg-background p-2.5 text-xs text-ink focus:border-teal-600 focus:outline-none"
                />
                <span className="block text-[11px] text-ink-500">
                  Preview: {samplePreviewEn} ({countSmsSegments(samplePreviewEn).segments} SMS)
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <button
                type="button"
                onClick={() => void handleResetTemplates()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-ink-600 hover:bg-ink-50"
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                <span>{text('Reset defaults', 'ডিফল্ট ফিরিয়ে আনুন')}</span>
              </button>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => void handleSaveConfig()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-teal-600 px-4 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
              >
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                <span>{text('Save templates', 'টেমপ্লেট সেভ করুন')}</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: SMS Outbox & History */}
      {activeTab === 'outbox' && (
        <section className="rounded-xl border border-border bg-card shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div>
              <h3 className="text-sm font-semibold text-ink">{text('SMS Outbox & History', 'SMS আউটবক্স ও ইতিহাস')}</h3>
              <p className="text-xs text-ink-500">
                {text('Queued messages wait for your SMS gateway; gateway-dispatched, phone-sent and copied reminders are logged here.', 'কিউ করা SMS গেটওয়ের অপেক্ষায় থাকে; গেটওয়ে ও ফোন থেকে পাঠানো বার্তা এখানে দেখাবে।')}
              </p>
            </div>
            {smsState.outbox.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearOutbox()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-ink-600 hover:bg-ink-50"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                <span>{text('Clear log', 'মুছুন')}</span>
              </button>
            )}
          </div>

          {smsState.outbox.length === 0 ? (
            <div className="p-10 text-center text-xs text-ink-500">
              {text('No SMS alerts logged yet. Send or queue a reminder from the Due & Loan Reminders tab.', 'এখনো কোনো SMS রিমাইন্ডার পাঠানো বা কিউ করা হয়নি।')}
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {smsState.outbox.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{entry.partyName}</span>
                      <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[10.5px] text-ink-600">
                        {entry.role}
                      </span>
                      {entry.phone && <span className="tabular-nums text-ink-500">{entry.phone}</span>}
                      <span
                        className={
                          'rounded-full px-2 py-0.5 text-[10.5px] font-medium ' +
                          (entry.status === 'sent_via_gateway'
                            ? 'bg-teal-50 text-teal-800'
                            : entry.status === 'sent_via_phone'
                              ? 'bg-emerald-50 text-emerald-700'
                              : entry.status === 'copied'
                                ? 'bg-sky-50 text-sky-700'
                                : entry.status === 'failed'
                                  ? 'bg-rose-50 text-rose-700'
                                  : 'bg-amber-50 text-amber-800')
                        }
                      >
                        {entry.status === 'sent_via_gateway'
                          ? 'Sent via Gateway'
                          : entry.status === 'sent_via_phone'
                            ? 'Sent via Phone'
                            : entry.status === 'copied'
                              ? 'Copied'
                              : entry.status === 'failed'
                                ? 'Gateway Failed'
                                : 'Queued · Provider Pending'}
                      </span>
                    </div>
                    <p className="text-ink-700">{entry.message}</p>
                    <p className="text-[11px] text-ink-400">
                      {new Date(entry.createdAt).toLocaleString()} · {entry.segments} SMS ({entry.encoding})
                    </p>
                  </div>
                  <a
                    href={buildNativeSmsUrl(entry.phone, entry.message)}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-ink-700 hover:bg-ink-50"
                  >
                    <Smartphone className="size-3.5" aria-hidden="true" />
                    <span>{text('Open SMS', 'SMS খুলুন')}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* TAB 4: Provider-Ready SMS Gateway Settings */}
      {activeTab === 'provider' && (
        <section className="rounded-xl border border-border bg-card p-5 shadow-card space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-ink">
              {text('SMS Provider & Automation Preferences (Provider-Ready)', 'SMS গেটওয়ে ও অটোমেশন সেটিংস')}
            </h3>
            <p className="mt-0.5 text-xs text-ink-500">
              {text(
                'Choose your preferred Bangladesh SMS provider now. API keys and masking credentials are bound securely as Cloudflare Worker secrets — never stored in D1 or the browser.',
                'আপনার পছন্দের বাংলাদেশি SMS প্রোভাইডার নির্বাচন করুন। API কী নিরাপদে Cloudflare Workers-এ যুক্ত করা হয়।',
              )}
            </p>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {SMS_PROVIDER_OPTIONS.map((prov) => {
              const selected = draftConfig.providerId === prov.id;
              return (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => setDraftConfig((prev) => ({ ...prev, providerId: prov.id }))}
                  className={
                    'flex flex-col items-start rounded-xl border p-3 text-left transition-all ' +
                    (selected
                      ? 'border-teal-600 bg-teal-50/70 ring-1 ring-teal-600/30 dark:bg-teal-950/40'
                      : 'border-border bg-background hover:bg-ink-50/60')
                  }
                >
                  <span className="text-xs font-semibold text-ink">{prov.name}</span>
                  <span className="mt-0.5 text-[10.5px] font-medium text-teal-700 dark:text-teal-300">
                    {prov.region} · {prov.maskingSupport}
                  </span>
                  <span className="mt-1 text-[11px] text-ink-500">{prov.note}</span>
                </button>
              );
            })}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Sender ID / Masking Name</span>
              <input
                type="text"
                value={draftConfig.senderId}
                onChange={(e) => setDraftConfig((prev) => ({ ...prev, senderId: e.target.value }))}
                placeholder="e.g. HisabIQ or 88096..."
                maxLength={20}
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Default SMS Language</span>
              <select
                value={draftConfig.defaultLanguage}
                onChange={(e) =>
                  setDraftConfig((prev) => ({ ...prev, defaultLanguage: e.target.value as SmsLanguage }))
                }
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs text-ink focus:border-teal-600 focus:outline-none"
              >
                <option value="bn">বাংলা (Bangla Unicode)</option>
                <option value="en">English (GSM-7)</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Overdue Alert After (Days)</span>
              <input
                type="number"
                min={1}
                max={365}
                value={draftConfig.overdueDays}
                onChange={(e) =>
                  setDraftConfig((prev) => ({
                    ...prev,
                    overdueDays: Math.max(1, Math.min(365, Number(e.target.value) || 15)),
                  }))
                }
                className="h-9 w-full rounded-lg border border-border bg-background px-3 text-xs tabular-nums text-ink focus:border-teal-600 focus:outline-none"
              />
            </label>
          </div>

          <div className="space-y-2 border-t border-border pt-4">
            <p className="text-xs font-semibold text-ink">
              {text('Auto-Alert Triggers (Ready when provider connects)', 'অটো-অ্যালার্ট ট্রিগারসমূহ')}
            </p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {([
                ['customerDue', 'Customer Due Reminder', 'গ্রাহকের বকেয়া স্মরণিকা'],
                ['customerOverdue', 'Customer Overdue Alert', 'মেয়াদোত্তীর্ণ বকেয়া সতর্কতা'],
                ['borrowerDue', 'Borrower Loan Repayment', 'ঋণগ্রহীতার পরিশোধ স্মরণ'],
                ['lenderDue', 'Lender Repayment Notice', 'ঋণদাতার পরিশোধ আপডেট'],
                ['supplierPayment', 'Supplier Payment Notice', 'সরবরাহকারী পরিশোধ বার্তা'],
                ['paymentReceived', 'Payment Received Receipt', 'টাকা প্রাপ্তি SMS রসিদ'],
              ] as const).map(([key, en, bn]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2 text-xs text-ink"
                >
                  <input
                    type="checkbox"
                    checked={draftConfig.autoReminders[key]}
                    onChange={(e) =>
                      setDraftConfig((prev) => ({
                        ...prev,
                        autoReminders: { ...prev.autoReminders, [key]: e.target.checked },
                      }))
                    }
                    className="size-4 accent-teal-600"
                  />
                  <span>{text(en, bn)}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="flex justify-end border-t border-border pt-3">
            <button
              type="button"
              disabled={savingConfig}
              onClick={() => void handleSaveConfig()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-teal-600 px-5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
            >
              <CheckCircle2 className="size-4" aria-hidden="true" />
              <span>{text('Save SMS Configuration', 'SMS কনফিগারেশন সেভ করুন')}</span>
            </button>
          </div>
        </section>
      )}

      {dialogTarget && (
        <SmsReminderDialog
          open={Boolean(dialogTarget)}
          onClose={() => setDialogTarget(null)}
          businessName={shopName}
          businessPhone={shopPhone}
          partyId={dialogTarget.partyId}
          partyName={dialogTarget.name}
          partyPhone={dialogTarget.phone}
          role={dialogTarget.role}
          amount={dialogTarget.amount}
          initialAlertType={dialogTarget.defaultAlertType}
          gatewayConfigured={Boolean(gatewayStatus?.configured)}
          gatewayProvider={gatewayStatus?.provider}
          onRecorded={() => setSmsTick((t) => t + 1)}
        />
      )}
    </div>
  );
}
