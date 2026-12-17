import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock, Copy, MessageSquare, Phone, RotateCcw, Send, Smartphone, X } from 'lucide-react';
import { toast } from 'sonner';
import type { PartyRole } from '../../types/erp';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store';
import {
  dispatchSherErpSmsReminder,
  fetchSherErpSmsBootstrap,
} from '../../integration/shererp-sms-client';
import {
  SMS_ALERT_TYPES,
  appendSmsOutboxEntry,
  buildNativeSmsUrl,
  countSmsSegments,
  formatSmsTaka,
  hydrateSmsReminderState,
  normalizeBdSmsPhone,
  readSmsReminderState,
  renderSmsTemplate,
  resolveAlertTypeForRole,
  type SmsAlertConfig,
  type SmsAlertTypeId,
  type SmsLanguage,
} from '../../notifications/smsReminderEngine';

export interface SmsReminderDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly businessName: string;
  readonly businessPhone?: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly partyPhone?: string | null;
  readonly role?: PartyRole | string;
  readonly amount: number;
  readonly initialAlertType?: SmsAlertTypeId;
  readonly initialLanguage?: SmsLanguage;
  readonly gatewayConfigured?: boolean;
  readonly gatewayProvider?: string;
  readonly onRecorded?: () => void;
}

