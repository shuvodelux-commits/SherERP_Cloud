import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CalendarClock, CheckCircle2, RefreshCw, Sparkles, XCircle } from 'lucide-react';
import { adminToast as toast } from '../AdminToast';
import { Badge, Button, Card, LoadingList, Modal, PageTitle, SummaryStrip, Textarea } from '../AdminUi';
import {
  approvePlatformSignup,
  fetchPlatformSignups,
  fetchSaasInbox,
  formatAdminDate,
  formatAdminDateTime,
  formatBdtMinor,
  rejectPlatformSignup,
  verifySaasPayment,
  type AdminSignupItem,
  type SaasInboxResponse,
  type SaasPaymentItem,
} from '../adminApi';
import { CRM_STAGE_META } from '../crmApi';
import { useAdminShell } from '../AdminShell';

export function InboxPage() {
  const navigate = useNavigate();
  const { refreshShell } = useAdminShell();
  const [loading, setLoading] = useState(true);
  const [inbox, setInbox] = useState<SaasInboxResponse | null>(null);
  const [signups, setSignups] = useState<AdminSignupItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<{ kind: 'signup' | 'payment'; id: string; label: string } | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [inboxRes, signupRes] = await Promise.all([
        fetchSaasInbox(),
        fetchPlatformSignups({ statusFilter: 'PENDING', limit: 50 }),
      ]);
      if (inboxRes.ok && inboxRes.data) setInbox(inboxRes.data);
      if (signupRes.ok && signupRes.data) setSignups(signupRes.data.signups || []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onApproveSignup = async (item: AdminSignupItem) => {
    setBusyId(item.signupId);
    try {
      const res = await approvePlatformSignup(item.signupId);
      if (!res.ok) {
        toast.error(res.error || 'Could not approve signup');
        return;
      }
      toast.success(`Approved ${item.businessName} and provisioned shop slot.`);
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusyId(null);
    }
  };

  const onApprovePayment = async (p: SaasPaymentItem) => {
    setBusyId(p.id);
    try {
      const res = await verifySaasPayment({ paymentId: p.id, decision: 'APPROVE' });
      if (!res.ok) {
        toast.error(res.error || 'Could not verify payment');
        return;
      }
      toast.success(`Verified ${p.paymentNumber} (${p.trxId}) and activated benefits.`);
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusyId(null);
    }
  };

  const confirmReject = async () => {
    if (!rejectTarget) return;
    setBusyId(rejectTarget.id);
    try {
      const res =
        rejectTarget.kind === 'signup'
          ? await rejectPlatformSignup(rejectTarget.id, rejectReason.trim() || 'Declined during review')
          : await verifySaasPayment({
              paymentId: rejectTarget.id,
              decision: 'REJECT',
              rejectionReason: rejectReason.trim() || 'Could not match TrxID to statement',
            });
      if (!res.ok) {
        toast.error(res.error || 'Rejection failed');
        return;
      }
      toast.success(`Rejected ${rejectTarget.label}`);
      setRejectTarget(null);
      setRejectReason('');
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusyId(null);
    }
  };

  const counts = inbox?.counts;
  const payments = inbox?.pendingPayments ?? [];
  const recentDemoLeads = inbox?.recentDemoLeads ?? [];
  const dueFollowupLeads = inbox?.dueFollowupLeads ?? [];

  return (
    <div className="space-y-4">
      <PageTitle
        title="My work"
        bn="আজকের কাজ"
        description="Live queue from Control D1: pending business signups, manual payment verifications, refunds, and support consent requests."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />

      <SummaryStrip
        items={[
          { label: 'Pending signups', value: counts?.pendingSignups ?? signups.length, tone: (counts?.pendingSignups ?? 0) > 0 ? 'warning' : undefined },
          { label: 'Payments to verify', value: counts?.pendingPayments ?? payments.length, tone: (counts?.pendingPayments ?? 0) > 0 ? 'warning' : undefined },
          { label: 'Refunds requested', value: counts?.pendingRefunds ?? 0 },
          { label: 'Support requests / active', value: `${counts?.pendingSupportRequests ?? 0} / ${counts?.activeSupportSessions ?? 0}` },
        ]}
      />

      <Card>
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">Pending Business Signups</h2>
            <p className="text-xs text-ink-500">Approving reserves a Shop UUID, initializes a pool D1 slot, and starts a trial subscription.</p>
          </div>
          <Badge tone={signups.length ? 'warning' : 'success'}>{signups.length} pending</Badge>
        </div>
        {loading ? (
          <LoadingList rows={3} />
        ) : signups.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
            <CheckCircle2 className="size-7 text-teal-600" aria-hidden="true" />
            <p className="text-sm font-medium text-ink">All signup applications reviewed.</p>
          </div>
        ) : (
          <ul className="divide-y divide-ink-100">
            {signups.map((item) => (
              <li key={item.signupId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{item.businessName}</span>
                    <Badge tone="neutral">{item.businessCategory}</Badge>
                    {typeof item.trialDays === 'number' && item.trialDays > 0 && (
                      <Badge tone="info">{item.trialDays}-Day Free Trial</Badge>
                    )}
                    {item.source === 'interactive-demo' && <Badge tone="teal">From Demo</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    {item.gmail} · {item.mobile} · {formatAdminDateTime(item.createdAtMs)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    kind="primary"
                    disabled={busyId === item.signupId}
                    onClick={() => void onApproveSignup(item)}
                  >
                    Approve &amp; Provision
                  </Button>
                  <Button
                    kind="danger"
                    disabled={busyId === item.signupId}
                    onClick={() => {
                      setRejectTarget({ kind: 'signup', id: item.signupId, label: item.businessName });
                      setRejectReason('');
                    }}
                  >
                    <XCircle className="size-4" />
                    Reject
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">Pending Payment Proofs</h2>
            <p className="text-xs text-ink-500">Atomic CAS verification: approving activates plan renewal, SMS credits, or feature grants once.</p>
          </div>
          <Link to="/saas/payments" className="text-xs font-medium text-teal-700 hover:underline">
            Open full queue
          </Link>
        </div>
        {loading ? (
          <LoadingList rows={3} />
        ) : payments.length === 0 ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-8 text-center">
            <CheckCircle2 className="size-7 text-teal-600" aria-hidden="true" />
            <p className="text-sm font-medium text-ink">No payment proofs waiting for verification.</p>
          </div>
        ) : (
          <ul className="divide-y divide-ink-100">
            {payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{p.paymentNumber}</span>
                    <Badge tone="warning">{p.method}</Badge>
                    <span className="font-mono text-xs text-ink-700">{p.trxId}</span>
                    <span className="font-semibold text-ink">{formatBdtMinor(p.amountMinor)}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-500">
                    Sender: {p.senderNumber || '—'} · Submitted {formatAdminDateTime(p.createdAtMs)}
                    {p.shopId && (
                      <>
                        {' · '}
                        <Link to={`/saas/tenants/${p.shopId}`} className="text-teal-700 hover:underline">
                          View shop
                        </Link>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button kind="primary" disabled={busyId === p.id} onClick={() => void onApprovePayment(p)}>
                    Verify &amp; Approve
                  </Button>
                  <Button
                    kind="danger"
                    disabled={busyId === p.id}
                    onClick={() => {
                      setRejectTarget({ kind: 'payment', id: p.id, label: p.paymentNumber });
                      setRejectReason('');
                    }}
                  >
                    Reject
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-teal-600" aria-hidden="true" />
              <div>
                <h2 className="text-[14px] font-semibold text-ink">Recent Demo &amp; Trial Leads</h2>
                <p className="text-xs text-ink-500">Auto-collected from interactive demo &amp; signup funnel</p>
              </div>
            </div>
            <Link to="/saas/crm" className="text-xs font-medium text-teal-700 hover:underline dark:text-teal-300">
              Open CRM
            </Link>
          </div>
          {loading ? (
            <LoadingList rows={2} />
          ) : recentDemoLeads.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-ink-500">
              No recent demo registrations yet.
            </div>
          ) : (
            <ul className="divide-y divide-ink-100">
              {recentDemoLeads.slice(0, 5).map((lead) => (
                <li key={lead.leadId} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-ink">{lead.shopName}</span>
                      <Badge tone="teal">{CRM_STAGE_META[lead.stage]?.label ?? lead.stage}</Badge>
                    </div>
                    <p className="truncate text-[11px] text-ink-500">
                      {lead.ownerName || 'Owner'} · {lead.mobileKey || lead.gmail || '—'}
                    </p>
                  </div>
                  <Button
                    onClick={() => navigate('/saas/crm', { state: { openLeadId: lead.leadId } })}
                    className="h-8 px-2.5 text-xs"
                  >
                    Open
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <div className="flex items-center justify-between border-b border-ink-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <CalendarClock className="size-4 text-warning" aria-hidden="true" />
              <div>
                <h2 className="text-[14px] font-semibold text-ink">Today &amp; Overdue Follow-Ups</h2>
                <p className="text-xs text-ink-500">Scheduled merchant callbacks &amp; outreach reminders</p>
              </div>
            </div>
            <Badge tone={(counts?.dueFollowups ?? dueFollowupLeads.length) > 0 ? 'warning' : 'success'}>
              {counts?.dueFollowups ?? dueFollowupLeads.length} due
            </Badge>
          </div>
          {loading ? (
            <LoadingList rows={2} />
          ) : dueFollowupLeads.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-ink-500">
              No overdue or today follow-ups.
            </div>
          ) : (
            <ul className="divide-y divide-ink-100">
              {dueFollowupLeads.slice(0, 5).map((lead) => (
                <li key={lead.leadId} className="flex items-center justify-between gap-2 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-ink">{lead.shopName}</span>
                      <Badge tone="warning">Due {formatAdminDate(lead.nextFollowupAtMs)}</Badge>
                    </div>
                    <p className="truncate text-[11px] text-ink-500">
                      {lead.ownerName || 'Owner'} · {lead.mobileKey || lead.gmail || '—'}
                    </p>
                  </div>
                  <Button
                    kind="primary"
                    onClick={() => navigate('/saas/crm', { state: { openLeadId: lead.leadId } })}
                    className="h-8 px-2.5 text-xs"
                  >
                    Follow up
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {rejectTarget && (
        <Modal
          title={`Reject ${rejectTarget.label}`}
          onClose={() => setRejectTarget(null)}
          footer={
            <>
              <Button onClick={() => setRejectTarget(null)}>Cancel</Button>
              <Button kind="danger" disabled={busyId !== null} onClick={() => void confirmReject()}>
                Confirm Reject
              </Button>
            </>
          }
        >
          <Textarea
            value={rejectReason}
            onChange={setRejectReason}
            placeholder="Reason for rejection (allows owner to resubmit corrected payment TrxID)…"
          />
        </Modal>
      )}
    </div>
  );
}
