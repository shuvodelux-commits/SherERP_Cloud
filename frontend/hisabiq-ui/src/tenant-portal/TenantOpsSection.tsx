import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  DatabaseBackup,
  LifeBuoy,
  Megaphone,
  MessageSquareText,
  Plus,
  Send,
  Wrench,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import { formatPortalDateTime } from '../integration/tenant-portal-client.ts';
import { useTenantPortal } from './TenantPortalProvider';

interface OwnerTicket {
  readonly ticketId: string;
  readonly ticketNumber: string;
  readonly subject: string;
  readonly category: string;
  readonly priority: string;
  readonly status: string;
  readonly updatedAtMs: number;
}

interface OwnerTicketMessage {
  readonly messageId: string;
  readonly authorType: string;
  readonly authorId: string;
  readonly body: string;
  readonly createdAtMs: number;
}

interface OwnerAnnouncement {
  readonly announcementId: string;
  readonly title: string;
  readonly titleBn: string;
  readonly body: string;
  readonly bodyBn: string;
  readonly severity: string;
  readonly updatedAtMs: number;
}

interface OwnerService {
  readonly serviceId: string;
  readonly serviceNumber: string;
  readonly serviceType: string;
  readonly title: string;
  readonly status: string;
  readonly resolutionNote: string;
  readonly updatedAtMs: number;
}

interface OwnerDataRequest {
  readonly requestId: string;
  readonly requestNumber: string;
  readonly requestType: string;
  readonly reason: string;
  readonly status: string;
  readonly resolutionNote: string;
  readonly updatedAtMs: number;
}

interface OwnerKbArticle {
  readonly articleId: string;
  readonly slug: string;
  readonly title: string;
  readonly titleBn: string;
  readonly category: string;
  readonly body: string;
  readonly bodyBn: string;
}

interface OwnerSmsSender {
  readonly requestId: string;
  readonly senderId: string;
  readonly status: string;
  readonly decisionNote: string;
  readonly updatedAtMs: number;
}

async function ownerOpsPost<T>(path: string, body: Record<string, unknown> = {}) {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = (await res.json().catch(() => null)) as { success?: boolean; data?: T; message?: string } | null;
  return { ok: res.ok, status: res.status, data: res.ok ? (parsed?.data ?? null) : null, message: parsed?.message };
}

/**
 * M14-W6: Owner Self-Service Secondary Ops Section (embedded inside `/app/support`).
 * Wires Tickets, Published Announcements, Concierge Services, Data Requests, Knowledge Base,
 * and SMS Sender ID requests against `/api/owner/portal/ops/*` (preview-safe in demo mode).
 */
