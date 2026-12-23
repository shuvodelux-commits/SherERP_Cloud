import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  DatabaseBackup,
  LifeBuoy,
  Megaphone,
  MessageSquareText,
  Plus,
  RefreshCw,
  Send,
  Wrench,
  XCircle,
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
  Notice,
  PageTitle,
  Panel,
  Select,
  SummaryStrip,
  Textarea,
  td,
  th,
  type StatusTone,
} from '../AdminUi';
import { formatAdminDateTime } from '../adminApi';
import {
  decideOpsSmsSender,
  fetchOpsAnnouncements,
  fetchOpsDataRequests,
  fetchOpsKbArticles,
  fetchOpsServices,
  fetchOpsSmsSenders,
  fetchOpsTicketDetail,
  fetchOpsTickets,
  replyOpsTicket,
  updateOpsDataRequest,
  updateOpsService,
  updateOpsTicketStatus,
  upsertOpsAnnouncement,
  upsertOpsKbArticle,
  type OpsAnnouncementItem,
  type OpsDataRequestItem,
  type OpsKbArticleItem,
  type OpsServiceItem,
  type OpsSmsSenderItem,
  type OpsTicketItem,
  type OpsTicketMessageItem,
} from '../opsApi';

function statusTone(status: string): StatusTone {
  switch (status) {
    case 'PUBLISHED':
    case 'APPROVED':
    case 'RESOLVED':
    case 'COMPLETED':
    case 'FULFILLED':
      return 'success';
    case 'OPEN':
    case 'PENDING':
    case 'REQUESTED':
    case 'WAITING_OWNER':
    case 'WARNING':
      return 'warning';
    case 'IN_PROGRESS':
    case 'INFO':
      return 'info';
    case 'REJECTED':
    case 'CANCELLED':
    case 'CRITICAL':
    case 'URGENT':
    case 'HIGH':
      return 'danger';
    default:
      return 'neutral';
  }
}

/* ============================================================================
 * 1. SUPPORT TICKETS PAGE (`/saas/tickets`)
 * ========================================================================== */
