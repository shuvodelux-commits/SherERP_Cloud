/**
 * M15-W2: Dedicated CRM / Leads Pipeline Page (`/saas/crm`, Issue #1196).
 *
 * Features:
 * - KPI Summary Strip (Total, Demo Active, Trial Active, Due Follow-ups, Converted Paid).
 * - Stage, Source (ALL/DEMO/TRIAL/MANUAL), Follow-up filters + Search + Sync Demo/Trial + Add Manual Lead.
 * - Lead Slide-Over Drawer with editable Owner Name, WhatsApp, District, Target Plan, Stage,
 *   Next Follow-up Date, Notes, 1-click Call/WhatsApp/SMS with editable Bangla/English template picker,
 *   auto-focused inline Log Activity box, immutable Activity Timeline, and link to Shop Detail.
 * - RBAC gating: `SUPER_ADMIN`, `OPS_ADMIN`, `SUPPORT_AGENT` get write actions;
 *   `BILLING_ADMIN` & `READ_ONLY_AUDITOR` get read-only view.
 * - Strict CSP: zero inline `style={{...}}`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import {
  Ban,
  CalendarClock,
  ExternalLink,
  KeyRound,
  LogOut,
  MessageCircle,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { adminToast as toast } from '../AdminToast';
import {
  Badge,
  Button,
  Card,
  EmptyRow,
  Field,
  Input,
  Modal,
  PageTitle,
  SearchBox,
  Select,
  SummaryStrip,
  Tabs,
  Textarea,
  td,
  th,
  type StatusTone,
} from '../AdminUi';
import {
  DEMO_CATEGORY_OPTIONS,
  applyDemoAccountControl,
  canControlDemoAccounts,
  fetchDemoAccounts,
  formatAdminDate,
  formatAdminDateTime,
  type DemoAccountControlAction,
  type DemoAccountDto,
} from '../adminApi';
import { useAdminShell } from '../AdminShell';
import {
  CRM_OUTCOMES,
  CRM_STAGES,
  CRM_STAGE_META,
  buildOutreachUrls,
  canManageCrm,
  createCrmActivity,
  createCrmLead,
  fetchCrmLeadDetail,
  fetchCrmLeads,
  renderOutreachTemplate,
  syncCrmLeads,
  updateCrmLead,
  type CrmActivityItem,
  type CrmActivityOutcome,
  type CrmLeadCounts,
  type CrmLeadItem,
  type CrmLeadStage,
  type CrmOutreachTemplate,
} from '../crmApi';

const DEFAULT_COUNTS: CrmLeadCounts = {
  total: 0,
  newLead: 0,
  contacted: 0,
  demoActive: 0,
  trialActive: 0,
  followUp: 0,
  negotiating: 0,
  convertedPaid: 0,
  lost: 0,
  dueFollowups: 0,
};

function stageTone(stage: CrmLeadStage): StatusTone {
  switch (stage) {
    case 'CONVERTED_PAID':
      return 'success';
    case 'TRIAL_ACTIVE':
    case 'DEMO_ACTIVE':
      return 'teal';
    case 'FOLLOW_UP':
    case 'NEGOTIATING':
      return 'warning';
    case 'CONTACTED':
      return 'info';
    case 'LOST':
      return 'danger';
    default:
      return 'neutral';
  }
}

function toDateInputValue(ms: number | null): string {
  if (!ms) return '';
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fromDateInputValue(val: string): number | null {
  if (!val.trim()) return null;
  const parsed = Date.parse(`${val.trim()}T10:00:00+06:00`);
  return Number.isFinite(parsed) ? parsed : null;
}

export function CrmLeadsPage() {
  const { session, refreshShell } = useAdminShell();
  const location = useLocation();
  const canEdit = canManageCrm(session);
  const canControlDemo = canControlDemoAccounts(session);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [demoDbConnected, setDemoDbConnected] = useState(true);
  const [counts, setCounts] = useState<CrmLeadCounts>(DEFAULT_COUNTS);
  const [leads, setLeads] = useState<CrmLeadItem[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'DEMO' | 'TRIAL' | 'MANUAL'>('ALL');
  const [followupFilter, setFollowupFilter] = useState<'ALL' | 'DUE_TODAY' | 'OVERDUE' | 'UPCOMING' | 'NONE'>('ALL');

  // Add Manual Lead modal
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [newShopName, setNewShopName] = useState('');
  const [newOwnerName, setNewOwnerName] = useState('');
  const [newMobile, setNewMobile] = useState('');
  const [newWhatsapp, setNewWhatsapp] = useState('');
  const [newGmail, setNewGmail] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [newDistrict, setNewDistrict] = useState('');
  const [newTargetPlan, setNewTargetPlan] = useState('PRO');
  const [newNotes, setNewNotes] = useState('');

  // Slide-Over Lead Drawer
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [activeLead, setActiveLead] = useState<CrmLeadItem | null>(null);
  const [activities, setActivities] = useState<CrmActivityItem[]>([]);
  const [templates, setTemplates] = useState<CrmOutreachTemplate[]>([]);

  // M17 Direct Demo Account Controls inside CRM Lead Drawer
  const [demoAccount, setDemoAccount] = useState<DemoAccountDto | null>(null);
  const [demoCtrlBusy, setDemoCtrlBusy] = useState(false);
  const [demoCtrlPrompt, setDemoCtrlPrompt] = useState<DemoAccountControlAction | null>(null);
  const [demoCtrlReason, setDemoCtrlReason] = useState('');
  const [demoCtrlCategory, setDemoCtrlCategory] = useState('hardware');

  // Editable Lead form in Drawer
  const [editOwnerName, setEditOwnerName] = useState('');
  const [editWhatsapp, setEditWhatsapp] = useState('');
  const [editDistrict, setEditDistrict] = useState('');
  const [editTargetPlan, setEditTargetPlan] = useState('');
  const [editStage, setEditStage] = useState<CrmLeadStage>('NEW_LEAD');
  const [editFollowupDate, setEditFollowupDate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingLead, setSavingLead] = useState(false);

  // Outreach template + inline Activity Log
  const [templateLang, setTemplateLang] = useState<'bn' | 'en'>('bn');
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [outreachText, setOutreachText] = useState('');
  const [actChannel, setActChannel] = useState<'CALL' | 'WHATSAPP' | 'SMS' | 'NOTE'>('WHATSAPP');
  const [actOutcome, setActOutcome] = useState<CrmActivityOutcome>('INTERESTED');
  const [actNote, setActNote] = useState('');
  const [actNextFollowup, setActNextFollowup] = useState('');
  const [actNewStage, setActNewStage] = useState('');
  const [loggingAct, setLoggingAct] = useState(false);
  const activityNoteRef = useRef<HTMLTextAreaElement>(null);

  const loadLeads = useCallback(
    async (skipAutoSync = false) => {
      setLoading(true);
      try {
        const res = await fetchCrmLeads({
          search: search.trim() || undefined,
          stage: stageFilter === 'ALL' ? undefined : stageFilter,
          source: sourceFilter,
          followupFilter,
          limit: 120,
          skipAutoSync,
        });
        if (res.ok && res.data) {
          setLeads(res.data.leads || []);
          setCounts(res.data.counts || DEFAULT_COUNTS);
          setDemoDbConnected(res.data.demoDbConnected !== false);
        }
      } finally {
        setLoading(false);
      }
    },
    [search, stageFilter, sourceFilter, followupFilter],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadLeads(true), 120);
    return () => window.clearTimeout(timer);
  }, [loadLeads]);

  const hydrateDrawer = useCallback((lead: CrmLeadItem, tpls: readonly CrmOutreachTemplate[]) => {
    setActiveLead(lead);
    setEditOwnerName(lead.ownerName || '');
    setEditWhatsapp(lead.whatsappNumber || lead.mobileKey || '');
    setEditDistrict(lead.district || '');
    setEditTargetPlan(lead.targetPlan || '');
    setEditStage(lead.stage);
    setEditFollowupDate(toDateInputValue(lead.nextFollowupAtMs));
    setEditNotes(lead.notesSummary || '');

    const firstTpl = tpls[0];
    if (firstTpl) {
      setSelectedTemplateId(firstTpl.id);
      const rawBody = templateLang === 'bn' ? firstTpl.bodyBn : firstTpl.bodyEn;
      setOutreachText(renderOutreachTemplate(rawBody, { ownerName: lead.ownerName, shopName: lead.shopName }));
    } else {
      setOutreachText(`Assalamu Alaikum ${lead.ownerName || ''}, HisabIQ team checking in for ${lead.shopName}.`);
    }
  }, [templateLang]);

  const loadDemoStatusForLead = useCallback(async (lead: CrmLeadItem) => {
    if (!lead.gmail || !lead.sourcesSeen.includes('DEMO')) {
      setDemoAccount(null);
      return;
    }
    const res = await fetchDemoAccounts({ search: lead.gmail, limit: 10 });
    if (res.ok && res.data && Array.isArray(res.data.accounts)) {
      const target = lead.gmail.trim().toLowerCase();
      const match =
        res.data.accounts.find(
          (a) => a.canonicalGmail.toLowerCase() === target || a.gmail.toLowerCase() === target,
        ) ?? null;
      setDemoAccount(match);
      if (match?.lockedCategory) setDemoCtrlCategory(match.lockedCategory);
    } else {
      setDemoAccount(null);
    }
  }, []);

  const openLeadDrawer = useCallback(
    async (leadId: string) => {
      setSelectedLeadId(leadId);
      setDrawerLoading(true);
      setDemoAccount(null);
      setDemoCtrlPrompt(null);
      setDemoCtrlReason('');
      try {
        const res = await fetchCrmLeadDetail(leadId);
        if (!res.ok || !res.data) {
          toast.error(res.error || 'Could not load lead details');
          setSelectedLeadId(null);
          return;
        }
        setActivities(res.data.activities || []);
        setTemplates(res.data.templates || []);
        hydrateDrawer(res.data.lead, res.data.templates || []);
        void loadDemoStatusForLead(res.data.lead);
      } finally {
        setDrawerLoading(false);
      }
    },
    [hydrateDrawer, loadDemoStatusForLead],
  );

  const runDemoQuickAction = async (
    action: DemoAccountControlAction,
    opts: { reason?: string; newCategory?: string } = {},
  ) => {
    if (!activeLead?.gmail) return;
    setDemoCtrlBusy(true);
    try {
      const res = await applyDemoAccountControl({
        canonicalGmail: demoAccount?.canonicalGmail || activeLead.gmail,
        mobileKey: demoAccount?.mobileKey || activeLead.mobileKey || undefined,
        action,
        reason: opts.reason || `CRM quick action: ${action}`,
        ...(opts.newCategory ? { newCategory: opts.newCategory } : {}),
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Demo account control failed.');
        return;
      }
      setDemoAccount(res.data.account);
      setDemoCtrlPrompt(null);
      setDemoCtrlReason('');
      toast.success(`Demo account updated (${action.replace(/_/g, ' ')}).`);
    } finally {
      setDemoCtrlBusy(false);
    }
  };

  // Support navigation from NotificationBell or ShopContactCrmCard (`state.openLeadId`)
  useEffect(() => {
    const navState = location.state as { readonly openLeadId?: string } | null;
    if (navState?.openLeadId) {
      void openLeadDrawer(navState.openLeadId);
    }
  }, [location.state, openLeadDrawer]);

  // Escape closes slide-over drawer
  useEffect(() => {
    if (!selectedLeadId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedLeadId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedLeadId]);

  const onSyncSources = async () => {
    setSyncing(true);
    try {
      const res = await syncCrmLeads();
      if (!res.ok || !res.data) {
        toast.error(res.error || 'CRM sync failed');
        return;
      }
      toast.success(
        `Synced ${res.data.syncedDemoCount} demo & ${res.data.syncedTrialCount} trial records (+${res.data.createdLeads} new, ${res.data.mergedLeads} merged).`,
      );
      await Promise.all([loadLeads(true), refreshShell()]);
    } finally {
      setSyncing(false);
    }
  };

  const onCreateManualLead = async () => {
    if (newShopName.trim().length < 2 || !newMobile.trim()) {
      toast.error('Business name and BD mobile (01XXXXXXXXX) are required.');
      return;
    }
    setAddBusy(true);
    try {
      const res = await createCrmLead({
        shopName: newShopName.trim(),
        ownerName: newOwnerName.trim() || undefined,
        mobile: newMobile.trim(),
        whatsappNumber: newWhatsapp.trim() || undefined,
        gmail: newGmail.trim() || undefined,
        businessCategory: newCategory.trim() || undefined,
        district: newDistrict.trim() || undefined,
        targetPlan: newTargetPlan || undefined,
        notesSummary: newNotes.trim() || undefined,
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Could not create lead');
        return;
      }
      toast.success(`Added manual lead: ${res.data.lead.shopName}`);
      setAddOpen(false);
      setNewShopName('');
      setNewOwnerName('');
      setNewMobile('');
      setNewWhatsapp('');
      setNewGmail('');
      setNewCategory('');
      setNewDistrict('');
      setNewNotes('');
      await loadLeads(true);
    } finally {
      setAddBusy(false);
    }
  };

  const onSaveLeadChanges = async () => {
    if (!activeLead) return;
    setSavingLead(true);
    try {
      const res = await updateCrmLead({
        leadId: activeLead.leadId,
        ownerName: editOwnerName.trim(),
        whatsappNumber: editWhatsapp.trim(),
        district: editDistrict.trim(),
        targetPlan: editTargetPlan.trim(),
        stage: editStage,
        nextFollowupAtMs: fromDateInputValue(editFollowupDate),
        notesSummary: editNotes.trim(),
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Could not save lead');
        return;
      }
      setActiveLead(res.data.lead);
      toast.success(`Updated ${res.data.lead.shopName}`);
      await Promise.all([loadLeads(true), openLeadDrawer(res.data.lead.leadId)]);
    } finally {
      setSavingLead(false);
    }
  };

  const onPickTemplate = (tplId: string, lang: 'bn' | 'en') => {
    setSelectedTemplateId(tplId);
    setTemplateLang(lang);
    const tpl = templates.find((t) => t.id === tplId);
    if (tpl && activeLead) {
      const body = lang === 'bn' ? tpl.bodyBn : tpl.bodyEn;
      setOutreachText(renderOutreachTemplate(body, { ownerName: editOwnerName || activeLead.ownerName, shopName: activeLead.shopName }));
    }
  };

  const onOutreachClick = (channel: 'CALL' | 'WHATSAPP' | 'SMS') => {
    if (!canEdit) return;
    setActChannel(channel);
    setActOutcome(channel === 'CALL' ? 'ANSWERED' : 'SENT');
    window.setTimeout(() => activityNoteRef.current?.focus(), 40);
  };

  const onLogActivity = async () => {
    if (!activeLead) return;
    setLoggingAct(true);
    try {
      const res = await createCrmActivity({
        leadId: activeLead.leadId,
        channel: actChannel,
        outcome: actOutcome,
        messagePreview: actChannel === 'WHATSAPP' || actChannel === 'SMS' ? outreachText.slice(0, 500) : '',
        note: actNote.trim() || `${actChannel} logged from CRM drawer`,
        nextFollowupAtMs: fromDateInputValue(actNextFollowup),
        ...(actNewStage ? { newStage: actNewStage as CrmLeadStage } : {}),
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Could not log activity');
        return;
      }
      setActiveLead(res.data.lead);
      setActivities((prev) => [res.data!.activity, ...prev]);
      setActNote('');
      setActNextFollowup('');
      setActNewStage('');
      toast.success('Activity logged to immutable timeline.');
      await Promise.all([loadLeads(true), refreshShell()]);
    } finally {
      setLoggingAct(false);
    }
  };

  const outreachUrls = activeLead
    ? buildOutreachUrls({
        mobile: activeLead.mobileKey,
        whatsappNumber: editWhatsapp || activeLead.whatsappNumber || activeLead.mobileKey,
        message: outreachText,
      })
    : { callHref: null, whatsappHref: null, smsHref: null };

  return (
    <div className="space-y-4" data-crm-leads-page="">
      <PageTitle
        title="CRM / Leads"
        bn="লিড ও সিআরএম পাইপলাইন"
        description={`Auto-collected Demo & Trial leads with canonical Gmail/BD mobile merge, 1-click outreach, and immutable activity timeline.${
          demoDbConnected ? '' : ' (DEMO_DB unbound — showing Trial & Manual leads)'
        }`}
        actions={
          <>
            {canEdit && (
              <Button disabled={syncing} onClick={() => void onSyncSources()}>
                <RefreshCw className={`size-4 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                {syncing ? 'Syncing…' : 'Sync Demo/Trial'}
              </Button>
            )}
            {canEdit && (
              <Button kind="primary" onClick={() => setAddOpen(true)}>
                <Plus className="size-4" aria-hidden="true" />
                Add Manual Lead
              </Button>
            )}
          </>
        }
      />

      <SummaryStrip
        items={[
          { label: 'Total Leads', value: counts.total, helper: `${counts.newLead} new · ${counts.contacted} contacted` },
          { label: 'Demo Active', value: counts.demoActive, helper: demoDbConnected ? 'DEMO_DB live' : 'DEMO_DB offline' },
          { label: 'Trial Active', value: counts.trialActive, helper: `${counts.negotiating} negotiating` },
          {
            label: 'Due Follow-ups / Paid',
            value: `${counts.dueFollowups} / ${counts.convertedPaid}`,
            tone: counts.dueFollowups > 0 ? 'warning' : 'success',
            helper: `${counts.lost} lost`,
          },
        ]}
      />

      <Card>
        <Tabs
          label="CRM stage filter"
          value={stageFilter}
          onChange={setStageFilter}
          items={[
            { id: 'ALL', label: 'All', count: counts.total },
            { id: 'NEW_LEAD', label: 'New', count: counts.newLead },
            { id: 'DEMO_ACTIVE', label: 'Demo', count: counts.demoActive },
            { id: 'TRIAL_ACTIVE', label: 'Trial', count: counts.trialActive },
            { id: 'FOLLOW_UP', label: 'Follow-Up', count: counts.followUp },
            { id: 'NEGOTIATING', label: 'Negotiating', count: counts.negotiating },
            { id: 'CONVERTED_PAID', label: 'Paid', count: counts.convertedPaid },
            { id: 'LOST', label: 'Lost', count: counts.lost },
          ]}
        />

        <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
          <SearchBox value={search} onChange={setSearch} placeholder="Search business, owner, phone, Gmail, district" />
          <div className="w-full sm:w-40">
            <Select
              label="Source"
              value={sourceFilter}
              onChange={(v) => setSourceFilter(v as 'ALL' | 'DEMO' | 'TRIAL' | 'MANUAL')}
              options={[
                { value: 'ALL', label: 'All sources' },
                { value: 'DEMO', label: 'Demo' },
                { value: 'TRIAL', label: 'Trial' },
                { value: 'MANUAL', label: 'Manual' },
              ]}
            />
          </div>
          <div className="w-full sm:w-44">
            <Select
              label="Follow-up"
              value={followupFilter}
              onChange={(v) => setFollowupFilter(v as 'ALL' | 'DUE_TODAY' | 'OVERDUE' | 'UPCOMING' | 'NONE')}
              options={[
                { value: 'ALL', label: 'All follow-ups' },
                { value: 'OVERDUE', label: 'Overdue' },
                { value: 'DUE_TODAY', label: 'Due today' },
                { value: 'UPCOMING', label: 'Upcoming' },
                { value: 'NONE', label: 'No follow-up' },
              ]}
            />
          </div>
        </div>

        {/* Desktop Table */}
        <div className="hidden overflow-x-auto lg:block">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Business &amp; Owner</th>
                <th className={th}>Contact</th>
                <th className={th}>Sources</th>
                <th className={th}>Stage</th>
                <th className={th}>Follow-Up</th>
                <th className={th}>Activity</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                [0, 1, 2].map((i) => (
                  <tr key={i} className="border-b border-ink-100">
                    <td colSpan={7} className="px-4 py-3">
                      <div className="h-4 animate-pulse rounded bg-ink-50" />
                    </td>
                  </tr>
                ))
              ) : leads.length === 0 ? (
                <EmptyRow cols={7} text="No CRM leads match this filter yet." />
              ) : (
                leads.map((lead) => (
                  <tr
                    key={lead.leadId}
                    onClick={() => void openLeadDrawer(lead.leadId)}
                    className="cursor-pointer border-b border-ink-100 last:border-0 hover:bg-ink-50/60"
                  >
                    <td className={td}>
                      <p className="font-medium text-ink">{lead.shopName}</p>
                      <p className="text-[11px] text-ink-500">
                        {lead.ownerName || '—'} {lead.district ? `· ${lead.district}` : ''}
                      </p>
                    </td>
                    <td className={td}>
                      <p className="font-mono text-xs text-ink">{lead.mobileKey || '—'}</p>
                      <p className="max-w-[200px] truncate text-[11px] text-ink-500">{lead.gmail || '—'}</p>
                    </td>
                    <td className={td}>
                      <div className="flex flex-wrap gap-1">
                        {lead.sourcesSeen.map((src) => (
                          <Badge key={src} tone={src === 'TRIAL' ? 'info' : src === 'DEMO' ? 'teal' : 'neutral'}>
                            {src}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className={td}>
                      <Badge tone={stageTone(lead.stage)} dot>
                        {CRM_STAGE_META[lead.stage]?.label ?? lead.stage}
                      </Badge>
                    </td>
                    <td className={`${td} whitespace-nowrap text-xs text-ink-600`}>
                      {lead.nextFollowupAtMs ? formatAdminDate(lead.nextFollowupAtMs) : '—'}
                    </td>
                    <td className={`${td} text-xs text-ink-500`}>
                      {lead.activityCount} log{lead.activityCount === 1 ? '' : 's'}
                      {lead.lastContactChannel && <span className="block text-[11px]">{lead.lastContactChannel}</span>}
                    </td>
                    <td className={td} onClick={(e) => e.stopPropagation()}>
                      <Button onClick={() => void openLeadDrawer(lead.leadId)} className="h-8 px-2.5 text-xs">
                        Open
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile / Tablet Card List */}
        <ul className="divide-y divide-ink-100 lg:hidden">
          {loading ? (
            <li className="p-4">
              <div className="h-12 animate-pulse rounded bg-ink-50" />
            </li>
          ) : leads.length === 0 ? (
            <li className="p-6 text-center text-[13px] text-ink-500">No CRM leads match this filter.</li>
          ) : (
            leads.map((lead) => (
              <li key={lead.leadId}>
                <button
                  type="button"
                  onClick={() => void openLeadDrawer(lead.leadId)}
                  className="flex w-full items-start justify-between gap-2 px-4 py-3 text-left hover:bg-ink-50/60"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-ink">{lead.shopName}</p>
                    <p className="truncate text-[11px] text-ink-500">
                      {lead.ownerName || 'Owner'} · {lead.mobileKey || lead.gmail || '—'}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      {lead.sourcesSeen.map((src) => (
                        <Badge key={src} tone={src === 'TRIAL' ? 'info' : 'teal'}>
                          {src}
                        </Badge>
                      ))}
                      {lead.nextFollowupAtMs && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-warning">
                          <CalendarClock className="size-3" aria-hidden="true" />
                          {formatAdminDate(lead.nextFollowupAtMs)}
                        </span>
                      )}
                    </div>
                  </div>
                  <Badge tone={stageTone(lead.stage)} dot>
                    {CRM_STAGE_META[lead.stage]?.label ?? lead.stage}
                  </Badge>
                </button>
              </li>
            ))
          )}
        </ul>
      </Card>

      {/* Add Manual Lead Modal */}
      {addOpen && canEdit && (
        <Modal
          title="Add Manual CRM Lead"
          onClose={() => setAddOpen(false)}
          footer={
            <>
              <Button onClick={() => setAddOpen(false)}>Cancel</Button>
              <Button kind="primary" disabled={addBusy} onClick={() => void onCreateManualLead()}>
                {addBusy ? 'Saving…' : 'Save Lead'}
              </Button>
            </>
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Business Name *">
              <Input value={newShopName} onChange={setNewShopName} placeholder="e.g. Dhaka Sanitary House" />
            </Field>
            <Field label="Owner Name">
              <Input value={newOwnerName} onChange={setNewOwnerName} placeholder="e.g. Abdul Karim" />
            </Field>
            <Field label="BD Mobile *">
              <Input value={newMobile} onChange={setNewMobile} placeholder="017XXXXXXXX" />
            </Field>
            <Field label="WhatsApp Number">
              <Input value={newWhatsapp} onChange={setNewWhatsapp} placeholder="Same as mobile if blank" />
            </Field>
            <Field label="Gmail (optional)">
              <Input type="email" value={newGmail} onChange={setNewGmail} placeholder="shop@gmail.com" />
            </Field>
            <Field label="District">
              <Input value={newDistrict} onChange={setNewDistrict} placeholder="e.g. Dhaka, Bogura" />
            </Field>
            <Field label="Category">
              <Input value={newCategory} onChange={setNewCategory} placeholder="Hardware & Sanitary" />
            </Field>
            <Field label="Target Plan">
              <Select value={newTargetPlan} onChange={setNewTargetPlan} options={['FREE', 'COUNTER', 'PRO', 'PLUS']} />
            </Field>
          </div>
          <div className="mt-3">
            <Field label="Notes Summary">
              <Textarea value={newNotes} onChange={setNewNotes} placeholder="Source context or business needs…" />
            </Field>
          </div>
        </Modal>
      )}

      {/* Slide-Over Lead Detail Drawer */}
      {selectedLeadId && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="CRM Lead Details"
          data-crm-lead-drawer=""
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSelectedLeadId(null);
          }}
          className="admin-modal-backdrop fixed inset-0 z-[110] flex justify-end bg-ink/45 backdrop-blur-[1px]"
        >
          <div className="admin-drawer-right flex h-full w-full max-w-2xl flex-col overflow-hidden border-l border-ink-100 bg-card shadow-pop">
            <div className="flex items-start justify-between gap-2 border-b border-ink-100 px-4 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-base font-semibold text-ink">
                    {activeLead?.shopName || 'Loading lead…'}
                  </h2>
                  {activeLead && (
                    <Badge tone={stageTone(activeLead.stage)} dot>
                      {CRM_STAGE_META[activeLead.stage]?.label ?? activeLead.stage}
                    </Badge>
                  )}
                </div>
                {activeLead && (
                  <p className="mt-0.5 text-xs text-ink-500">
                    {activeLead.gmail || 'No Gmail'} · {activeLead.mobileKey || 'No mobile'}
                    {activeLead.demoVisitCount > 0 ? ` · ${activeLead.demoVisitCount} demo visits` : ''}
                    {activeLead.shopId && (
                      <>
                        {' · '}
                        <Link
                          to={`/saas/tenants/${activeLead.shopId}`}
                          onClick={() => setSelectedLeadId(null)}
                          className="inline-flex items-center gap-1 font-medium text-teal-700 hover:underline dark:text-teal-300"
                        >
                          Open Shop Detail <ExternalLink className="size-3" aria-hidden="true" />
                        </Link>
                      </>
                    )}
                  </p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close lead drawer"
                onClick={() => setSelectedLeadId(null)}
                className="hisabiq-button hisabiq-btn-tactile grid size-8 shrink-0 place-items-center rounded-md text-ink-500 hover:bg-ink-50"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              {drawerLoading || !activeLead ? (
                <div className="space-y-3">
                  <div className="h-20 animate-pulse rounded-lg bg-ink-50" />
                  <div className="h-32 animate-pulse rounded-lg bg-ink-50" />
                </div>
              ) : (
                <>
                  {/* 1-Click Outreach Bar + Editable Bilingual Template Picker */}
                  <section className="space-y-2.5 rounded-xl border border-ink-100 bg-ink-50/40 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-ink">
                        1-Click Outreach <span className="font-bn font-normal text-ink-400">কল / হোয়াটসঅ্যাপ / এসএমএস</span>
                      </p>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onPickTemplate(selectedTemplateId, 'bn')}
                          className={`hisabiq-button hisabiq-btn-tactile rounded-md px-2 py-1 text-[11px] font-medium ${
                            templateLang === 'bn' ? 'bg-teal-600 text-white' : 'border border-ink-200 bg-card text-ink'
                          }`}
                        >
                          বাংলা
                        </button>
                        <button
                          type="button"
                          onClick={() => onPickTemplate(selectedTemplateId, 'en')}
                          className={`hisabiq-button hisabiq-btn-tactile rounded-md px-2 py-1 text-[11px] font-medium ${
                            templateLang === 'en' ? 'bg-teal-600 text-white' : 'border border-ink-200 bg-card text-ink'
                          }`}
                        >
                          English
                        </button>
                      </div>
                    </div>

                    {templates.length > 0 && (
                      <Select
                        label="Message template"
                        value={selectedTemplateId}
                        onChange={(id) => onPickTemplate(id, templateLang)}
                        options={templates.map((t) => ({
                          value: t.id,
                          label: `${t.title}${t.titleBn ? ` (${t.titleBn})` : ''}`,
                        }))}
                      />
                    )}

                    <Textarea
                      value={outreachText}
                      onChange={setOutreachText}
                      placeholder="Compose WhatsApp / SMS message…"
                    />

                    <div className="flex flex-wrap items-center gap-2">
                      {outreachUrls.callHref && (
                        <a
                          href={outreachUrls.callHref}
                          data-crm-outreach-call=""
                          onClick={() => onOutreachClick('CALL')}
                          className="hisabiq-button hisabiq-btn-tactile inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink-200 bg-card px-3 text-xs font-medium text-ink hover:bg-ink-50"
                        >
                          <Phone className="size-3.5 text-teal-600" aria-hidden="true" />
                          Call {activeLead.mobileKey}
                        </a>
                      )}
                      {outreachUrls.whatsappHref && (
                        <a
                          href={outreachUrls.whatsappHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-crm-outreach-whatsapp=""
                          onClick={() => onOutreachClick('WHATSAPP')}
                          className="hisabiq-button hisabiq-btn-tactile inline-flex h-9 items-center gap-1.5 rounded-lg bg-teal-600 px-3 text-xs font-semibold text-white hover:bg-teal-700"
                        >
                          <MessageCircle className="size-3.5" aria-hidden="true" />
                          WhatsApp
                        </a>
                      )}
                      {outreachUrls.smsHref && (
                        <a
                          href={outreachUrls.smsHref}
                          data-crm-outreach-sms=""
                          onClick={() => onOutreachClick('SMS')}
                          className="hisabiq-button hisabiq-btn-tactile inline-flex h-9 items-center gap-1.5 rounded-lg border border-ink-200 bg-card px-3 text-xs font-medium text-ink hover:bg-ink-50"
                        >
                          <MessageSquare className="size-3.5 text-info" aria-hidden="true" />
                          SMS
                        </a>
                      )}
                    </div>
                  </section>

                  {/* M17 Direct Demo Store Access Controls (for DEMO source leads) */}
                  {activeLead.sourcesSeen.includes('DEMO') && activeLead.gmail && (
                    <section
                      data-crm-demo-controls=""
                      className="space-y-2.5 rounded-xl border border-ink-200 bg-card p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-ink">
                            Demo Store Access Controls{' '}
                            <span className="font-bn font-normal text-ink-400">ডেমো অ্যাকাউন্ট কন্ট্রোল</span>
                          </p>
                          <p className="text-[11px] text-ink-500">
                            Live status on <code className="font-mono">demo.myhisabiq.com</code> for{' '}
                            <span className="font-mono">{activeLead.gmail}</span>
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge
                            tone={
                              demoAccount?.accessStatus === 'BLOCKED'
                                ? 'danger'
                                : demoAccount?.accessStatus === 'SUSPENDED'
                                  ? 'warning'
                                  : 'success'
                            }
                            dot
                          >
                            {demoAccount?.accessStatus ?? 'ACTIVE'}
                          </Badge>
                          {(demoAccount?.lockedCategory || activeLead.businessCategory) && (
                            <Badge tone="teal">{demoAccount?.lockedCategory || activeLead.businessCategory}</Badge>
                          )}
                        </div>
                      </div>

                      {demoAccount?.controlReason && (
                        <p className="rounded-md bg-ink-50 px-2.5 py-1.5 text-[11px] text-ink-600">
                          Reason: {demoAccount.controlReason}
                        </p>
                      )}

                      {canControlDemo ? (
                        <>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {demoAccount?.accessStatus === 'BLOCKED' || demoAccount?.accessStatus === 'SUSPENDED' ? (
                              <Button
                                kind="primary"
                                data-crm-demo-btn="unblock"
                                disabled={demoCtrlBusy}
                                onClick={() => void runDemoQuickAction('unblock', { reason: 'Unblocked from CRM drawer' })}
                                className="h-8 px-2.5 text-xs"
                              >
                                Unblock Demo
                              </Button>
                            ) : (
                              <>
                                <Button
                                  kind="danger"
                                  data-crm-demo-btn="block"
                                  disabled={demoCtrlBusy}
                                  onClick={() => {
                                    setDemoCtrlPrompt('block');
                                    setDemoCtrlReason('');
                                  }}
                                  className="h-8 px-2.5 text-xs"
                                >
                                  <Ban className="size-3.5" aria-hidden="true" />
                                  Block Demo
                                </Button>
                                <Button
                                  data-crm-demo-btn="suspend"
                                  disabled={demoCtrlBusy}
                                  onClick={() => {
                                    setDemoCtrlPrompt('suspend');
                                    setDemoCtrlReason('');
                                  }}
                                  className="h-8 px-2.5 text-xs"
                                >
                                  <ShieldAlert className="size-3.5" aria-hidden="true" />
                                  Suspend
                                </Button>
                              </>
                            )}
                            <Button
                              data-crm-demo-btn="change_category"
                              disabled={demoCtrlBusy}
                              onClick={() => {
                                setDemoCtrlPrompt('change_category');
                                setDemoCtrlCategory(demoAccount?.lockedCategory || 'hardware');
                                setDemoCtrlReason('');
                              }}
                              className="h-8 px-2.5 text-xs"
                            >
                              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                              Category
                            </Button>
                            <Button
                              data-crm-demo-btn="reset_otp"
                              disabled={demoCtrlBusy}
                              onClick={() => void runDemoQuickAction('reset_otp', { reason: 'Reset OTP cooldown from CRM' })}
                              className="h-8 px-2.5 text-xs"
                            >
                              <KeyRound className="size-3.5" aria-hidden="true" />
                              Reset OTP
                            </Button>
                            <Button
                              data-crm-demo-btn="force_signout"
                              disabled={demoCtrlBusy}
                              onClick={() => void runDemoQuickAction('force_signout', { reason: 'Forced demo sign-out from CRM' })}
                              className="h-8 px-2.5 text-xs"
                            >
                              <LogOut className="size-3.5" aria-hidden="true" />
                              Sign Out
                            </Button>
                          </div>

                          {demoCtrlPrompt && (
                            <div className="space-y-2 rounded-lg border border-ink-200 bg-ink-50/50 p-2.5">
                              {demoCtrlPrompt === 'change_category' && (
                                <Field label="New Locked Demo Category">
                                  <Select
                                    value={demoCtrlCategory}
                                    onChange={setDemoCtrlCategory}
                                    options={[...DEMO_CATEGORY_OPTIONS]}
                                  />
                                </Field>
                              )}
                              <Field label="Reason">
                                <Input
                                  value={demoCtrlReason}
                                  onChange={setDemoCtrlReason}
                                  placeholder="Enter short reason..."
                                />
                              </Field>
                              <div className="flex justify-end gap-1.5">
                                <Button onClick={() => setDemoCtrlPrompt(null)} className="h-8 px-2.5 text-xs">
                                  Cancel
                                </Button>
                                <Button
                                  kind={demoCtrlPrompt === 'change_category' ? 'primary' : 'danger'}
                                  disabled={
                                    demoCtrlBusy ||
                                    (demoCtrlPrompt !== 'change_category' && demoCtrlReason.trim().length < 4)
                                  }
                                  onClick={() =>
                                    void runDemoQuickAction(demoCtrlPrompt, {
                                      reason: demoCtrlReason.trim() || `CRM action: ${demoCtrlPrompt}`,
                                      ...(demoCtrlPrompt === 'change_category'
                                        ? { newCategory: demoCtrlCategory }
                                        : {}),
                                    })
                                  }
                                  className="h-8 px-2.5 text-xs"
                                >
                                  {demoCtrlBusy ? 'Applying…' : 'Confirm'}
                                </Button>
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <p className="text-[11px] text-ink-500">Read-only role — demo account mutations disabled.</p>
                      )}
                    </section>
                  )}

                  {/* Immediate Inline Log Activity Box */}
                  {canEdit && (
                    <section className="space-y-2.5 rounded-xl border border-teal-200 bg-teal-50/30 p-3.5 dark:border-teal-800 dark:bg-teal-950/25">
                      <p className="text-xs font-semibold text-ink">
                        Log Activity <span className="font-bn font-normal text-ink-500">কথা বা মেসেজ রেকর্ড করুন (অপরিবর্তনীয়)</span>
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Field label="Channel">
                          <Select
                            value={actChannel}
                            onChange={(v) => setActChannel(v as 'CALL' | 'WHATSAPP' | 'SMS' | 'NOTE')}
                            options={['CALL', 'WHATSAPP', 'SMS', 'NOTE']}
                          />
                        </Field>
                        <Field label="Outcome">
                          <Select
                            value={actOutcome}
                            onChange={(v) => setActOutcome(v as CrmActivityOutcome)}
                            options={CRM_OUTCOMES.map((o) => ({ value: o.value, label: o.label }))}
                          />
                        </Field>
                        <Field label="Next Follow-Up Date (optional)">
                          <Input type="date" value={actNextFollowup} onChange={setActNextFollowup} />
                        </Field>
                        <Field label="Move Stage (optional)">
                          <Select
                            value={actNewStage}
                            onChange={setActNewStage}
                            options={[
                              { value: '', label: 'Keep current stage' },
                              ...CRM_STAGES.map((s) => ({ value: s, label: CRM_STAGE_META[s].label })),
                            ]}
                          />
                        </Field>
                      </div>
                      <Field label="Activity Note">
                        <textarea
                          ref={activityNoteRef}
                          data-crm-activity-note=""
                          value={actNote}
                          onChange={(e) => setActNote(e.target.value)}
                          rows={2}
                          placeholder="What happened on this call or message?"
                          className="w-full rounded-lg border border-input bg-card p-2 text-xs text-ink outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                        />
                      </Field>
                      <div className="flex justify-end">
                        <Button kind="primary" disabled={loggingAct} onClick={() => void onLogActivity()}>
                          <Send className="size-3.5" aria-hidden="true" />
                          {loggingAct ? 'Logging…' : 'Log Activity'}
                        </Button>
                      </div>
                    </section>
                  )}

                  {/* Lead Profile & Stage Editor */}
                  <section className="space-y-3 rounded-xl border border-ink-100 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-ink">Lead Profile &amp; Stage</p>
                      {canEdit && (
                        <Button kind="primary" disabled={savingLead} onClick={() => void onSaveLeadChanges()} className="h-8 text-xs">
                          {savingLead ? 'Saving…' : 'Save Profile'}
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <Field label="Owner Name">
                        <Input value={editOwnerName} onChange={setEditOwnerName} disabled={!canEdit} />
                      </Field>
                      <Field label="WhatsApp Number">
                        <Input value={editWhatsapp} onChange={setEditWhatsapp} disabled={!canEdit} />
                      </Field>
                      <Field label="District">
                        <Input value={editDistrict} onChange={setEditDistrict} disabled={!canEdit} />
                      </Field>
                      <Field label="Target Plan">
                        <Select
                          value={editTargetPlan || 'PRO'}
                          onChange={setEditTargetPlan}
                          disabled={!canEdit}
                          options={['FREE', 'COUNTER', 'PRO', 'PLUS']}
                        />
                      </Field>
                      <Field label="Pipeline Stage">
                        <Select
                          value={editStage}
                          onChange={(v) => setEditStage(v as CrmLeadStage)}
                          disabled={!canEdit}
                          options={CRM_STAGES.map((s) => ({
                            value: s,
                            label: `${CRM_STAGE_META[s].label} (${CRM_STAGE_META[s].bn})`,
                          }))}
                        />
                      </Field>
                      <Field label="Next Follow-Up Date">
                        <Input type="date" value={editFollowupDate} onChange={setEditFollowupDate} disabled={!canEdit} />
                      </Field>
                    </div>
                    <Field label="Notes Summary">
                      <Textarea value={editNotes} onChange={setEditNotes} placeholder="Key details about this shop…" />
                    </Field>
                  </section>

                  {/* Immutable Activity Timeline */}
                  <section className="space-y-2 rounded-xl border border-ink-100 p-3.5">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold text-ink">Immutable Activity Timeline</p>
                      <Badge tone="neutral">{activities.length} entries</Badge>
                    </div>
                    {activities.length === 0 ? (
                      <p className="text-xs text-ink-500">No activities logged yet.</p>
                    ) : (
                      <ul className="space-y-2">
                        {activities.map((act) => (
                          <li key={act.activityId} className="rounded-lg border border-ink-100 bg-ink-50/40 p-2.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5">
                                <Badge tone={act.channel === 'WHATSAPP' ? 'teal' : act.channel === 'CALL' ? 'info' : 'neutral'}>
                                  {act.channel}
                                </Badge>
                                {act.outcome !== 'NONE' && <Badge tone="warning">{act.outcome}</Badge>}
                              </div>
                              <span className="text-[11px] text-ink-500">{formatAdminDateTime(act.createdAtMs)}</span>
                            </div>
                            {act.note && <p className="mt-1 text-ink">{act.note}</p>}
                            <p className="mt-1 text-[10px] text-ink-400">
                              By {act.actorName || act.actorId}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
