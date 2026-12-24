import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, ExternalLink, RefreshCw, ShieldAlert } from 'lucide-react';
import { adminToast as toast } from '../AdminToast';
import { Badge, Button, Card, EmptyRow, Field, Input, Notice, PageTitle, Panel, Select, SummaryStrip, Textarea, td, th } from '../AdminUi';
import {
  endSupportSession,
  extendSupportSession,
  fetchSaasAuditLog,
  fetchSaasReportsSummary,
  fetchSaasSettings,
  fetchSaasShops,
  fetchSaasSupportRequests,
  fetchSaasSupportSessions,
  formatAdminDateTime,
  formatBdtMinor,
  startHostedSupportVisit,
  startSupportSessionApproved,
  updateSaasSettings,
  type SaasAuditEventItem,
  type SaasReportsSummary,
  type SaasShopListItem,
  type SaasSupportRequestItem,
  type SaasSupportSessionItem,
} from '../adminApi';
import {
  canManageSettings,
  fetchCrmTemplates,
  updateCrmTemplates,
  type CrmOutreachTemplate,
} from '../crmApi';
import { SupportConsentRequestModal, TotpEmergencyOverrideModal } from '../AdminModals';
import { useAdminShell } from '../AdminShell';

export function SupportAccessQueuePage() {
  const { refreshShell } = useAdminShell();
  const [requests, setRequests] = useState<SaasSupportRequestItem[]>([]);
  const [sessions, setSessions] = useState<SaasSupportSessionItem[]>([]);
  const [shops, setShops] = useState<SaasShopListItem[]>([]);
  const [selectedShopId, setSelectedShopId] = useState('');
  const [loading, setLoading] = useState(true);
  const [consentOpen, setConsentOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [reqRes, sessRes, shopRes] = await Promise.all([
        fetchSaasSupportRequests({ limit: 100 }),
        fetchSaasSupportSessions({ limit: 50 }),
        fetchSaasShops({ limit: 100 }),
      ]);
      if (reqRes.ok && reqRes.data) setRequests(reqRes.data.requests || []);
      if (sessRes.ok && sessRes.data) setSessions(sessRes.data.sessions || []);
      if (shopRes.ok && shopRes.data) {
        setShops(shopRes.data.shops || []);
        if (!selectedShopId && shopRes.data.shops[0]) setSelectedShopId(shopRes.data.shops[0].shopId);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedShopId]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedShop = shops.find((s) => s.shopId === selectedShopId) ?? null;

  const onStartApproved = async (r: SaasSupportRequestItem) => {
    const res = await startSupportSessionApproved({ shopId: r.shopId, requestId: r.requestId, reason: r.reason });
    if (!res.ok) return toast.error(res.error || 'Could not start support session');
    toast.success(`Started 10m support session for ${r.businessName || r.shopId}`);
    await Promise.all([load(), refreshShell()]);
  };

  const onExtend = async (sessionId: string, mins: 10 | 15) => {
    const res = await extendSupportSession(sessionId, mins);
    if (!res.ok) return toast.error(res.error || 'Could not extend session');
    toast.success(`Extended support session by +${mins}m.`);
    await load();
  };

  const onEnd = async (sessionId: string) => {
    const res = await endSupportSession(sessionId, 'Ended from Support Queue');
    if (!res.ok) return toast.error(res.error || 'Could not end session');
    toast.success('Support session ended.');
    await Promise.all([load(), refreshShell()]);
  };

  const onOpenErp = async (shopId: string, reason: string) => {
    const res = await startHostedSupportVisit(shopId, reason);
    if (!res.ok) return toast.error(res.error || 'Could not launch /support/erp');
    window.open('/support/erp', '_blank', 'noopener,noreferrer');
  };

  const activeSessions = sessions.filter((s) => s.active);

  return (
    <div className="space-y-4">
      <PageTitle
        title="Support access"
        bn="সাপোর্ট অনুমতি"
        description="Owner-approved 30m consent queue, active 10–60m extendable sessions, and Super Admin 6-digit TOTP Emergency Override."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[220px] flex-1">
            <Field label="Target Business">
              <Select
                value={selectedShopId}
                onChange={setSelectedShopId}
                options={shops.length ? shops.map((s) => ({ value: s.shopId, label: `${s.businessName} (${s.ownerEmail})` })) : [{ value: '', label: 'No shops' }]}
              />
            </Field>
          </div>
          <Button kind="primary" disabled={!selectedShop} onClick={() => setConsentOpen(true)}>
            Request Owner Consent
          </Button>
          <Button kind="danger" disabled={!selectedShop} onClick={() => setOverrideOpen(true)}>
            <ShieldAlert className="size-4" />
            TOTP Emergency Override
          </Button>
        </div>
      </Card>

      {activeSessions.length > 0 && (
        <Card>
          <div className="border-b border-ink-100 px-4 py-3">
            <h2 className="text-[14px] font-semibold text-ink">Active Support Sessions</h2>
          </div>
          <ul className="divide-y divide-ink-100">
            {activeSessions.map((s) => (
              <li key={s.sessionId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Clock className="size-4 text-teal-600" aria-hidden="true" />
                    <Link to={`/saas/tenants/${s.shopId}`} className="font-medium text-ink hover:underline">
                      {s.businessName || s.shopId}
                    </Link>
                    <Badge tone={s.accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE' ? 'danger' : 'teal'}>
                      {s.accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE' ? 'TOTP Override' : 'Owner Approved'}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Expires {formatAdminDateTime(s.expiresAtMs)} · Cap {formatAdminDateTime(s.maxExpiresAtMs)} · {s.reason}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button onClick={() => void onExtend(s.sessionId, 10)}>+10m</Button>
                  <Button onClick={() => void onExtend(s.sessionId, 15)}>+15m</Button>
                  <Button kind="primary" onClick={() => void onOpenErp(s.shopId, s.reason)}>
                    <ExternalLink className="size-3.5" />
                    /support/erp
                  </Button>
                  <Button kind="danger" onClick={() => void onEnd(s.sessionId)}>End</Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <div className="border-b border-ink-100 px-4 py-3">
          <h2 className="text-[14px] font-semibold text-ink">Owner Support Consent Requests</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Business</th>
                <th className={th}>Reason</th>
                <th className={th}>Status</th>
                <th className={th}>Requested</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {requests.length === 0 ? (
                <EmptyRow cols={5} text={loading ? 'Loading support requests…' : 'No support access requests yet.'} />
              ) : (
                requests.map((r) => (
                  <tr key={r.requestId} className="border-b border-ink-100 last:border-0">
                    <td className={td}>
                      <Link to={`/saas/tenants/${r.shopId}`} className="font-medium text-ink hover:text-teal-700 hover:underline">
                        {r.businessName || r.shopId}
                      </Link>
                    </td>
                    <td className={td}>{r.reason}</td>
                    <td className={td}>
                      <Badge tone={r.effectiveStatus === 'APPROVED' ? 'success' : r.effectiveStatus === 'PENDING' ? 'warning' : 'neutral'}>
                        {r.effectiveStatus}
                      </Badge>
                    </td>
                    <td className={`${td} text-xs text-ink-500`}>{formatAdminDateTime(r.requestedAtMs)}</td>
                    <td className={td}>
                      {r.effectiveStatus === 'APPROVED' ? (
                        <Button kind="primary" onClick={() => void onStartApproved(r)}>Start 10m Session</Button>
                      ) : (
                        <span className="text-xs text-ink-500">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {consentOpen && selectedShop && (
        <SupportConsentRequestModal
          shopId={selectedShop.shopId}
          businessName={selectedShop.businessName}
          onClose={() => setConsentOpen(false)}
          onCreated={load}
        />
      )}
      {overrideOpen && selectedShop && (
        <TotpEmergencyOverrideModal
          shopId={selectedShop.shopId}
          businessName={selectedShop.businessName}
          securityFrozen={selectedShop.securityFrozen}
          onClose={() => setOverrideOpen(false)}
          onStarted={load}
        />
      )}
    </div>
  );
}

export function PlatformReportsPage() {
  const [summary, setSummary] = useState<SaasReportsSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSaasReportsSummary();
      if (res.ok && res.data) setSummary(res.data.summary);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <PageTitle
        title="Platform reports"
        bn="রিপোর্ট"
        description="Real-time Control D1 SaaS revenue, subscription mix, frozen shop counts, and SMS credit totals."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />
      <SummaryStrip
        items={[
          { label: 'Total Shops', value: summary?.shopsTotal ?? 0, helper: `${summary?.shopsPlanFrozen ?? 0} plan-frozen · ${summary?.shopsSecurityFrozen ?? 0} security-frozen` },
          { label: 'Estimated MRR', value: formatBdtMinor(summary?.mrrMinor) },
          { label: 'Net Collected Revenue', value: formatBdtMinor(summary?.netRevenueMinor), helper: `Approved ${formatBdtMinor(summary?.revenueApprovedMinor)} − Refunds ${formatBdtMinor(summary?.refundsCompletedMinor)}`, tone: 'success' },
          { label: 'Pending Verification', value: formatBdtMinor(summary?.pendingPaymentsMinor), helper: `${summary?.pendingPaymentsCount ?? 0} proof(s)` },
        ]}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Subscriptions by Status">
          <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            {Object.entries(summary?.subscriptionsByStatus || {}).map(([st, count]) => (
              <div key={st} className="rounded-lg border border-ink-100 p-3">
                <dt className="text-xs text-ink-500">{st}</dt>
                <dd className="mt-1 text-lg font-semibold text-ink">{count}</dd>
              </div>
            ))}
          </dl>
        </Panel>
        <Panel title="SMS Credits Totals">
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <div className="rounded-lg border border-ink-100 p-3">
              <dt className="text-xs text-ink-500">Issued</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">{summary?.smsCreditsIssued ?? 0}</dd>
            </div>
            <div className="rounded-lg border border-ink-100 p-3">
              <dt className="text-xs text-ink-500">Used</dt>
              <dd className="mt-1 text-lg font-semibold text-ink">{summary?.smsCreditsUsed ?? 0}</dd>
            </div>
            <div className="rounded-lg border border-ink-100 p-3">
              <dt className="text-xs text-ink-500">Outstanding</dt>
              <dd className="mt-1 text-lg font-semibold text-teal-700">{summary?.smsCreditsOutstanding ?? 0}</dd>
            </div>
          </dl>
        </Panel>
      </div>
    </div>
  );
}

export function AuditLogPage() {
  const [events, setEvents] = useState<SaasAuditEventItem[]>([]);
  const [actorType, setActorType] = useState('ALL');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSaasAuditLog({
        actorType: actorType === 'ALL' ? undefined : actorType,
        limit: 100,
      });
      if (res.ok && res.data) setEvents(res.data.events || []);
    } finally {
      setLoading(false);
    }
  }, [actorType]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <PageTitle
        title="Audit log"
        bn="অডিট"
        description="Immutable Control D1 audit stream (payments, subscriptions, refunds, SMS adjustments, TOTP overrides)."
        actions={
          <div className="flex items-center gap-2">
            <div className="w-[140px]">
              <Select label="Actor type" value={actorType} onChange={setActorType} options={['ALL', 'ADMIN', 'OWNER', 'SYSTEM']} />
            </div>
            <Button onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        }
      />
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Timestamp</th>
                <th className={th}>Actor</th>
                <th className={th}>Action</th>
                <th className={th}>Target</th>
                <th className={th}>Details</th>
              </tr>
            </thead>
            <tbody>
              {events.length === 0 ? (
                <EmptyRow cols={5} text={loading ? 'Loading audit log…' : 'No audit events recorded yet.'} />
              ) : (
                events.map((ev) => (
                  <tr key={ev.id} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(ev.createdAtMs)}</td>
                    <td className={td}>
                      <Badge tone="neutral">{ev.actorType}</Badge>{' '}
                      <span className="text-xs text-ink-600">{ev.actorId}</span>
                    </td>
                    <td className={`${td} font-mono text-xs font-medium`}>{ev.action}</td>
                    <td className={`${td} text-xs text-ink-600`}>{ev.targetType}</td>
                    <td className={`${td} max-w-[260px] truncate font-mono text-[11px] text-ink-500`}>
                      {JSON.stringify(ev.details)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

export function PlatformSettingsPage() {
  const { session } = useAdminShell();
  const canEditSettings = canManageSettings(session);
  const [trialDays, setTrialDays] = useState('14');
  const [graceDays, setGraceDays] = useState('7');
  const [bkashNumber, setBkashNumber] = useState('');
  const [nagadNumber, setNagadNumber] = useState('');
  const [rocketNumber, setRocketNumber] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<CrmOutreachTemplate[]>([]);
  const [savingTemplates, setSavingTemplates] = useState(false);

  const load = useCallback(async () => {
    const [res, tplRes] = await Promise.all([fetchSaasSettings(), fetchCrmTemplates()]);
    if (res.ok && res.data) {
      const s = res.data.settings || {};
      if (s.default_trial_days != null) setTrialDays(String(s.default_trial_days));
      if (s.default_grace_days != null) setGraceDays(String(s.default_grace_days));
      const channels = (s.payment_channels || {}) as Record<string, { number?: string }>;
      setBkashNumber(channels.bkash?.number || '');
      setNagadNumber(channels.nagad?.number || '');
      setRocketNumber(channels.rocket?.number || '');
      const contact = (s.support_contact || {}) as Record<string, string>;
      setWhatsapp(contact.whatsapp || '');
      setPhone(contact.phone || '');
    }
    if (tplRes.ok && tplRes.data) {
      setTemplates(tplRes.data.templates || []);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateTemplateField = (
    idx: number,
    field: keyof CrmOutreachTemplate,
    value: string,
  ) => {
    setTemplates((prev) =>
      prev.map((tpl, i) => (i === idx ? { ...tpl, [field]: value } : tpl)),
    );
  };

  const onSaveTemplates = async () => {
    if (templates.length === 0) return;
    setSavingTemplates(true);
    try {
      const res = await updateCrmTemplates(templates);
      if (!res.ok) return toast.error(res.error || 'Could not save CRM templates');
      if (res.data?.templates) setTemplates(res.data.templates);
      toast.success('CRM outreach templates saved to Control D1.');
    } finally {
      setSavingTemplates(false);
    }
  };

  const onSave = async () => {
    setBusy(true);
    try {
      const res = await updateSaasSettings({
        default_trial_days: Number(trialDays),
        default_grace_days: Number(graceDays),
        payment_channels: {
          bkash: { enabled: Boolean(bkashNumber.trim()), number: bkashNumber.trim(), accountType: 'Personal' },
          nagad: { enabled: Boolean(nagadNumber.trim()), number: nagadNumber.trim(), accountType: 'Personal' },
          rocket: { enabled: Boolean(rocketNumber.trim()), number: rocketNumber.trim(), accountType: 'Personal' },
          bank: { enabled: false, bankName: '', accountName: '', accountNumber: '', branch: '' },
        },
        support_contact: {
          phone: phone.trim(),
          whatsapp: whatsapp.trim(),
          email: '',
          hours: '10:00-22:00 BST',
        },
      });
      if (!res.ok) return toast.error(res.error || 'Could not save settings');
      toast.success('Platform SaaS settings saved to Control D1.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <PageTitle
        title="Platform settings"
        bn="প্ল্যাটফর্ম সেটিংস"
        description="Configure manual payment channel instructions, default signup trial days, grace window, and owner support contact."
        actions={
          <Button kind="primary" disabled={busy} onClick={() => void onSave()}>
            {busy ? 'Saving…' : 'Save Settings'}
          </Button>
        }
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Trial & Grace Policy">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Default Trial Days (1–90)">
              <Input type="number" min={1} value={trialDays} onChange={setTrialDays} />
            </Field>
            <Field label="Default Grace Days (0–60)">
              <Input type="number" min={0} value={graceDays} onChange={setGraceDays} />
            </Field>
          </div>
        </Panel>
        <Panel title="Owner Support Contact">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Support Phone"><Input value={phone} onChange={setPhone} placeholder="+8801XXXXXXXXX" /></Field>
            <Field label="WhatsApp Number"><Input value={whatsapp} onChange={setWhatsapp} placeholder="+8801XXXXXXXXX" /></Field>
          </div>
        </Panel>
      </div>
      <Panel title="Manual Payment Channels (Shown in Owner Tenant Portal)">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="bKash Number"><Input value={bkashNumber} onChange={setBkashNumber} placeholder="017XXXXXXXX" /></Field>
          <Field label="Nagad Number"><Input value={nagadNumber} onChange={setNagadNumber} placeholder="018XXXXXXXX" /></Field>
          <Field label="Rocket Number"><Input value={rocketNumber} onChange={setRocketNumber} placeholder="019XXXXXXXX" /></Field>
        </div>
      </Panel>

      <div data-crm-templates-editor="">
        <Panel
          title="CRM Outreach Templates (Bangla & English)"
          subtitle="Used by 1-click WhatsApp & SMS outreach in CRM / Leads. Placeholders: {{ownerName}}, {{shopName}}."
          actions={
            canEditSettings ? (
              <Button
                kind="primary"
                disabled={savingTemplates || templates.length === 0}
                onClick={() => void onSaveTemplates()}
              >
                {savingTemplates ? 'Saving…' : 'Save Outreach Templates'}
              </Button>
            ) : (
              <Badge tone="neutral">Read-only</Badge>
            )
          }
        >
          {templates.length === 0 ? (
            <p className="text-xs text-ink-500">No CRM outreach templates loaded yet.</p>
          ) : (
            <div className="space-y-4">
              {templates.map((tpl, idx) => (
                <div key={tpl.id} className="space-y-2.5 rounded-lg border border-ink-100 bg-ink-50/30 p-3">
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <Field label="Title (EN)">
                      <Input
                        value={tpl.title}
                        onChange={(v) => updateTemplateField(idx, 'title', v)}
                        disabled={!canEditSettings}
                      />
                    </Field>
                    <Field label="Title (বাংলা)">
                      <Input
                        value={tpl.titleBn}
                        onChange={(v) => updateTemplateField(idx, 'titleBn', v)}
                        disabled={!canEditSettings}
                      />
                    </Field>
                    <Field label="Channel">
                      <Select
                        value={tpl.channel}
                        onChange={(v) => updateTemplateField(idx, 'channel', v)}
                        disabled={!canEditSettings}
                        options={['BOTH', 'WHATSAPP', 'SMS']}
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                    <Field label="Bangla Message (বাংলা)">
                      <Textarea
                        value={tpl.bodyBn}
                        onChange={(v) => updateTemplateField(idx, 'bodyBn', v)}
                      />
                    </Field>
                    <Field label="English Message">
                      <Textarea
                        value={tpl.bodyEn}
                        onChange={(v) => updateTemplateField(idx, 'bodyEn', v)}
                      />
                    </Field>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

export function ComingSoonPage({
  title,
  bn,
  wave,
  issue,
  summary,
}: {
  title: string;
  bn: string;
  wave: 'M14-W6' | 'M14-W7';
  issue: string;
  summary: string;
}) {
  return (
    <div className="space-y-4">
      <PageTitle title={title} bn={bn} description={summary} />
      <Card className="p-6">
        <div className="max-w-xl space-y-3">
          <Badge tone="info">Coming in {wave} ({issue})</Badge>
          <h2 className="text-base font-semibold text-ink">{title} is scheduled for {wave}</h2>
          <Notice>
            Zero mock or placeholder seed data is rendered in the live Control Center. This module will connect to live
            Control D1 tables once {wave} ({issue}) lands.
          </Notice>
          <Link to="/saas/home" className="inline-block text-xs font-medium text-teal-700 hover:underline">
            ← Return to My work
          </Link>
        </div>
      </Card>
    </div>
  );
}
