import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  History,
  KeyRound,
  Lock,
  Phone,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import {
  approveOwnerSupportRequest,
  fetchOwnerSupportAudit,
  fetchOwnerSupportRequests,
  formatPortalDateTime,
  rejectOwnerSupportRequest,
  revokeOwnerSupportRequest,
  type OwnerActiveSupportSession,
  type OwnerSupportAuditEvent,
  type OwnerSupportRequestItem,
} from '../integration/tenant-portal-client.ts';
import { useTenantPortal } from './TenantPortalProvider';
import { TenantOpsSection } from './TenantOpsSection';

const REQ_BADGE: Record<string, string> = {
  PENDING: 'bg-warning-bg text-warning',
  APPROVED: 'bg-success-bg text-success',
  REJECTED: 'bg-danger-bg text-danger',
  REVOKED: 'bg-ink-50 text-ink-600',
  EXPIRED: 'bg-ink-50 text-ink-500',
};

export function TenantSupportPage({ embedded = false }: { embedded?: boolean }) {
  const { text } = useUiCopy();
  const { isPreview, isOwner, staffDenied, data } = useTenantPortal();

  const [requests, setRequests] = useState<readonly OwnerSupportRequestItem[]>([]);
  const [activeSessions, setActiveSessions] = useState<readonly OwnerActiveSupportSession[]>([]);
  const [auditEvents, setAuditEvents] = useState<readonly OwnerSupportAuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [portalDisabled, setPortalDisabled] = useState(false);
  const [auditUnavailable, setAuditUnavailable] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (isPreview) {
      setRequests([]);
      setActiveSessions([]);
      setAuditEvents([]);
      setPortalDisabled(false);
      setAuditUnavailable(false);
      return;
    }
    if (!isOwner) return;
    setLoading(true);
    try {
      const [reqRes, audRes] = await Promise.all([
        fetchOwnerSupportRequests({ limit: 50 }),
        fetchOwnerSupportAudit(),
      ]);
      if (reqRes.ok && reqRes.data) {
        setRequests(reqRes.data.requests || []);
        setActiveSessions(reqRes.data.activeSessions || []);
        setPortalDisabled(false);
      } else if (reqRes.status === 404) {
        setPortalDisabled(true);
      }
      if (audRes.ok && audRes.data && Array.isArray(audRes.data.events)) {
        setAuditEvents(audRes.data.events);
        setAuditUnavailable(false);
      } else {
        setAuditUnavailable(true);
      }
    } finally {
      setLoading(false);
    }
  }, [isPreview, isOwner]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const act = async (
    requestId: string,
    action: 'approve' | 'reject' | 'revoke',
  ) => {
    setBusyId(requestId);
    try {
      const res =
        action === 'approve'
          ? await approveOwnerSupportRequest(requestId)
          : action === 'reject'
            ? await rejectOwnerSupportRequest(requestId)
            : await revokeOwnerSupportRequest(requestId);
      if (!res.ok) {
        toast.error(res.message || text('Could not update support access.', 'সাপোর্ট অনুমতি আপডেট করা যায়নি।'));
        return;
      }
      toast.success(
        action === 'approve'
          ? text('Support access approved (read-only). You can revoke anytime.', 'সাপোর্ট অ্যাক্সেস অনুমোদিত হয়েছে। যেকোনো সময় বাতিল করতে পারবেন।')
          : action === 'reject'
            ? text('Support access request declined.', 'সাপোর্ট অনুরোধ প্রত্যাখ্যান করা হয়েছে।')
            : text('Support access revoked immediately.', 'সাপোর্ট অ্যাক্সেস তাৎক্ষণিকভাবে বন্ধ করা হয়েছে।'),
      );
      await loadAll();
    } finally {
      setBusyId(null);
    }
  };

  if (staffDenied) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-center shadow-card" data-support-staff-denied="">
        <Lock className="mx-auto size-7 text-ink-400" aria-hidden="true" />
        <h2 className="mt-2 text-base font-semibold text-ink">
          {text('Owner Consent Required', 'মালিকের অনুমতি প্রয়োজন')}
        </h2>
        <p className="mt-1 text-xs text-ink-500">
          {text(
            'Only the Business Owner can approve, revoke, or audit remote support access sessions.',
            'শুধুমাত্র ব্যবসার মালিক রিমোট সাপোর্ট অনুমতি দিতে বা বাতিল করতে পারেন।',
          )}
        </p>
      </div>
    );
  }

  const contact = data?.settings.support_contact || {};

  return (
    <div className="space-y-5" data-tenant-support-page="">
      {!embedded && (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-ink">
              {text('Support & Remote Access', 'সাপোর্ট ও রিমোট অ্যাক্সেস')}
            </h1>
            <p className="mt-0.5 text-xs text-ink-500">
              {text(
                'Approve or revoke 30-minute read-only support requests and review your shop’s support activity log.',
                '৩০ মিনিটের সাপোর্ট অ্যাক্সেস অনুরোধ অনুমোদন বা বাতিল করুন এবং সাপোর্ট ইতিহাস দেখুন।',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/app/subscription"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-ink hover:bg-ink-50"
            >
              <CreditCard className="size-4 text-teal-600" aria-hidden="true" />
              {text('Subscription & Billing', 'সাবস্ক্রিপশন ও বিলিং')}
            </Link>
            <Button size="sm" variant="outline" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {text('Refresh', 'রিফ্রেশ')}
            </Button>
          </div>
        </header>
      )}

      {/* Support Contact Card */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-card">
        <div className="flex items-start gap-3">
          <Phone className="mt-0.5 size-5 shrink-0 text-teal-600" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-ink">
              {text('HisabIQ Support Desk', 'হিসাবIQ সাপোর্ট ডেস্ক')}
            </h2>
            <p className="mt-0.5 text-xs text-ink-500">
              {contact.phone || '+880 1700-000000'}
              {contact.hours ? ` · ${contact.hours}` : ''}
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-md bg-teal-50 px-2.5 py-1 text-xs font-medium text-teal-800 dark:bg-teal-950/70 dark:text-teal-200">
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          {text('Read-Only Support · Zero Financial Edits', 'শুধুমাত্র দেখার অ্যাক্সেস · কোনো আর্থিক পরিবর্তন নয়')}
        </span>
      </section>

      {/* Active Support Sessions */}
      {activeSessions.length > 0 && (
        <section
          className="space-y-2.5 rounded-xl border border-teal-300 bg-teal-50/60 p-4 dark:border-teal-800 dark:bg-teal-950/40"
          data-active-support-sessions=""
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-teal-900 dark:text-teal-100">
            <Clock className="size-4" aria-hidden="true" />
            <span>{text('Active Support Session in Progress', 'সাপোর্ট সেশন চালু আছে')}</span>
          </div>
          {activeSessions.map((sess) => (
            <div
              key={sess.sessionId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-teal-200 bg-card px-3.5 py-2.5 text-xs dark:border-teal-800"
            >
              <div className="min-w-0">
                <p className="font-medium text-ink">
                  {sess.actor} · {sess.reason}
                </p>
                <p className="mt-0.5 text-ink-500">
                  {text(
                    `Started ${formatPortalDateTime(sess.startedAtMs)} · Expires ${formatPortalDateTime(sess.expiresAtMs)}`,
                    `শুরু ${formatPortalDateTime(sess.startedAtMs)} · শেষ ${formatPortalDateTime(sess.expiresAtMs)}`,
                  )}
                </p>
              </div>
              {sess.requestId && (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={busyId === sess.requestId}
                  onClick={() => void act(sess.requestId!, 'revoke')}
                  data-revoke-session-btn={sess.requestId}
                >
                  <XCircle className="size-4" aria-hidden="true" />
                  {text('Revoke Now', 'এখনই বন্ধ করুন')}
                </Button>
              )}
            </div>
          ))}
        </section>
      )}

      {/* Consent Requests */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card" data-support-requests-section="">
        <div className="flex items-center gap-2">
          <KeyRound className="size-4 text-teal-600" aria-hidden="true" />
          <h2 className="text-[15px] font-semibold text-ink">
            {text('Support Access Consent Requests', 'সাপোর্ট অ্যাক্সেস অনুরোধ')}
          </h2>
        </div>

        {portalDisabled ? (
          <p className="text-xs text-ink-500">
            {text('Support consent requests are currently disabled on this environment.', 'এই সার্ভারে সাপোর্ট অনুরোধ চালু নেই।')}
          </p>
        ) : requests.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-ink-500">
            {isPreview
              ? text('Preview mode: incoming support access requests from HisabIQ Support appear here with Approve / Decline / Revoke controls.', 'প্রিভিউ মোড: হিসাবIQ সাপোর্ট থেকে পাঠানো অ্যাক্সেস অনুরোধ এখানে দেখা যাবে।')
              : text('No support access requests for this business.', 'এই ব্যবসার জন্য কোনো সাপোর্ট অ্যাক্সেস অনুরোধ নেই।')}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {requests.map((req) => (
              <li key={req.requestId} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-xs">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{req.reason}</span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${REQ_BADGE[req.effectiveStatus] || 'bg-ink-50 text-ink-600'}`}
                    >
                      {req.effectiveStatus}
                    </span>
                  </div>
                  <p className="mt-0.5 text-ink-500">
                    {text(`Requested ${formatPortalDateTime(req.requestedAtMs)}`, `অনুরোধের সময়: ${formatPortalDateTime(req.requestedAtMs)}`)}
                    {req.effectiveStatus === 'PENDING'
                      ? ` · ${text(`Expires ${formatPortalDateTime(req.requestExpiresAtMs)}`, `মেয়াদ ${formatPortalDateTime(req.requestExpiresAtMs)}`)}`
                      : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {req.effectiveStatus === 'PENDING' && (
                    <>
                      <Button
                        size="sm"
                        disabled={busyId === req.requestId}
                        onClick={() => void act(req.requestId, 'approve')}
                        data-approve-support-btn={req.requestId}
                      >
                        <CheckCircle2 className="size-4" aria-hidden="true" />
                        {text('Approve', 'অনুমোদন')}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyId === req.requestId}
                        onClick={() => void act(req.requestId, 'reject')}
                        data-reject-support-btn={req.requestId}
                      >
                        {text('Decline', 'প্রত্যাখ্যান')}
                      </Button>
                    </>
                  )}
                  {req.effectiveStatus === 'APPROVED' && (
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={busyId === req.requestId}
                      onClick={() => void act(req.requestId, 'revoke')}
                      data-revoke-support-btn={req.requestId}
                    >
                      {text('Revoke Access', 'অ্যাক্সেস বাতিল')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Sanitized Support Audit Log */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card" data-support-audit-section="">
        <div className="flex items-center gap-2">
          <History className="size-4 text-teal-600" aria-hidden="true" />
          <h2 className="text-[15px] font-semibold text-ink">
            {text('Support Activity Log', 'সাপোর্ট কার্যক্রমের ইতিহাস')}
          </h2>
        </div>

        {auditUnavailable ? (
          <p className="text-xs text-ink-500">
            {text('Support activity audit readback is currently disabled on this server.', 'সাপোর্ট অডিট লগ বর্তমানে এই সার্ভারে বন্ধ আছে।')}
          </p>
        ) : auditEvents.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-xs text-ink-500">
            {text('No recorded support visits for this business.', 'এই ব্যবসায় কোনো সাপোর্ট ভিজিট রেকর্ড নেই।')}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {auditEvents.map((ev, idx) => (
              <li key={`${ev.operationId}-${ev.eventAtMs}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="mr-2 rounded bg-ink-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-700">
                    {ev.eventType}
                  </span>
                  <span className="font-medium text-ink">{ev.reason}</span>
                  <span className="ml-2 text-ink-500">· {ev.actor}</span>
                </div>
                <span className="whitespace-nowrap text-ink-500">{formatPortalDateTime(ev.eventAtMs)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <TenantOpsSection />
    </div>
  );
}