export function SmsReminderDialog({
  open,
  onClose,
  businessName,
  businessPhone = '',
  partyId,
  partyName,
  partyPhone,
  role = 'Customer',
  amount,
  initialAlertType,
  initialLanguage,
  gatewayConfigured = false,
  gatewayProvider,
  onRecorded,
}: SmsReminderDialogProps) {
  const state = useMemo(() => readSmsReminderState(), [open]);
  const defaultType = initialAlertType ?? resolveAlertTypeForRole(role, amount);
  const defaultLang: SmsLanguage = initialLanguage ?? state.config.defaultLanguage;

  const [alertType, setAlertType] = useState<SmsAlertTypeId>(defaultType);
  const [lang, setLang] = useState<SmsLanguage>(defaultLang);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const [sending, setSending] = useState(false);
  const [liveGateway, setLiveGateway] = useState<{ configured: boolean; provider?: string } | null>(null);
  const editedByUserRef = useRef(false);

  const liveMode = isSherErpLiveModeActive();
  const effectiveGatewayConfigured = gatewayConfigured || Boolean(liveGateway?.configured);
  const effectiveGatewayProvider = gatewayProvider || liveGateway?.provider;
  const todayIso = new Date().toISOString().slice(0, 10);
  const normalizedPhone = normalizeBdSmsPhone(partyPhone);
  const canonicalRole: PartyRole =
    role === 'Borrower' || role === 'Lender' || role === 'Supplier' || role === 'Vendor'
      ? role
      : 'Customer';

  const buildRendered = (
    nextType: SmsAlertTypeId,
    nextLang: SmsLanguage,
    configOverride?: SmsAlertConfig,
  ) => {
    const cfg = configOverride ?? readSmsReminderState().config;
    const pair = cfg.templates[nextType];
    const tpl = nextLang === 'bn' ? pair.bn : pair.en;
    return renderSmsTemplate(tpl, {
      shop: businessName || 'HisabIQ',
      party: partyName,
      amount: Math.abs(amount),
      date: todayIso,
      phone: businessPhone,
    });
  };

  useEffect(() => {
    if (!open) return;
    editedByUserRef.current = false;
    const t = initialAlertType ?? resolveAlertTypeForRole(role, amount);
    const l = initialLanguage ?? state.config.defaultLanguage;
    setAlertType(t);
    setLang(l);
    setMessage(buildRendered(t, l));
    setCopied(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, partyId, partyName, amount, role, initialAlertType, initialLanguage]);

  // Self-hydrate live Shop D1 SMS templates & gateway status when opened directly from Party/Finance views
  useEffect(() => {
    if (!open || !liveMode || gatewayConfigured) return;
    let active = true;
    void fetchSherErpSmsBootstrap().then((res) => {
      if (!active || res.source !== 'live') return;
      if (res.gateway) {
        setLiveGateway({
          configured: Boolean(res.gateway.configured),
          provider: res.gateway.provider,
        });
      }
      if (res.config) {
        const hydrated = hydrateSmsReminderState({ config: res.config });
        if (!editedByUserRef.current) {
          const t = initialAlertType ?? resolveAlertTypeForRole(role, amount);
          const l = initialLanguage ?? hydrated.config.defaultLanguage;
          setLang(l);
          setMessage(buildRendered(t, l, hydrated.config));
        }
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, liveMode, gatewayConfigured]);

  if (!open) return null;

  const stats = countSmsSegments(message);

  const handleTypeChange = (nextType: SmsAlertTypeId) => {
    editedByUserRef.current = false;
    setAlertType(nextType);
    setMessage(buildRendered(nextType, lang));
  };

  const handleLangChange = (nextLang: SmsLanguage) => {
    editedByUserRef.current = false;
    setLang(nextLang);
    setMessage(buildRendered(alertType, nextLang));
  };

  const persistLiveOrLocal = async (
    mode: 'gateway' | 'queue' | 'phone' | 'copy',
    trimmed: string,
    localStatus: 'queued_provider_pending' | 'sent_via_phone' | 'copied',
  ) => {
    const phoneVal = normalizedPhone ?? partyPhone ?? null;
    if (liveMode) {
      const res = await dispatchSherErpSmsReminder({
        mode,
        partyId,
        partyName,
        role: canonicalRole,
        phone: phoneVal,
        alertType,
        language: lang,
        message: trimmed,
      });
      if (res.entry) {
        appendSmsOutboxEntry(res.entry);
      } else if (res.ok) {
        appendSmsOutboxEntry({
          partyId,
          partyName,
          role: canonicalRole,
          phone: phoneVal,
          alertType,
          language: lang,
          message: trimmed,
          status: localStatus,
        });
      }
      return res;
    }
    appendSmsOutboxEntry({
      partyId,
      partyName,
      role: canonicalRole,
      phone: phoneVal,
      alertType,
      language: lang,
      message: trimmed,
      status: localStatus,
    });
    return { ok: true, status: 200, dispatched: false, queued: localStatus === 'queued_provider_pending' };
  };

  const handleSendViaGateway = async () => {
    const trimmed = message.trim();
    if (!trimmed || !normalizedPhone) return;
    setSending(true);
    try {
      const res = await persistLiveOrLocal('gateway', trimmed, 'queued_provider_pending');
      if (!res.ok) {
        toast.error(res.message || (lang === 'bn' ? 'SMS গেটওয়ে থেকে পাঠানো যায়নি' : 'SMS gateway send failed'));
        onRecorded?.();
        return;
      }
      toast.success(
        res.dispatched
          ? (lang === 'bn' ? 'গেটওয়ের মাধ্যমে SMS পাঠানো হয়েছে' : 'SMS sent via gateway')
          : (lang === 'bn' ? 'SMS আউটবক্সে কিউ করা হয়েছে' : 'Queued in SMS Outbox'),
      );
      onRecorded?.();
      onClose();
    } finally {
      setSending(false);
    }
  };

  const handleSendViaPhone = () => {
    const trimmed = message.trim();
    if (!trimmed) return;
    const url = buildNativeSmsUrl(partyPhone, trimmed);
    void persistLiveOrLocal('phone', trimmed, 'sent_via_phone').then(() => {
      onRecorded?.();
    });
    if (typeof window !== 'undefined') {
      window.location.href = url;
    }
    toast.success(lang === 'bn' ? 'ফোনের SMS অ্যাপ খোলা হয়েছে' : 'Opened phone SMS app');
    onRecorded?.();
    onClose();
  };

  const handleQueueForProvider = async () => {
    const trimmed = message.trim();
    if (!trimmed) return;
    setSending(true);
    try {
      await persistLiveOrLocal('queue', trimmed, 'queued_provider_pending');
      toast.success(
        lang === 'bn'
          ? 'SMS আউটবক্সে কিউ করা হয়েছে (প্রোভাইডার যুক্ত হলে পাঠানো যাবে)'
          : 'Queued in SMS Outbox (ready for SMS provider)',
      );
      onRecorded?.();
      onClose();
    } finally {
      setSending(false);
    }
  };

  const handleCopy = async () => {
    const trimmed = message.trim();
    if (!trimmed) return;
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopied(true);
      await persistLiveOrLocal('copy', trimmed, 'copied');
      toast.success(lang === 'bn' ? 'SMS মেসেজ কপি হয়েছে' : 'SMS message copied');
      onRecorded?.();
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error(lang === 'bn' ? 'কপি করা যায়নি' : 'Could not copy message');
    }
  };

  return (
    <div
      data-sms-reminder-dialog=""
      role="dialog"
      aria-modal="true"
      aria-labelledby="sms-reminder-title"
      className="fixed inset-0 z-[92] flex items-center justify-center bg-black/50 p-3 backdrop-blur-[2px] sm:p-5"
    >
      <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-card text-ink shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                <MessageSquare className="size-3" aria-hidden="true" />
                SMS Alert &amp; Reminder
              </span>
              <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[10.5px] font-medium text-ink-600">
                {canonicalRole}
              </span>
            </div>
            <h2 id="sms-reminder-title" className="mt-1.5 truncate text-base font-semibold text-ink">
              {partyName} · ৳{formatSmsTaka(amount)}
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-500">
              <Phone className="size-3 shrink-0" aria-hidden="true" />
              {normalizedPhone ? (
                <span className="tabular-nums">{normalizedPhone}</span>
              ) : (
                <span className="text-amber-700 dark:text-amber-300">
                  No valid BD mobile saved — you can still copy or pick contact on phone.
                </span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close SMS dialog"
            className="rounded-full p-1.5 text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink">Alert type · ধরন</span>
              <select
                value={alertType}
                onChange={(e) => handleTypeChange(e.target.value as SmsAlertTypeId)}
                className="h-9 w-full rounded-lg border border-border bg-background px-2.5 text-xs text-ink focus:border-teal-600 focus:outline-none"
              >
                {SMS_ALERT_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {lang === 'bn' ? t.labelBn : t.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1">
              <span className="block text-xs font-medium text-ink">Message language · ভাষা</span>
              <div className="inline-flex h-9 w-full rounded-lg border border-border bg-ink-50 p-1">
                <button
                  type="button"
                  onClick={() => handleLangChange('bn')}
                  className={
                    'flex-1 rounded-md text-xs font-medium transition-colors ' +
                    (lang === 'bn' ? 'bg-card text-ink shadow-sm' : 'text-ink-500 hover:text-ink')
                  }
                >
                  বাংলা (BN)
                </button>
                <button
                  type="button"
                  onClick={() => handleLangChange('en')}
                  className={
                    'flex-1 rounded-md text-xs font-medium transition-colors ' +
                    (lang === 'en' ? 'bg-card text-ink shadow-sm' : 'text-ink-500 hover:text-ink')
                  }
                >
                  English (EN)
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="sms-reminder-body" className="text-xs font-medium text-ink">
                SMS Text Preview · মেসেজ প্রিভিউ
              </label>
              <button
                type="button"
                onClick={() => {
                  editedByUserRef.current = false;
                  setMessage(buildRendered(alertType, lang));
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:underline dark:text-teal-300"
              >
                <RotateCcw className="size-3" aria-hidden="true" />
                Reset template
              </button>
            </div>
            <textarea
              id="sms-reminder-body"
              rows={4}
              value={message}
              onChange={(e) => {
                editedByUserRef.current = true;
                setMessage(e.target.value);
              }}
              className="w-full rounded-xl border border-border bg-background p-3 text-xs leading-relaxed text-ink focus:border-teal-600 focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-500">
              <span>
                {stats.chars} chars · <strong>{stats.segments} SMS</strong> ({stats.encoding}, {stats.perSegment}/part)
              </span>
              <span className="text-ink-400">
                {effectiveGatewayConfigured
                  ? `Live SMS gateway ready (${effectiveGatewayProvider || 'configured'})`
                  : 'Gateway API not connected yet — Phone SMS & Queue mode active'}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-ink-50/50 px-5 py-3">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
          >
            {copied ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {liveMode && effectiveGatewayConfigured && normalizedPhone && (
              <button
                type="button"
                disabled={sending}
                data-sms-gateway-send-btn=""
                onClick={() => void handleSendViaGateway()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-emerald-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
              >
                <Send className="size-3.5" aria-hidden="true" />
                <span>Send via Gateway</span>
              </button>
            )}
            <button
              type="button"
              disabled={sending}
              onClick={() => void handleQueueForProvider()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-teal-600/40 bg-teal-50/70 px-3.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-100/70 disabled:opacity-50 dark:bg-teal-950/50 dark:text-teal-200"
            >
              <Clock className="size-3.5" aria-hidden="true" />
              <span>Queue for Provider</span>
            </button>
            <button
              type="button"
              onClick={handleSendViaPhone}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-teal-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-teal-700"
            >
              <Smartphone className="size-3.5" aria-hidden="true" />
              <span>Send via Phone SMS</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