export function TenantOpsSection() {
  const { text, language } = useUiCopy();
  const { isPreview, isOwner } = useTenantPortal();

  const [tab, setTab] = useState<'tickets' | 'kb' | 'services' | 'data' | 'sms'>('tickets');
  const [announcements, setAnnouncements] = useState<OwnerAnnouncement[]>([]);
  const [tickets, setTickets] = useState<OwnerTicket[]>([]);
  const [services, setServices] = useState<OwnerService[]>([]);
  const [dataReqs, setDataReqs] = useState<OwnerDataRequest[]>([]);
  const [kbArticles, setKbArticles] = useState<OwnerKbArticle[]>([]);
  const [smsSenders, setSmsSenders] = useState<OwnerSmsSender[]>([]);

  // Active ticket drawer modal
  const [openTicket, setOpenTicket] = useState<OwnerTicket | null>(null);
  const [ticketMsgs, setTicketMsgs] = useState<OwnerTicketMessage[]>([]);
  const [replyText, setReplyText] = useState('');

  // Create modals
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const [tSubject, setTSubject] = useState('');
  const [tCategory, setTCategory] = useState('GENERAL');
  const [tMessage, setTMessage] = useState('');

  const [newServiceOpen, setNewServiceOpen] = useState(false);
  const [sType, setSType] = useState('ONBOARDING');
  const [sTitle, setSTitle] = useState('');
  const [sDetails, setSDetails] = useState('');

  const [newDataOpen, setNewDataOpen] = useState(false);
  const [dType, setDType] = useState('FULL_EXPORT');
  const [dReason, setDReason] = useState('');

  const [newSenderOpen, setNewSenderOpen] = useState(false);
  const [senderMask, setSenderMask] = useState('');
  const [senderSample, setSenderSample] = useState('');
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (isPreview || !isOwner) return;
    const [annR, tR, sR, dR, kR, mR] = await Promise.all([
      ownerOpsPost<{ announcements: OwnerAnnouncement[] }>('/api/owner/portal/ops/announcements/list'),
      ownerOpsPost<{ tickets: OwnerTicket[] }>('/api/owner/portal/ops/tickets/list'),
      ownerOpsPost<{ services: OwnerService[] }>('/api/owner/portal/ops/services/list'),
      ownerOpsPost<{ requests: OwnerDataRequest[] }>('/api/owner/portal/ops/data-requests/list'),
      ownerOpsPost<{ articles: OwnerKbArticle[] }>('/api/owner/portal/ops/kb/list'),
      ownerOpsPost<{ senderRequests: OwnerSmsSender[] }>('/api/owner/portal/ops/sms-senders/list'),
    ]);
    if (annR.ok && annR.data) setAnnouncements(annR.data.announcements || []);
    if (tR.ok && tR.data) setTickets(tR.data.tickets || []);
    if (sR.ok && sR.data) setServices(sR.data.services || []);
    if (dR.ok && dR.data) setDataReqs(dR.data.requests || []);
    if (kR.ok && kR.data) setKbArticles(kR.data.articles || []);
    if (mR.ok && mR.data) setSmsSenders(mR.data.senderRequests || []);
  }, [isPreview, isOwner]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const viewTicket = async (t: OwnerTicket) => {
    setOpenTicket(t);
    if (isPreview) return;
    const res = await ownerOpsPost<{ ticket: OwnerTicket; messages: OwnerTicketMessage[] }>(
      '/api/owner/portal/ops/tickets/detail',
      { ticketId: t.ticketId },
    );
    if (res.ok && res.data) {
      setOpenTicket(res.data.ticket);
      setTicketMsgs(res.data.messages || []);
    }
  };

  const submitTicket = async () => {
    if (isPreview) return toast.info(text('Preview mode: tickets save to live Control D1.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে টিকিট তৈরি হবে।'));
    setBusy(true);
    try {
      const res = await ownerOpsPost('/api/owner/portal/ops/tickets/create', {
        subject: tSubject.trim(),
        category: tCategory,
        priority: 'NORMAL',
        message: tMessage.trim(),
      });
      if (!res.ok) return toast.error(res.message || 'Could not create ticket');
      toast.success(text('Support ticket submitted.', 'সাপোর্ট টিকিট জমা হয়েছে।'));
      setNewTicketOpen(false);
      setTSubject('');
      setTMessage('');
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitReply = async () => {
    if (!openTicket || !replyText.trim() || isPreview) return;
    setBusy(true);
    try {
      const res = await ownerOpsPost('/api/owner/portal/ops/tickets/reply', {
        ticketId: openTicket.ticketId,
        body: replyText.trim(),
      });
      if (!res.ok) return toast.error(res.message || 'Could not post reply');
      setReplyText('');
      await viewTicket(openTicket);
    } finally {
      setBusy(false);
    }
  };

  const submitService = async () => {
    if (isPreview) return toast.info(text('Preview mode: service requests connect in live mode.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে সার্ভিস অনুরোধ যুক্ত হবে।'));
    setBusy(true);
    try {
      const res = await ownerOpsPost('/api/owner/portal/ops/services/create', {
        serviceType: sType,
        title: sTitle.trim(),
        details: sDetails.trim(),
      });
      if (!res.ok) return toast.error(res.message || 'Could not submit service request');
      toast.success(text('Service request submitted.', 'সার্ভিস অনুরোধ জমা হয়েছে।'));
      setNewServiceOpen(false);
      setSTitle('');
      setSDetails('');
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitDataReq = async () => {
    if (isPreview) return toast.info(text('Preview mode: data requests connect in live mode.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে ডেটা অনুরোধ যুক্ত হবে।'));
    setBusy(true);
    try {
      const res = await ownerOpsPost('/api/owner/portal/ops/data-requests/create', {
        requestType: dType,
        reason: dReason.trim(),
      });
      if (!res.ok) return toast.error(res.message || 'Could not submit data request');
      toast.success(text('Data request submitted.', 'ডেটা অনুরোধ জমা হয়েছে।'));
      setNewDataOpen(false);
      setDReason('');
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const submitSender = async () => {
    if (isPreview) return toast.info(text('Preview mode: Sender ID approval connects in live mode.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে Sender ID অনুমোদন যুক্ত হবে।'));
    setBusy(true);
    try {
      const res = await ownerOpsPost('/api/owner/portal/ops/sms-senders/request', {
        senderId: senderMask.trim(),
        sampleMessage: senderSample.trim(),
      });
      if (!res.ok) return toast.error(res.message || 'Could not submit Sender ID request');
      toast.success(text('SMS Sender ID request submitted for approval.', 'SMS Sender ID অনুমোদনের জন্য জমা হয়েছে।'));
      setNewSenderOpen(false);
      setSenderMask('');
      setSenderSample('');
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const isBn = language === 'Bangla';

  return (
    <div className="space-y-4" data-tenant-ops-section="">
      {/* Published Platform Announcements */}
      {announcements.length > 0 && (
        <section className="space-y-2 rounded-xl border border-teal-200 bg-teal-50/50 p-4 dark:border-teal-800 dark:bg-teal-950/30">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-200">
            <Megaphone className="size-4" aria-hidden="true" />
            <span>{text('Platform Announcements', 'প্ল্যাটফর্ম ঘোষণা')}</span>
          </div>
          <ul className="space-y-2">
            {announcements.map((a) => (
              <li key={a.announcementId} className="rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs">
                <p className="font-semibold text-ink">{isBn && a.titleBn ? a.titleBn : a.title}</p>
                <p className="mt-0.5 text-ink-600">{isBn && a.bodyBn ? a.bodyBn : a.body}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Ops Sub-Tabs */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
          <div className="flex flex-wrap gap-1.5">
            {[
              { id: 'tickets' as const, icon: LifeBuoy, label: text('Tickets', 'টিকিট') },
              { id: 'kb' as const, icon: BookOpen, label: text('Help Guides', 'হেল্প গাইড') },
              { id: 'services' as const, icon: Wrench, label: text('Services', 'সার্ভিস') },
              { id: 'data' as const, icon: DatabaseBackup, label: text('Data Requests', 'ডেটা অনুরোধ') },
              { id: 'sms' as const, icon: MessageSquareText, label: text('SMS Sender ID', 'SMS মাস্কিং') },
            ].map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                  tab === id
                    ? 'bg-teal-600 text-white'
                    : 'border border-border bg-background text-ink-700 hover:bg-ink-50'
                }`}
              >
                <Icon className="size-3.5" aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>

          {tab === 'tickets' && (
            <Button size="sm" onClick={() => setNewTicketOpen(true)}>
              <Plus className="size-3.5" />
              {text('New Ticket', 'নতুন টিকিট')}
            </Button>
          )}
          {tab === 'services' && (
            <Button size="sm" onClick={() => setNewServiceOpen(true)}>
              <Plus className="size-3.5" />
              {text('Request Service', 'সার্ভিস অনুরোধ')}
            </Button>
          )}
          {tab === 'data' && (
            <Button size="sm" onClick={() => setNewDataOpen(true)}>
              <Plus className="size-3.5" />
              {text('Request Export', 'ডেটা অনুরোধ')}
            </Button>
          )}
          {tab === 'sms' && (
            <Button size="sm" onClick={() => setNewSenderOpen(true)}>
              <Plus className="size-3.5" />
              {text('Apply Sender ID', 'Sender ID আবেদন')}
            </Button>
          )}
        </div>

        {tab === 'tickets' && (
          tickets.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-500">
              {text('No support tickets yet. Click "New Ticket" to contact HisabIQ Support.', 'এখনো কোনো টিকিট নেই। সাহায্যের জন্য "নতুন টিকিট" ক্লিক করুন।')}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {tickets.map((t) => (
                <li key={t.ticketId} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="font-mono font-semibold text-ink">{t.ticketNumber}</span>{' '}
                    <span className="font-medium text-ink">{t.subject}</span>
                    <p className="text-ink-500">{t.status} · {formatPortalDateTime(t.updatedAtMs)}</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => void viewTicket(t)}>
                    {text('Open Thread', 'বিস্তারিত')}
                  </Button>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'kb' && (
          kbArticles.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-500">
              {text('Published help guides will appear here.', 'প্রকাশিত হেল্প গাইড এখানে দেখা যাবে।')}
            </p>
          ) : (
            <div className="space-y-2.5">
              {kbArticles.map((a) => (
                <article key={a.articleId} className="rounded-lg border border-border bg-background p-3.5 text-xs">
                  <h3 className="font-semibold text-ink">{isBn && a.titleBn ? a.titleBn : a.title}</h3>
                  <p className="mt-1 whitespace-pre-wrap text-ink-600">{isBn && a.bodyBn ? a.bodyBn : a.body}</p>
                </article>
              ))}
            </div>
          )
        )}

        {tab === 'services' && (
          services.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-500">
              {text('Need onboarding, Excel import, or custom invoice setup? Submit a service request.', 'অনবোর্ডিং, এক্সেল ইমপোর্ট বা কাস্টম ইনভয়েস সেটআপের জন্য অনুরোধ করুন।')}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {services.map((s) => (
                <li key={s.serviceId} className="px-3.5 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{s.serviceNumber} · {s.title}</span>
                    <span className="rounded bg-ink-50 px-1.5 py-0.5 font-medium text-ink-700">{s.status}</span>
                  </div>
                  {s.resolutionNote && <p className="mt-0.5 text-ink-500">{s.resolutionNote}</p>}
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'data' && (
          dataReqs.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-500">
              {text('No data export or retention requests yet.', 'এখনো কোনো ডেটা এক্সপোর্ট অনুরোধ নেই।')}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {dataReqs.map((r) => (
                <li key={r.requestId} className="px-3.5 py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">{r.requestNumber} · {r.requestType}</span>
                    <span className="rounded bg-ink-50 px-1.5 py-0.5 font-medium text-ink-700">{r.status}</span>
                  </div>
                  <p className="mt-0.5 text-ink-500">{r.reason}</p>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'sms' && (
          smsSenders.length === 0 ? (
            <p className="py-4 text-center text-xs text-ink-500">
              {text('Apply for a custom 3–11 character alphanumeric SMS Sender ID.', 'কাস্টম ৩–১১ অক্ষরের SMS Sender ID-এর জন্য আবেদন করুন।')}
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {smsSenders.map((s) => (
                <li key={s.requestId} className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="font-mono font-semibold text-ink">{s.senderId}</span>
                    {s.decisionNote && <p className="text-ink-500">{s.decisionNote}</p>}
                  </div>
                  <span className="rounded bg-ink-50 px-1.5 py-0.5 font-medium text-ink-700">{s.status}</span>
                </li>
              ))}
            </ul>
          )
        )}
      </section>

      {/* Modals */}
      <Dialog open={newTicketOpen} onOpenChange={(v) => !v && setNewTicketOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogTitle>{text('New Support Ticket', 'নতুন সাপোর্ট টিকিট')}</DialogTitle>
          <DialogDescription>{text('Describe your question for the HisabIQ Support team.', 'আপনার সমস্যা বা প্রশ্ন বিস্তারিত লিখুন।')}</DialogDescription>
          <div className="mt-3 space-y-3 text-sm">
            <Input value={tSubject} onChange={(e) => setTSubject(e.target.value)} placeholder={text('Subject', 'বিষয়')} />
            <select value={tCategory} onChange={(e) => setTCategory(e.target.value)} className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink">
              <option value="GENERAL">General</option>
              <option value="BILLING_OR_SETUP">Billing or Setup</option>
              <option value="TECHNICAL">Technical</option>
              <option value="DATA_OR_BACKUP">Data or Backup</option>
            </select>
            <textarea value={tMessage} onChange={(e) => setTMessage(e.target.value)} rows={3} placeholder={text('Describe the issue…', 'বিস্তারিত লিখুন…')} className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-ink" />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setNewTicketOpen(false)}>Cancel</Button>
              <Button disabled={busy} onClick={() => void submitTicket()}>{text('Submit Ticket', 'জমা দিন')}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={openTicket !== null} onOpenChange={(v) => !v && setOpenTicket(null)}>
        <DialogContent className="max-w-lg">
          <DialogTitle>{openTicket ? `${openTicket.ticketNumber} · ${openTicket.subject}` : ''}</DialogTitle>
          <DialogDescription>{openTicket?.status || ''}</DialogDescription>
          <div className="mt-3 max-h-60 space-y-2 overflow-y-auto">
            {ticketMsgs.map((m) => (
              <div key={m.messageId} className="rounded-lg border border-border bg-background p-2.5 text-xs">
                <p className="font-semibold text-ink">{m.authorType === 'ADMIN' ? 'HisabIQ Support' : text('You', 'আপনি')}</p>
                <p className="mt-0.5 whitespace-pre-wrap text-ink-700">{m.body}</p>
              </div>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <Input value={replyText} onChange={(e) => setReplyText(e.target.value)} placeholder={text('Write a reply…', 'উত্তর লিখুন…')} />
            <Button disabled={busy || !replyText.trim()} onClick={() => void submitReply()}>
              <Send className="size-3.5" />
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={newServiceOpen} onOpenChange={(v) => !v && setNewServiceOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogTitle>{text('Request Onboarding / Setup Service', 'সার্ভিস অনুরোধ')}</DialogTitle>
          <DialogDescription>{text('Request assisted data migration, training, or custom invoice setup.', 'ডেটা মাইগ্রেশন, প্রশিক্ষণ বা কাস্টম ইনভয়েসের জন্য অনুরোধ করুন।')}</DialogDescription>
          <div className="mt-3 space-y-3 text-sm">
            <select value={sType} onChange={(e) => setSType(e.target.value)} className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink">
              <option value="ONBOARDING">Onboarding</option>
              <option value="DATA_MIGRATION">Data Migration</option>
              <option value="CUSTOM_INVOICE">Custom Invoice</option>
              <option value="TRAINING">Team Training</option>
            </select>
            <Input value={sTitle} onChange={(e) => setSTitle(e.target.value)} placeholder={text('Request title', 'শিরোনাম')} />
            <textarea value={sDetails} onChange={(e) => setSDetails(e.target.value)} rows={3} placeholder={text('Details…', 'বিস্তারিত…')} className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-ink" />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setNewServiceOpen(false)}>Cancel</Button>
              <Button disabled={busy} onClick={() => void submitService()}>{text('Submit', 'জমা দিন')}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={newDataOpen} onOpenChange={(v) => !v && setNewDataOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogTitle>{text('Submit Data Export Request', 'ডেটা অনুরোধ')}</DialogTitle>
          <DialogDescription>{text('Track full archive exports or backup copies.', 'সম্পূর্ণ ব্যাকআপ কপি বা ডেটা এক্সপোর্ট অনুরোধ করুন।')}</DialogDescription>
          <div className="mt-3 space-y-3 text-sm">
            <select value={dType} onChange={(e) => setDType(e.target.value)} className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink">
              <option value="FULL_EXPORT">Full Export</option>
              <option value="BACKUP_COPY">Backup Copy</option>
              <option value="RETENTION_REVIEW">Retention Review</option>
            </select>
            <textarea value={dReason} onChange={(e) => setDReason(e.target.value)} rows={3} placeholder={text('Reason…', 'কারণ লিখুন…')} className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-ink" />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setNewDataOpen(false)}>Cancel</Button>
              <Button disabled={busy} onClick={() => void submitDataReq()}>{text('Submit', 'জমা দিন')}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={newSenderOpen} onOpenChange={(v) => !v && setNewSenderOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogTitle>{text('Apply for SMS Sender ID', 'SMS Sender ID আবেদন')}</DialogTitle>
          <DialogDescription>{text('3–11 alphanumeric characters (A-Z, 0-9).', '৩–১১ অক্ষরের ইংরেজি বর্ণ/সংখ্যা দিন।')}</DialogDescription>
          <div className="mt-3 space-y-3 text-sm">
            <Input value={senderMask} onChange={(e) => setSenderMask(e.target.value)} placeholder="e.g. MYSHOP" />
            <textarea value={senderSample} onChange={(e) => setSenderSample(e.target.value)} rows={3} placeholder={text('Sample SMS text…', 'নমুনা এসএমএস…')} className="w-full rounded-lg border border-input bg-card p-2.5 text-sm text-ink" />
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setNewSenderOpen(false)}>Cancel</Button>
              <Button disabled={busy} onClick={() => void submitSender()}>{text('Apply', 'আবেদন করুন')}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