export function TicketsPage() {
  const [tickets, setTickets] = useState<OpsTicketItem[]>([]);
  const [filterStatus, setFilterStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTicket, setDetailTicket] = useState<OpsTicketItem | null>(null);
  const [messages, setMessages] = useState<OpsTicketMessageItem[]>([]);
  const [replyText, setReplyText] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const [nextStatus, setNextStatus] = useState('');
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOpsTickets({
        ...(filterStatus ? { status: filterStatus } : {}),
        limit: 100,
      });
      if (res.ok && res.data) setTickets(res.data.tickets || []);
    } finally {
      setLoading(false);
    }
  }, [filterStatus]);

  const loadDetail = useCallback(async (ticketId: string) => {
    const res = await fetchOpsTicketDetail(ticketId);
    if (res.ok && res.data) {
      setDetailTicket(res.data.ticket);
      setMessages(res.data.messages || []);
      setNextStatus(res.data.ticket.status);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const onSendReply = async () => {
    if (!detailTicket || !replyText.trim()) return;
    setBusy(true);
    try {
      const res = await replyOpsTicket({
        ticketId: detailTicket.ticketId,
        body: replyText.trim(),
        isInternal,
        status: nextStatus && nextStatus !== detailTicket.status ? nextStatus : undefined,
      });
      if (!res.ok) return toast.error(res.error || 'Could not post reply');
      toast.success(isInternal ? 'Internal operator note recorded.' : 'Reply sent to owner.');
      setReplyText('');
      await Promise.all([loadList(), loadDetail(detailTicket.ticketId)]);
    } finally {
      setBusy(false);
    }
  };

  const onUpdateStatus = async (status: string) => {
    if (!detailTicket) return;
    setBusy(true);
    try {
      const res = await updateOpsTicketStatus({ ticketId: detailTicket.ticketId, status });
      if (!res.ok) return toast.error(res.error || 'Could not update status');
      toast.success(`Ticket marked ${status}.`);
      await Promise.all([loadList(), loadDetail(detailTicket.ticketId)]);
    } finally {
      setBusy(false);
    }
  };

  const openCount = tickets.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').length;

  return (
    <div className="space-y-4" data-ops-tickets-page="">
      <PageTitle
        title="Support tickets"
        bn="টিকিট"
        description="Tenant support threads backed by Control D1 (0020). Internal notes stay hidden from Owners."
        actions={
          <div className="flex flex-wrap gap-2">
            <Select
              value={filterStatus}
              onChange={setFilterStatus}
              options={[
                { value: '', label: 'All statuses' },
                { value: 'OPEN', label: 'Open' },
                { value: 'IN_PROGRESS', label: 'In Progress' },
                { value: 'WAITING_OWNER', label: 'Waiting Owner' },
                { value: 'RESOLVED', label: 'Resolved' },
                { value: 'CLOSED', label: 'Closed' },
              ]}
            />
            <Button onClick={() => void loadList()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        }
      />

      <SummaryStrip
        items={[
          { label: 'Total Tickets', value: tickets.length },
          { label: 'Open / Active', value: openCount },
          { label: 'Resolved / Closed', value: tickets.length - openCount },
        ]}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <div className="border-b border-ink-100 px-4 py-3">
            <h2 className="flex items-center gap-2 text-[14px] font-semibold text-ink">
              <LifeBuoy className="size-4 text-teal-600" aria-hidden="true" />
              Ticket Queue
            </h2>
          </div>
          <div className="divide-y divide-ink-100">
            {tickets.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-ink-500">
                {loading ? 'Loading tickets…' : 'No support tickets in Control D1 yet.'}
              </p>
            ) : (
              tickets.map((t) => (
                <button
                  key={t.ticketId}
                  type="button"
                  onClick={() => setSelectedId(t.ticketId)}
                  className={`block w-full px-4 py-3 text-left transition-colors hover:bg-ink-50 ${
                    selectedId === t.ticketId ? 'bg-teal-50/60 dark:bg-teal-950/40' : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-ink">{t.ticketNumber}</span>
                    <div className="flex gap-1.5">
                      <Badge tone={statusTone(t.priority)}>{t.priority}</Badge>
                      <Badge tone={statusTone(t.status)}>{t.status}</Badge>
                    </div>
                  </div>
                  <p className="mt-1 truncate text-[13px] font-medium text-ink">{t.subject}</p>
                  <p className="mt-0.5 truncate text-xs text-ink-500">
                    {t.businessName || t.shopId.slice(0, 8)} · {formatAdminDateTime(t.updatedAtMs)}
                  </p>
                </button>
              ))
            )}
          </div>
        </Card>

        <Card className="p-4 lg:col-span-7">
          {!detailTicket ? (
            <div className="py-12 text-center text-xs text-ink-500">
              Select a ticket from the queue to view messages, post replies, or add internal notes.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink-100 pb-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-ink-500">{detailTicket.ticketNumber}</span>
                    <Badge tone={statusTone(detailTicket.status)}>{detailTicket.status}</Badge>
                    <Badge tone={statusTone(detailTicket.priority)}>{detailTicket.priority}</Badge>
                  </div>
                  <h3 className="mt-1 text-base font-semibold text-ink">{detailTicket.subject}</h3>
                  <p className="text-xs text-ink-500">
                    {detailTicket.businessName} ({detailTicket.ownerEmail}) · {detailTicket.category}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {detailTicket.status !== 'RESOLVED' && (
                    <Button disabled={busy} onClick={() => void onUpdateStatus('RESOLVED')}>
                      Mark Resolved
                    </Button>
                  )}
                  {detailTicket.status !== 'CLOSED' && (
                    <Button disabled={busy} onClick={() => void onUpdateStatus('CLOSED')}>
                      Close
                    </Button>
                  )}
                </div>
              </div>

              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {messages.map((m) => (
                  <div
                    key={m.messageId}
                    className={`rounded-lg border p-3 text-xs ${
                      m.isInternal
                        ? 'border-warning/40 bg-warning-bg'
                        : m.authorType === 'ADMIN'
                          ? 'border-teal-200 bg-teal-50/50 dark:border-teal-800 dark:bg-teal-950/30'
                          : 'border-ink-100 bg-background'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-ink">
                        {m.authorType === 'ADMIN' ? 'Super Admin' : 'Owner'}
                        {m.isInternal ? ' · Internal Note (Hidden from Owner)' : ''}
                      </span>
                      <span className="text-ink-500">{formatAdminDateTime(m.createdAtMs)}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-ink">{m.body}</p>
                  </div>
                ))}
              </div>

              <div className="space-y-2.5 border-t border-ink-100 pt-3">
                <Textarea
                  value={replyText}
                  onChange={setReplyText}
                  placeholder={isInternal ? 'Write internal note (never visible to owner)…' : 'Write reply to business owner…'}
                />
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs text-ink-700">
                      <input
                        type="checkbox"
                        checked={isInternal}
                        onChange={(e) => setIsInternal(e.target.checked)}
                        className="size-4 accent-teal-600"
                      />
                      Internal note only
                    </label>
                    <Select
                      value={nextStatus}
                      onChange={setNextStatus}
                      options={['OPEN', 'IN_PROGRESS', 'WAITING_OWNER', 'RESOLVED', 'CLOSED']}
                    />
                  </div>
                  <Button kind="primary" disabled={busy || !replyText.trim()} onClick={() => void onSendReply()}>
                    <Send className="size-3.5" />
                    {isInternal ? 'Add Note' : 'Send Reply'}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. ANNOUNCEMENTS PAGE (`/saas/announcements`)
 * ========================================================================== */
export function AnnouncementsPage() {
  const [items, setItems] = useState<OpsAnnouncementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<OpsAnnouncementItem> | null>(null);
  const [title, setTitle] = useState('');
  const [titleBn, setTitleBn] = useState('');
  const [body, setBody] = useState('');
  const [bodyBn, setBodyBn] = useState('');
  const [audience, setAudience] = useState('ALL');
  const [severity, setSeverity] = useState('INFO');
  const [status, setStatus] = useState('DRAFT');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOpsAnnouncements({ limit: 100 });
      if (res.ok && res.data) setItems(res.data.announcements || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = (item?: OpsAnnouncementItem) => {
    setEditing(item || {});
    setTitle(item?.title || '');
    setTitleBn(item?.titleBn || '');
    setBody(item?.body || '');
    setBodyBn(item?.bodyBn || '');
    setAudience(item?.audience || 'ALL');
    setSeverity(item?.severity || 'INFO');
    setStatus(item?.status || 'DRAFT');
  };

  const onSave = async () => {
    if (title.trim().length < 3 || body.trim().length < 3) {
      return toast.error('Title and body (min 3 chars) are required.');
    }
    setBusy(true);
    try {
      const res = await upsertOpsAnnouncement({
        announcementId: editing?.announcementId,
        title: title.trim(),
        titleBn: titleBn.trim(),
        body: body.trim(),
        bodyBn: bodyBn.trim(),
        audience,
        severity,
        status,
      });
      if (!res.ok) return toast.error(res.error || 'Could not save announcement');
      toast.success('Announcement saved to Control D1.');
      setEditing(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-ops-announcements-page="">
      <PageTitle
        title="Announcements"
        bn="ঘোষণা"
        description="Audience-targeted platform notices and maintenance banners persisted in Control D1 (saas_announcements)."
        actions={
          <div className="flex gap-2">
            <Button onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button kind="primary" onClick={() => openEditor()}>
              <Plus className="size-4" />
              New Announcement
            </Button>
          </div>
        }
      />

      <SummaryStrip
        items={[
          { label: 'Total', value: items.length },
          { label: 'Published', value: items.filter((a) => a.status === 'PUBLISHED').length },
          { label: 'Drafts', value: items.filter((a) => a.status === 'DRAFT').length },
        ]}
      />

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Title</th>
                <th className={th}>Audience</th>
                <th className={th}>Severity</th>
                <th className={th}>Status</th>
                <th className={th}>Updated</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <EmptyRow cols={6} text={loading ? 'Loading announcements…' : 'No announcements created yet.'} />
              ) : (
                items.map((a) => (
                  <tr key={a.announcementId} className="border-b border-ink-100 last:border-0">
                    <td className={td}>
                      <div className="flex items-center gap-2 font-medium text-ink">
                        <Megaphone className="size-4 shrink-0 text-teal-600" aria-hidden="true" />
                        <span>{a.title}</span>
                      </div>
                      {a.titleBn && <p className="font-bn text-xs text-ink-500">{a.titleBn}</p>}
                    </td>
                    <td className={td}><Badge tone="neutral">{a.audience}</Badge></td>
                    <td className={td}><Badge tone={statusTone(a.severity)}>{a.severity}</Badge></td>
                    <td className={td}><Badge tone={statusTone(a.status)}>{a.status}</Badge></td>
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(a.updatedAtMs)}</td>
                    <td className={td}>
                      <Button onClick={() => openEditor(a)}>Edit</Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {editing !== null && (
        <Modal
          title={editing.announcementId ? 'Edit Announcement' : 'New Announcement'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button onClick={() => setEditing(null)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void onSave()} disabled={busy}>
                {busy ? 'Saving…' : 'Save Announcement'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Title (English)">
              <Input value={title} onChange={setTitle} placeholder="Scheduled maintenance notice" />
            </Field>
            <Field label="Title (Bangla · Optional)">
              <Input value={titleBn} onChange={setTitleBn} placeholder="সিস্টেম আপডেট বিজ্ঞপ্তি" />
            </Field>
            <Field label="Message (English)">
              <Textarea value={body} onChange={setBody} placeholder="Announcement details for business owners" />
            </Field>
            <Field label="Message (Bangla · Optional)">
              <Textarea value={bodyBn} onChange={setBodyBn} placeholder="বাংলায় বিস্তারিত লিখুন" />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Audience">
                <Select value={audience} onChange={setAudience} options={['ALL', 'TRIAL', 'ACTIVE', 'EXPIRED']} />
              </Field>
              <Field label="Severity">
                <Select value={severity} onChange={setSeverity} options={['INFO', 'WARNING', 'CRITICAL']} />
              </Field>
              <Field label="Status">
                <Select value={status} onChange={setStatus} options={['DRAFT', 'PUBLISHED', 'ARCHIVED']} />
              </Field>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ============================================================================
 * 3. SERVICES PAGE (`/saas/services`)
 * ========================================================================== */
export function ServicesPage() {
  const [services, setServices] = useState<OpsServiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<OpsServiceItem | null>(null);
  const [status, setStatus] = useState('IN_PROGRESS');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOpsServices({ limit: 100 });
      if (res.ok && res.data) setServices(res.data.services || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onSave = async () => {
    if (!active) return;
    setBusy(true);
    try {
      const res = await updateOpsService({ serviceId: active.serviceId, status, resolutionNote: note.trim() });
      if (!res.ok) return toast.error(res.error || 'Could not update service request');
      toast.success(`Service ${active.serviceNumber} updated to ${status}.`);
      setActive(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-ops-services-page="">
      <PageTitle
        title="Services"
        bn="সার্ভিস"
        description="Guided onboarding, data migration, and custom invoice setup requests backed by Control D1."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      <SummaryStrip
        items={[
          { label: 'Total Requests', value: services.length },
          { label: 'Open / Active', value: services.filter((s) => s.status === 'OPEN' || s.status === 'IN_PROGRESS').length },
          { label: 'Completed', value: services.filter((s) => s.status === 'COMPLETED').length },
        ]}
      />

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Service #</th>
                <th className={th}>Business</th>
                <th className={th}>Type & Request</th>
                <th className={th}>Status</th>
                <th className={th}>Updated</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {services.length === 0 ? (
                <EmptyRow cols={6} text={loading ? 'Loading service requests…' : 'No concierge service requests yet.'} />
              ) : (
                services.map((s) => (
                  <tr key={s.serviceId} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} font-mono text-xs`}>{s.serviceNumber}</td>
                    <td className={td}>
                      <p className="font-medium text-ink">{s.businessName || s.shopId.slice(0, 8)}</p>
                      <p className="text-xs text-ink-500">{s.ownerEmail}</p>
                    </td>
                    <td className={td}>
                      <div className="flex items-center gap-1.5">
                        <Wrench className="size-3.5 text-teal-600" aria-hidden="true" />
                        <Badge tone="neutral">{s.serviceType}</Badge>
                      </div>
                      <p className="mt-1 font-medium text-ink">{s.title}</p>
                      {s.details && <p className="text-xs text-ink-500">{s.details}</p>}
                    </td>
                    <td className={td}><Badge tone={statusTone(s.status)}>{s.status}</Badge></td>
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(s.updatedAtMs)}</td>
                    <td className={td}>
                      <Button
                        onClick={() => {
                          setActive(s);
                          setStatus(s.status);
                          setNote(s.resolutionNote || '');
                        }}
                      >
                        Manage
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {active && (
        <Modal
          title={`Update ${active.serviceNumber}`}
          onClose={() => setActive(null)}
          footer={
            <>
              <Button onClick={() => setActive(null)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void onSave()} disabled={busy}>
                {busy ? 'Saving…' : 'Save Update'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Status">
              <Select value={status} onChange={setStatus} options={['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']} />
            </Field>
            <Field label="Resolution / Delivery Note">
              <Textarea value={note} onChange={setNote} placeholder="Document onboarding or migration completion details" />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ============================================================================
 * 4. DATA REQUESTS PAGE (`/saas/data-requests`)
 * ========================================================================== */
export function DataRequestsPage() {
  const [requests, setRequests] = useState<OpsDataRequestItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<OpsDataRequestItem | null>(null);
  const [status, setStatus] = useState('IN_PROGRESS');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOpsDataRequests({ limit: 100 });
      if (res.ok && res.data) setRequests(res.data.requests || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onSave = async () => {
    if (!active) return;
    setBusy(true);
    try {
      const res = await updateOpsDataRequest({ requestId: active.requestId, status, resolutionNote: note.trim() });
      if (!res.ok) return toast.error(res.error || 'Could not update data request');
      toast.success(`Data request ${active.requestNumber} updated to ${status}.`);
      setActive(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-ops-data-requests-page="">
      <PageTitle
        title="Data requests"
        bn="ডেটা অনুরোধ"
        description="Audited export, backup copy, and retention review queue. Zero automated deletions."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      <Notice>
        Data requests track manual export/backup delivery and retention reviews in Control D1. Shop D1 databases are never deleted automatically.
      </Notice>

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Request #</th>
                <th className={th}>Business</th>
                <th className={th}>Type & Reason</th>
                <th className={th}>Status</th>
                <th className={th}>Updated</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {requests.length === 0 ? (
                <EmptyRow cols={6} text={loading ? 'Loading data requests…' : 'No data requests recorded yet.'} />
              ) : (
                requests.map((r) => (
                  <tr key={r.requestId} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} font-mono text-xs`}>{r.requestNumber}</td>
                    <td className={td}>
                      <p className="font-medium text-ink">{r.businessName || r.shopId.slice(0, 8)}</p>
                      <p className="text-xs text-ink-500">{r.ownerEmail}</p>
                    </td>
                    <td className={td}>
                      <div className="flex items-center gap-1.5">
                        <DatabaseBackup className="size-3.5 text-teal-600" aria-hidden="true" />
                        <Badge tone="neutral">{r.requestType}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-ink">{r.reason}</p>
                    </td>
                    <td className={td}><Badge tone={statusTone(r.status)}>{r.status}</Badge></td>
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(r.updatedAtMs)}</td>
                    <td className={td}>
                      <Button
                        onClick={() => {
                          setActive(r);
                          setStatus(r.status);
                          setNote(r.resolutionNote || '');
                        }}
                      >
                        Update
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {active && (
        <Modal
          title={`Process ${active.requestNumber}`}
          onClose={() => setActive(null)}
          footer={
            <>
              <Button onClick={() => setActive(null)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void onSave()} disabled={busy}>
                {busy ? 'Saving…' : 'Save Decision'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Status">
              <Select value={status} onChange={setStatus} options={['REQUESTED', 'IN_PROGRESS', 'FULFILLED', 'REJECTED']} />
            </Field>
            <Field label="Audit / Fulfillment Note">
              <Textarea value={note} onChange={setNote} placeholder="Document verified export/backup delivery or rejection reason" />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ============================================================================
 * 5. KNOWLEDGE BASE PAGE (`/saas/knowledge`)
 * ========================================================================== */
export function KnowledgeBasePage() {
  const [articles, setArticles] = useState<OpsKbArticleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<OpsKbArticleItem> | null>(null);
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [titleBn, setTitleBn] = useState('');
  const [category, setCategory] = useState('GENERAL');
  const [body, setBody] = useState('');
  const [bodyBn, setBodyBn] = useState('');
  const [status, setStatus] = useState('DRAFT');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOpsKbArticles({ limit: 100 });
      if (res.ok && res.data) setArticles(res.data.articles || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = (a?: OpsKbArticleItem) => {
    setEditing(a || {});
    setSlug(a?.slug || '');
    setTitle(a?.title || '');
    setTitleBn(a?.titleBn || '');
    setCategory(a?.category || 'GENERAL');
    setBody(a?.body || '');
    setBodyBn(a?.bodyBn || '');
    setStatus(a?.status || 'DRAFT');
  };

  const onSave = async () => {
    if (!slug.trim() || title.trim().length < 3 || body.trim().length < 3) {
      return toast.error('Slug (lowercase letters/numbers/hyphens), title, and body are required.');
    }
    setBusy(true);
    try {
      const res = await upsertOpsKbArticle({
        articleId: editing?.articleId,
        slug: slug.trim().toLowerCase(),
        title: title.trim(),
        titleBn: titleBn.trim(),
        category,
        body: body.trim(),
        bodyBn: bodyBn.trim(),
        status,
      });
      if (!res.ok) return toast.error(res.error || 'Could not save KB article');
      toast.success('Knowledge base article saved.');
      setEditing(null);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-ops-kb-page="">
      <PageTitle
        title="Knowledge base"
        bn="নলেজ বেস"
        description="Bilingual English + Bangla help center articles published directly to the Owner Support Portal."
        actions={
          <div className="flex gap-2">
            <Button onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button kind="primary" onClick={() => openEditor()}>
              <Plus className="size-4" />
              New Article
            </Button>
          </div>
        }
      />

      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Article</th>
                <th className={th}>Category</th>
                <th className={th}>Status</th>
                <th className={th}>Updated</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {articles.length === 0 ? (
                <EmptyRow cols={5} text={loading ? 'Loading articles…' : 'No knowledge base articles yet.'} />
              ) : (
                articles.map((a) => (
                  <tr key={a.articleId} className="border-b border-ink-100 last:border-0">
                    <td className={td}>
                      <div className="flex items-center gap-2 font-medium text-ink">
                        <BookOpen className="size-4 shrink-0 text-teal-600" aria-hidden="true" />
                        <span>{a.title}</span>
                      </div>
                      <p className="font-mono text-[11px] text-ink-500">/{a.slug}{a.titleBn ? ` · ${a.titleBn}` : ''}</p>
                    </td>
                    <td className={td}><Badge tone="neutral">{a.category}</Badge></td>
                    <td className={td}><Badge tone={statusTone(a.status)}>{a.status}</Badge></td>
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(a.updatedAtMs)}</td>
                    <td className={td}><Button onClick={() => openEditor(a)}>Edit</Button></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {editing !== null && (
        <Modal
          title={editing.articleId ? 'Edit KB Article' : 'New KB Article'}
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button onClick={() => setEditing(null)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void onSave()} disabled={busy}>
                {busy ? 'Saving…' : 'Save Article'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Slug (a-z, 0-9, hyphens)">
                <Input value={slug} onChange={setSlug} placeholder="bkash-renewal-guide" />
              </Field>
              <Field label="Category">
                <Select
                  value={category}
                  onChange={setCategory}
                  options={['GENERAL', 'BILLING', 'POS_SALES', 'INVENTORY', 'BACKUP_SECURITY', 'SMS']}
                />
              </Field>
            </div>
            <Field label="Title (English)">
              <Input value={title} onChange={setTitle} placeholder="How to renew with bKash" />
            </Field>
            <Field label="Title (Bangla · Optional)">
              <Input value={titleBn} onChange={setTitleBn} placeholder="বিকাশে রিনিউ করার নিয়ম" />
            </Field>
            <Field label="Body (English)">
              <Textarea value={body} onChange={setBody} placeholder="Step-by-step instructions…" />
            </Field>
            <Field label="Body (Bangla · Optional)">
              <Textarea value={bodyBn} onChange={setBodyBn} placeholder="বাংলায় নির্দেশনা…" />
            </Field>
            <Field label="Status">
              <Select value={status} onChange={setStatus} options={['DRAFT', 'PUBLISHED', 'ARCHIVED']} />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ============================================================================
 * 6. SMS SENDER ID APPROVALS PANEL (embedded in `/saas/sms` SmsLedgerPage)
 * ========================================================================== */
export function SmsSenderApprovalsPanel({
  onCountChange,
}: {
  onCountChange?: (pendingCount: number) => void;
}) {
  const [items, setItems] = useState<OpsSmsSenderItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [rejectItem, setRejectItem] = useState<OpsSmsSenderItem | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchOpsSmsSenders({ limit: 100 });
      if (res.ok && res.data) {
        const list = res.data.senderRequests || [];
        setItems(list);
        onCountChange?.(list.filter((r) => r.status === 'PENDING').length);
      }
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const onApprove = async (item: OpsSmsSenderItem) => {
    setBusyId(item.requestId);
    try {
      const res = await decideOpsSmsSender({
        requestId: item.requestId,
        decision: 'APPROVED',
        note: 'Verified masking registration',
      });
      if (!res.ok) return toast.error(res.error || 'Could not approve Sender ID');
      toast.success(`Approved SMS Sender ID "${item.senderId}".`);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const onReject = async () => {
    if (!rejectItem) return;
    setBusyId(rejectItem.requestId);
    try {
      const res = await decideOpsSmsSender({
        requestId: rejectItem.requestId,
        decision: 'REJECTED',
        note: rejectNote.trim() || 'Masking requirements not met',
      });
      if (!res.ok) return toast.error(res.error || 'Could not reject Sender ID');
      toast.success(`Rejected SMS Sender ID "${rejectItem.senderId}".`);
      setRejectItem(null);
      setRejectNote('');
      await load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Panel
      title="SMS Sender ID Approvals"
      subtitle="Verify 3–11 character alphanumeric masking Sender IDs submitted by Owners (saas_sms_sender_requests)."
      actions={
        <Button onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      }
    >
      <div className="overflow-x-auto" data-ops-sms-senders-panel="">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-ink-100">
              <th className={th}>Sender ID</th>
              <th className={th}>Business</th>
              <th className={th}>Sample Message</th>
              <th className={th}>Status</th>
              <th className={th}>Action</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 ? (
              <EmptyRow cols={5} text={loading ? 'Loading sender ID queue…' : 'No SMS Sender ID requests yet.'} />
            ) : (
              items.map((r) => (
                <tr key={r.requestId} className="border-b border-ink-100 last:border-0">
                  <td className={`${td} font-mono font-semibold text-ink`}>
                    <span className="inline-flex items-center gap-1.5">
                      <MessageSquareText className="size-3.5 text-teal-600" aria-hidden="true" />
                      {r.senderId}
                    </span>
                  </td>
                  <td className={td}>
                    <p className="font-medium text-ink">{r.businessName || r.shopId.slice(0, 8)}</p>
                    <p className="text-xs text-ink-500">{r.ownerEmail}</p>
                  </td>
                  <td className={`${td} max-w-xs truncate text-xs text-ink-600`}>{r.sampleMessage}</td>
                  <td className={td}><Badge tone={statusTone(r.status)}>{r.status}</Badge></td>
                  <td className={td}>
                    {r.status === 'PENDING' ? (
                      <div className="flex flex-wrap gap-1.5">
                        <Button kind="primary" disabled={busyId === r.requestId} onClick={() => void onApprove(r)}>
                          <CheckCircle2 className="size-3.5" />
                          Approve
                        </Button>
                        <Button kind="danger" disabled={busyId === r.requestId} onClick={() => setRejectItem(r)}>
                          <XCircle className="size-3.5" />
                          Reject
                        </Button>
                      </div>
                    ) : (
                      <span className="text-xs text-ink-500">{r.decisionNote || formatAdminDateTime(r.decidedAtMs)}</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {rejectItem && (
        <Modal
          title={`Reject Sender ID "${rejectItem.senderId}"`}
          onClose={() => setRejectItem(null)}
          footer={
            <>
              <Button onClick={() => setRejectItem(null)}>Cancel</Button>
              <Button kind="danger" onClick={() => void onReject()}>Confirm Reject</Button>
            </>
          }
        >
          <Textarea value={rejectNote} onChange={setRejectNote} placeholder="Reason for rejecting this Sender ID request" />
        </Modal>
      )}
    </Panel>
  );
}
