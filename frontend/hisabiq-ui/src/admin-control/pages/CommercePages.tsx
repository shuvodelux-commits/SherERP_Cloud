import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { adminToast as toast } from '../AdminToast';
import { Badge, Button, Card, EmptyRow, Field, Input, Modal, PageTitle, Select, SummaryStrip, Tabs, Textarea, td, th } from '../AdminUi';
import {
  adjustSaasSmsCredits,
  createSaasInvoice,
  createSaasRefund,
  deleteSaasCatalogItem,
  fetchSaasCatalog,
  fetchSaasInvoices,
  fetchSaasPayments,
  fetchSaasRefunds,
  fetchSaasShops,
  fetchSaasSmsLedger,
  formatAdminDate,
  formatAdminDateTime,
  formatBdtMinor,
  processSaasRefund,
  upsertSaasCatalogItem,
  verifySaasPayment,
  type SaasAddonItem,
  type SaasInvoiceItem,
  type SaasOfferItem,
  type SaasPaymentItem,
  type SaasPlanItem,
  type SaasRefundItem,
  type SaasShopListItem,
  type SaasSmsEntry,
} from '../adminApi';
import { useAdminShell } from '../AdminShell';
import { SmsSenderApprovalsPanel } from './SecondaryOpsPages';

export function SubscriptionsPage() {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [shops, setShops] = useState<SaasShopListItem[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSaasShops({
        statusFilter: statusFilter === 'ALL' ? undefined : statusFilter,
        limit: 100,
      });
      if (res.ok && res.data) setShops(res.data.shops || []);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <PageTitle
        title="Subscriptions"
        bn="সাবস্ক্রিপশন"
        description="Owner-account subscription states (TRIAL, ACTIVE, GRACE, EXPIRED) and per-shop PLAN_FROZEN locks."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />
      <Card>
        <Tabs
          label="Subscription status"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[
            { id: 'ALL', label: 'All' },
            { id: 'ACTIVE', label: 'Active' },
            { id: 'TRIAL', label: 'Trial' },
            { id: 'GRACE', label: 'Grace' },
            { id: 'EXPIRED', label: 'Expired' },
          ]}
        />
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Business</th>
                <th className={th}>Owner Account</th>
                <th className={th}>Plan</th>
                <th className={th}>Status</th>
                <th className={th}>Billing Lock</th>
                <th className={th}>Ends</th>
              </tr>
            </thead>
            <tbody>
              {shops.length === 0 ? (
                <EmptyRow cols={6} text={loading ? 'Loading subscriptions…' : 'No subscriptions found.'} />
              ) : (
                shops.map((s) => (
                  <tr key={s.shopId} className="border-b border-ink-100 last:border-0">
                    <td className={td}>
                      <Link to={`/saas/tenants/${s.shopId}`} className="font-medium text-ink hover:text-teal-700 hover:underline">
                        {s.businessName}
                      </Link>
                    </td>
                    <td className={td}>{s.ownerEmail || '—'}</td>
                    <td className={td}>{s.planCode}</td>
                    <td className={td}>
                      <Badge tone={s.subscriptionStatus === 'ACTIVE' ? 'success' : s.subscriptionStatus === 'EXPIRED' ? 'danger' : 'warning'} dot>
                        {s.subscriptionStatus}
                      </Badge>
                    </td>
                    <td className={td}>
                      <Badge tone={s.billingState === 'PLAN_FROZEN' ? 'warning' : 'success'}>{s.billingState}</Badge>
                    </td>
                    <td className={td}>{formatAdminDate(s.endsAtMs)}</td>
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

export function InvoicesPage() {
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [invoices, setInvoices] = useState<SaasInvoiceItem[]>([]);
  const [shops, setShops] = useState<SaasShopListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [shopId, setShopId] = useState('');
  const [kind, setKind] = useState('PLAN_RENEWAL');
  const [planCode, setPlanCode] = useState('PRO');
  const [months, setMonths] = useState('1');
  const [offerCode, setOfferCode] = useState('');
  const [description, setDescription] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [invRes, shopRes] = await Promise.all([
        fetchSaasInvoices({ status: statusFilter === 'ALL' ? undefined : statusFilter, limit: 100 }),
        fetchSaasShops({ limit: 100 }),
      ]);
      if (invRes.ok && invRes.data) setInvoices(invRes.data.invoices || []);
      if (shopRes.ok && shopRes.data) {
        setShops(shopRes.data.shops || []);
        if (!shopId && shopRes.data.shops[0]) setShopId(shopRes.data.shops[0].shopId);
      }
    } finally {
      setLoading(false);
    }
  }, [statusFilter, shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreate = async () => {
    if (!shopId) return toast.error('Select a shop first.');
    const res = await createSaasInvoice({
      shopId,
      kind,
      planCode: kind.startsWith('PLAN_') ? planCode : undefined,
      months: Number(months) || 1,
      offerCode: offerCode.trim() || undefined,
      description: description.trim() || `${planCode} ${kind} (${months}m)`,
    });
    if (!res.ok) return toast.error(res.error || 'Could not create invoice');
    toast.success(`Created invoice ${res.data?.invoice?.invoiceNumber || ''}`);
    setCreating(false);
    await load();
  };

  return (
    <div className="space-y-4">
      <PageTitle
        title="Invoices"
        bn="ইনভয়েস"
        description="Live Control D1 SaaS invoices with server-computed plan pricing and offer validation."
        actions={
          <>
            <Button kind="primary" onClick={() => setCreating(true)}>
              <Plus className="size-4" />
              Create Invoice
            </Button>
            <Button onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </>
        }
      />
      <Card>
        <Tabs
          label="Invoice status"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[
            { id: 'ALL', label: 'All' },
            { id: 'UNPAID', label: 'Unpaid' },
            { id: 'VERIFICATION_PENDING', label: 'Pending Verify' },
            { id: 'PAID', label: 'Paid' },
            { id: 'REFUNDED', label: 'Refunded' },
          ]}
        />
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Invoice #</th>
                <th className={th}>Kind / Plan</th>
                <th className={th}>Amount</th>
                <th className={th}>Status</th>
                <th className={th}>Created</th>
              </tr>
            </thead>
            <tbody>
              {invoices.length === 0 ? (
                <EmptyRow cols={5} text={loading ? 'Loading invoices…' : 'No invoices found.'} />
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} font-mono text-xs font-medium`}>{inv.invoiceNumber}</td>
                    <td className={td}>
                      <span className="font-medium text-ink">{inv.kind}</span>
                      <span className="block text-xs text-ink-500">{inv.description}</span>
                    </td>
                    <td className={`${td} font-semibold`}>{formatBdtMinor(inv.amountMinor)}</td>
                    <td className={td}>
                      <Badge tone={inv.status === 'PAID' ? 'success' : inv.status === 'VERIFICATION_PENDING' ? 'warning' : 'neutral'}>
                        {inv.status}
                      </Badge>
                    </td>
                    <td className={`${td} text-xs text-ink-500`}>{formatAdminDateTime(inv.createdAtMs)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {creating && (
        <Modal
          title="Create SaaS Invoice"
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button onClick={() => setCreating(false)}>Cancel</Button>
              <Button kind="primary" onClick={() => void onCreate()}>Create Invoice</Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Shop">
              <Select
                value={shopId}
                onChange={setShopId}
                options={shops.map((s) => ({ value: s.shopId, label: `${s.businessName} (${s.ownerEmail})` }))}
              />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Kind">
                <Select value={kind} onChange={setKind} options={['PLAN_RENEWAL', 'PLAN_UPGRADE', 'SMS_PACK', 'ADDON', 'MANUAL']} />
              </Field>
              <Field label="Plan">
                <Select value={planCode} onChange={setPlanCode} options={['FREE', 'COUNTER', 'PRO', 'PLUS']} />
              </Field>
              <Field label="Months">
                <Input type="number" min={1} value={months} onChange={setMonths} />
              </Field>
            </div>
            <Field label="Offer Code (optional)">
              <Input value={offerCode} onChange={setOfferCode} placeholder="LAUNCH20" />
            </Field>
            <Field label="Description">
              <Input value={description} onChange={setDescription} placeholder="Pro Plan Renewal (1 month)" />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function PaymentsPage() {
  const { refreshShell } = useAdminShell();
  const [statusFilter, setStatusFilter] = useState('VERIFICATION_PENDING');
  const [payments, setPayments] = useState<SaasPaymentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectItem, setRejectItem] = useState<SaasPaymentItem | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSaasPayments({
        status: statusFilter === 'ALL' ? undefined : statusFilter,
        limit: 100,
      });
      if (res.ok && res.data) setPayments(res.data.payments || []);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const onApprove = async (p: SaasPaymentItem) => {
    setBusyId(p.id);
    try {
      const res = await verifySaasPayment({ paymentId: p.id, decision: 'APPROVE' });
      if (!res.ok) return toast.error(res.error || 'Verification failed');
      toast.success(`Approved ${p.paymentNumber} (${p.trxId}).`);
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusyId(null);
    }
  };

  const onReject = async () => {
    if (!rejectItem) return;
    setBusyId(rejectItem.id);
    try {
      const res = await verifySaasPayment({
        paymentId: rejectItem.id,
        decision: 'REJECT',
        rejectionReason: reason.trim() || 'Statement mismatch',
      });
      if (!res.ok) return toast.error(res.error || 'Reject failed');
      toast.success(`Rejected ${rejectItem.paymentNumber}; invoice reopened for resubmission.`);
      setRejectItem(null);
      setReason('');
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <PageTitle
        title="Payment verification"
        bn="পেমেন্ট যাচাই"
        description="Atomic CAS verification of manual bKash, Nagad, Rocket, and Bank TrxID submissions."
        actions={
          <Button onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        }
      />
      <Card>
        <Tabs
          label="Payment status"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[
            { id: 'VERIFICATION_PENDING', label: 'Pending Verification' },
            { id: 'APPROVED', label: 'Approved' },
            { id: 'REJECTED', label: 'Rejected' },
            { id: 'ALL', label: 'All' },
          ]}
        />
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Payment #</th>
                <th className={th}>Channel &amp; TrxID</th>
                <th className={th}>Sender</th>
                <th className={th}>Amount</th>
                <th className={th}>Status</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {payments.length === 0 ? (
                <EmptyRow cols={6} text={loading ? 'Loading payments…' : 'No payments in this queue.'} />
              ) : (
                payments.map((p) => (
                  <tr key={p.id} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} font-mono text-xs`}>{p.paymentNumber}</td>
                    <td className={td}>
                      <Badge tone="info">{p.method}</Badge>{' '}
                      <span className="font-mono text-xs font-medium">{p.trxId}</span>
                    </td>
                    <td className={td}>{p.senderNumber || '—'}</td>
                    <td className={`${td} font-semibold`}>{formatBdtMinor(p.amountMinor)}</td>
                    <td className={td}>
                      <Badge tone={p.status === 'APPROVED' ? 'success' : p.status === 'REJECTED' ? 'danger' : 'warning'}>
                        {p.status}
                      </Badge>
                    </td>
                    <td className={td}>
                      {p.status === 'VERIFICATION_PENDING' ? (
                        <div className="flex gap-1.5">
                          <Button kind="primary" disabled={busyId === p.id} onClick={() => void onApprove(p)}>
                            Approve
                          </Button>
                          <Button kind="danger" disabled={busyId === p.id} onClick={() => setRejectItem(p)}>
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-500">{formatAdminDateTime(p.verifiedAtMs)}</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
      {rejectItem && (
        <Modal
          title={`Reject ${rejectItem.paymentNumber}`}
          onClose={() => setRejectItem(null)}
          footer={
            <>
              <Button onClick={() => setRejectItem(null)}>Cancel</Button>
              <Button kind="danger" onClick={() => void onReject()}>Reject Proof</Button>
            </>
          }
        >
          <Textarea value={reason} onChange={setReason} placeholder="Why could this TrxID not be verified?" />
        </Modal>
      )}
    </div>
  );
}

export function RefundsPage() {
  const { refreshShell } = useAdminShell();
  const [refunds, setRefunds] = useState<SaasRefundItem[]>([]);
  const [approvedPayments, setApprovedPayments] = useState<SaasPaymentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [paymentId, setPaymentId] = useState('');
  const [amountTaka, setAmountTaka] = useState('');
  const [method, setMethod] = useState('BKASH');
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [refRes, payRes] = await Promise.all([
        fetchSaasRefunds({ limit: 100 }),
        fetchSaasPayments({ status: 'APPROVED', limit: 50 }),
      ]);
      if (refRes.ok && refRes.data) setRefunds(refRes.data.refunds || []);
      if (payRes.ok && payRes.data) {
        setApprovedPayments(payRes.data.payments || []);
        if (!paymentId && payRes.data.payments[0]) setPaymentId(payRes.data.payments[0].id);
      }
    } finally {
      setLoading(false);
    }
  }, [paymentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const onCreate = async () => {
    const minor = Math.round(Number(amountTaka) * 100);
    if (!paymentId || !Number.isSafeInteger(minor) || minor <= 0) {
      return toast.error('Choose an approved payment and enter a valid BDT amount.');
    }
    const res = await createSaasRefund({
      paymentId,
      amountMinor: minor,
      method,
      reason: reason.trim() || 'Admin refund request',
    });
    if (!res.ok) return toast.error(res.error || 'Refund creation failed (check cumulative refund cap).');
    toast.success(`Created refund ${res.data?.refund?.refundNumber || ''}`);
    setCreating(false);
    await Promise.all([load(), refreshShell()]);
  };

  const onProcess = async (refundId: string, decision: 'COMPLETE' | 'REJECT') => {
    const res = await processSaasRefund({ refundId, decision });
    if (!res.ok) return toast.error(res.error || 'Could not process refund');
    toast.success(`Refund marked ${decision}.`);
    await Promise.all([load(), refreshShell()]);
  };

  return (
    <div className="space-y-4">
      <PageTitle
        title="Refunds & adjustments"
        bn="রিফান্ড"
        description="SQL-enforced cumulative refund caps ensure total refunds never exceed the approved payment amount."
        actions={
          <Button kind="primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" />
            New Refund
          </Button>
        }
      />
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Refund #</th>
                <th className={th}>Method</th>
                <th className={th}>Amount</th>
                <th className={th}>Reason</th>
                <th className={th}>Status</th>
                <th className={th}>Action</th>
              </tr>
            </thead>
            <tbody>
              {refunds.length === 0 ? (
                <EmptyRow cols={6} text={loading ? 'Loading refunds…' : 'No refunds recorded.'} />
              ) : (
                refunds.map((r) => (
                  <tr key={r.id} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} font-mono text-xs`}>{r.refundNumber}</td>
                    <td className={td}>{r.method}</td>
                    <td className={`${td} font-semibold`}>{formatBdtMinor(r.amountMinor)}</td>
                    <td className={td}>{r.reason}</td>
                    <td className={td}>
                      <Badge tone={r.status === 'COMPLETED' ? 'success' : r.status === 'REJECTED' ? 'danger' : 'warning'}>
                        {r.status}
                      </Badge>
                    </td>
                    <td className={td}>
                      {r.status === 'REQUESTED' ? (
                        <div className="flex gap-1.5">
                          <Button kind="primary" onClick={() => void onProcess(r.id, 'COMPLETE')}>Complete</Button>
                          <Button kind="danger" onClick={() => void onProcess(r.id, 'REJECT')}>Reject</Button>
                        </div>
                      ) : (
                        <span className="text-xs text-ink-500">{formatAdminDateTime(r.processedAtMs)}</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
      {creating && (
        <Modal
          title="Request Refund"
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button onClick={() => setCreating(false)}>Cancel</Button>
              <Button kind="primary" onClick={() => void onCreate()}>Submit Refund</Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Approved Payment">
              <Select
                value={paymentId}
                onChange={setPaymentId}
                options={approvedPayments.map((p) => ({
                  value: p.id,
                  label: `${p.paymentNumber} · ${p.trxId} · ${formatBdtMinor(p.amountMinor)}`,
                }))}
              />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Amount (BDT)">
                <Input type="number" min={1} value={amountTaka} onChange={setAmountTaka} placeholder="199" />
              </Field>
              <Field label="Refund Channel">
                <Select value={method} onChange={setMethod} options={['BKASH', 'NAGAD', 'ROCKET', 'BANK', 'MANUAL']} />
              </Field>
            </div>
            <Field label="Reason">
              <Textarea value={reason} onChange={setReason} placeholder="Duplicate payment / downgrade adjustment" />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

const CATALOG_FEATURE_PRESETS: readonly { value: string; label: string }[] = [
  { value: 'pos.basic', label: 'pos.basic — Core POS & Inventory' },
  { value: 'pos.receipt_print', label: 'pos.receipt_print — Receipt Printing' },
  { value: 'invoices.premium', label: 'invoices.premium — Premium Invoice Designs' },
  { value: 'reports.sales_summary', label: 'reports.sales_summary — Sales Summary' },
  { value: 'reports.stock', label: 'reports.stock — Stock & Valuation' },
  { value: 'reports.due', label: 'reports.due — Due Report' },
  { value: 'reports.profit', label: 'reports.profit — Profit & Margin' },
  { value: 'reports.daybook', label: 'reports.daybook — Day Book' },
  { value: 'reports.balance_sheet', label: 'reports.balance_sheet — Balance Sheet' },
  { value: 'sms.gateway', label: 'sms.gateway — Automated SMS Gateway' },
  { value: 'backup.r2', label: 'backup.r2 — Automated R2 Cloud Backup' },
];

const FEATURE_KEY_RE = /^[a-z][a-z0-9_]{1,24}\.[a-z][a-z0-9_]{1,36}$/;
const PLAN_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const CATALOG_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,47}$/;
const PROTECTED_SYSTEM_PLANS = new Set(['FREE', 'PRO']);
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_INPUT_RE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

function epochMsToDhakaDateInput(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const shifted = new Date(ms + DHAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dhakaDateInputToEpochMs(dateStr: string, boundary: 'start' | 'end'): number | null {
  const clean = dateStr.trim();
  if (!clean) return null;
  const match = DATE_INPUT_RE.exec(clean);
  if (!match) return null;
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const d = Number(match[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const utcMidnight = Date.UTC(y, mo - 1, d, 0, 0, 0, 0);
  const verify = new Date(utcMidnight);
  if (verify.getUTCFullYear() !== y || verify.getUTCMonth() !== mo - 1 || verify.getUTCDate() !== d) {
    return null;
  }
  const dhakaStart = utcMidnight - DHAKA_OFFSET_MS;
  return boundary === 'start' ? dhakaStart : dhakaStart + DAY_MS - 1;
}

function formatDhakaDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Dhaka',
  });
}

function formatOfferValidity(fromMs: number | null, toMs: number | null): {
  label: string;
  scheduleTag: 'Scheduled' | 'Expired' | null;
} {
  const now = Date.now();
  let scheduleTag: 'Scheduled' | 'Expired' | null = null;
  if (fromMs != null && now < fromMs) scheduleTag = 'Scheduled';
  else if (toMs != null && now > toMs) scheduleTag = 'Expired';

  if (fromMs == null && toMs == null) return { label: 'Always', scheduleTag: null };
  if (fromMs != null && toMs != null) {
    return { label: `${formatDhakaDate(fromMs)} – ${formatDhakaDate(toMs)}`, scheduleTag };
  }
  if (fromMs != null) return { label: `From ${formatDhakaDate(fromMs)}`, scheduleTag };
  return { label: `Until ${formatDhakaDate(toMs)}`, scheduleTag };
}

function summarizeAddonPayload(kind: SaasAddonItem['kind'], payload: Record<string, unknown>): string {
  if (kind === 'SMS_PACK' && typeof payload.credits === 'number') {
    return `${payload.credits.toLocaleString()} SMS credits`;
  }
  if (kind === 'FEATURE' && typeof payload.featureKey === 'string') {
    const parts = [payload.featureKey];
    if (typeof payload.days === 'number') parts.push(`${payload.days}d`);
    if (typeof payload.usageLimit === 'number') {
      parts.push(`${payload.usageLimit} / ${String(payload.usagePeriod || 'LIFETIME')}`);
    }
    return parts.join(' · ');
  }
  if (kind === 'USERS' && typeof payload.extraUsers === 'number') {
    return `+${payload.extraUsers} extra user(s)`;
  }
  if (kind === 'SHOPS' && typeof payload.extraShops === 'number') {
    return `+${payload.extraShops} extra shop(s)`;
  }
  return JSON.stringify(payload || {});
}

type DeleteCatalogTarget =
  | { entity: 'plan'; item: SaasPlanItem }
  | { entity: 'addon'; item: SaasAddonItem }
  | { entity: 'offer'; item: SaasOfferItem };

export function CatalogPage({ defaultSection }: { defaultSection: 'plans' | 'addons' | 'offers' }) {
  const { session } = useAdminShell();
  const canManageCatalog =
    !session?.permissions ||
    session.isRootSuperAdmin ||
    session.permissions.includes('*') ||
    session.permissions.includes('catalog.manage');

  const [section, setSection] = useState<'plans' | 'addons' | 'offers'>(defaultSection);
  const [plans, setPlans] = useState<SaasPlanItem[]>([]);
  const [addons, setAddons] = useState<SaasAddonItem[]>([]);
  const [offers, setOffers] = useState<SaasOfferItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Plan modal state
  const [planModalMode, setPlanModalMode] = useState<'create' | 'edit' | null>(null);
  const [planCode, setPlanCode] = useState('');
  const [planName, setPlanName] = useState('');
  const [planDescription, setPlanDescription] = useState('');
  const [planPriceBdt, setPlanPriceBdt] = useState('0');
  const [planMaxShops, setPlanMaxShops] = useState('1');
  const [planMaxUsers, setPlanMaxUsers] = useState('2');
  const [planStatus, setPlanStatus] = useState<'ACTIVE' | 'ARCHIVED'>('ACTIVE');
  const [planFeatures, setPlanFeatures] = useState<string[]>(['pos.basic', 'reports.sales_summary']);
  const [customPlanFeature, setCustomPlanFeature] = useState('');
  const [planError, setPlanError] = useState('');

  // Add-on modal state
  const [addonModalMode, setAddonModalMode] = useState<'create' | 'edit' | null>(null);
  const [addonCode, setAddonCode] = useState('');
  const [addonName, setAddonName] = useState('');
  const [addonDescription, setAddonDescription] = useState('');
  const [addonKind, setAddonKind] = useState<'SMS_PACK' | 'FEATURE' | 'USERS' | 'SHOPS'>('SMS_PACK');
  const [addonPriceBdt, setAddonPriceBdt] = useState('250');
  const [addonStatus, setAddonStatus] = useState<'ACTIVE' | 'ARCHIVED'>('ACTIVE');
  const [addonCredits, setAddonCredits] = useState('500');
  const [addonFeatureKey, setAddonFeatureKey] = useState('reports.profit');
  const [addonCustomFeatureKey, setAddonCustomFeatureKey] = useState('');
  const [addonDays, setAddonDays] = useState('30');
  const [addonUsageLimit, setAddonUsageLimit] = useState('');
  const [addonUsagePeriod, setAddonUsagePeriod] = useState<'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY'>('NONE');
  const [addonExtraUsers, setAddonExtraUsers] = useState('1');
  const [addonExtraShops, setAddonExtraShops] = useState('1');
  const [addonExtraPayload, setAddonExtraPayload] = useState<Record<string, unknown>>({});
  const [addonError, setAddonError] = useState('');

  // Offer modal state
  const [offerModalMode, setOfferModalMode] = useState<'create' | 'edit' | null>(null);
  const [offerCode, setOfferCode] = useState('');
  const [offerName, setOfferName] = useState('');
  const [discountType, setDiscountType] = useState<'PERCENT' | 'FIXED_MINOR'>('PERCENT');
  const [discountValue, setDiscountValue] = useState('15');
  const [maxRedemptions, setMaxRedemptions] = useState('');
  const [offerValidFrom, setOfferValidFrom] = useState('');
  const [offerValidTo, setOfferValidTo] = useState('');
  const [offerStatus, setOfferStatus] = useState<'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED'>('ACTIVE');
  const [offerError, setOfferError] = useState('');

  // Delete / Archive modal state
  const [deleteTarget, setDeleteTarget] = useState<DeleteCatalogTarget | null>(null);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    setSection(defaultSection);
  }, [defaultSection]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSaasCatalog(true);
      if (res.ok && res.data) {
        setPlans(res.data.plans || []);
        setAddons(res.data.addons || []);
        setOffers(res.data.offers || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // --- Plan handlers ---
  const openCreatePlan = () => {
    setPlanModalMode('create');
    setPlanCode('');
    setPlanName('');
    setPlanDescription('');
    setPlanPriceBdt('299');
    setPlanMaxShops('1');
    setPlanMaxUsers('2');
    setPlanStatus('ACTIVE');
    setPlanFeatures(['pos.basic', 'pos.receipt_print', 'reports.sales_summary']);
    setCustomPlanFeature('');
    setPlanError('');
  };

  const openEditPlan = (p: SaasPlanItem) => {
    setPlanModalMode('edit');
    setPlanCode(p.code);
    setPlanName(p.name);
    setPlanDescription(p.description || '');
    setPlanPriceBdt(String(Number((p.priceMinor / 100).toFixed(2))));
    setPlanMaxShops(String(p.maxShops));
    setPlanMaxUsers(String(p.maxUsers));
    setPlanStatus(p.status);
    setPlanFeatures([...p.features]);
    setCustomPlanFeature('');
    setPlanError('');
  };

  const togglePlanFeature = (key: string) => {
    setPlanFeatures((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const addCustomPlanFeature = () => {
    const clean = customPlanFeature.trim().toLowerCase();
    if (!FEATURE_KEY_RE.test(clean)) {
      setPlanError('Custom feature key must look like namespace.feature (e.g. cnc.milling).');
      return;
    }
    setPlanError('');
    setPlanFeatures((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setCustomPlanFeature('');
  };

  const savePlan = async () => {
    const code = planCode.trim().toUpperCase();
    const name = planName.trim();
    const bdt = Number(planPriceBdt);
    const maxShops = Number(planMaxShops);
    const maxUsers = Number(planMaxUsers);
    if (!PLAN_CODE_RE.test(code)) {
      setPlanError('Plan code must be 2–32 chars (A–Z, 0–9, _ or -).');
      return;
    }
    if (!name || name.length > 80) {
      setPlanError('Plan name is required (1–80 chars).');
      return;
    }
    const cleanDesc = planDescription.trim();
    if (cleanDesc.length > 240) {
      setPlanError('Description must be 240 characters or fewer.');
      return;
    }
    if (!Number.isFinite(bdt) || bdt < 0 || bdt > 1_000_000) {
      setPlanError('Monthly price must be 0 or greater (BDT).');
      return;
    }
    if (!Number.isInteger(maxShops) || maxShops < 1 || maxShops > 100) {
      setPlanError('Max shops must be an integer between 1 and 100.');
      return;
    }
    if (!Number.isInteger(maxUsers) || maxUsers < 1 || maxUsers > 500) {
      setPlanError('Max users must be an integer between 1 and 500.');
      return;
    }
    setPlanError('');
    setSaving(true);
    try {
      const res = await upsertSaasCatalogItem({
        entity: 'plan',
        code,
        name,
        description: cleanDesc,
        priceMinor: Math.round(bdt * 100),
        maxShops,
        maxUsers,
        features: planFeatures,
        status: planStatus,
      });
      if (!res.ok) {
        setPlanError(res.error || 'Could not save plan');
        return;
      }
      toast.success(planModalMode === 'edit' ? `Updated plan ${code}` : `Created plan ${code}`);
      setPlanModalMode(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  // --- Add-on handlers ---
  const openCreateAddon = () => {
    setAddonModalMode('create');
    setAddonCode('');
    setAddonName('');
    setAddonDescription('');
    setAddonKind('SMS_PACK');
    setAddonPriceBdt('250');
    setAddonStatus('ACTIVE');
    setAddonCredits('500');
    setAddonFeatureKey('reports.profit');
    setAddonCustomFeatureKey('');
    setAddonDays('30');
    setAddonUsageLimit('');
    setAddonUsagePeriod('NONE');
    setAddonExtraUsers('1');
    setAddonExtraShops('1');
    setAddonExtraPayload({});
    setAddonError('');
  };

  const openEditAddon = (a: SaasAddonItem) => {
    const p = a.payload || {};
    const knownKeys = new Set(['credits', 'featureKey', 'days', 'usageLimit', 'usagePeriod', 'extraUsers', 'extraShops']);
    const extras: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (!knownKeys.has(k)) extras[k] = v;
    }
    setAddonModalMode('edit');
    setAddonCode(a.code);
    setAddonName(a.name);
    setAddonDescription(a.description || '');
    setAddonKind(a.kind);
    setAddonPriceBdt(String(Number((a.priceMinor / 100).toFixed(2))));
    setAddonStatus(a.status);
    setAddonCredits(typeof p.credits === 'number' ? String(p.credits) : '500');
    const rawFk = typeof p.featureKey === 'string' ? p.featureKey : 'reports.profit';
    const isPreset = CATALOG_FEATURE_PRESETS.some((item) => item.value === rawFk);
    setAddonFeatureKey(isPreset ? rawFk : '__custom__');
    setAddonCustomFeatureKey(isPreset ? '' : rawFk);
    setAddonDays(typeof p.days === 'number' ? String(p.days) : '');
    setAddonUsageLimit(typeof p.usageLimit === 'number' ? String(p.usageLimit) : '');
    const rawPeriod = typeof p.usagePeriod === 'string' ? p.usagePeriod.toUpperCase() : 'NONE';
    setAddonUsagePeriod(
      rawPeriod === 'LIFETIME' || rawPeriod === 'MONTHLY' || rawPeriod === 'DAILY' ? rawPeriod : 'NONE',
    );
    setAddonExtraUsers(typeof p.extraUsers === 'number' ? String(p.extraUsers) : '1');
    setAddonExtraShops(typeof p.extraShops === 'number' ? String(p.extraShops) : '1');
    setAddonExtraPayload(extras);
    setAddonError('');
  };

  const saveAddon = async () => {
    const code = addonCode.trim().toUpperCase();
    const name = addonName.trim();
    const bdt = Number(addonPriceBdt);
    if (!CATALOG_CODE_RE.test(code)) {
      setAddonError('Add-on code must be 2–48 chars (A–Z, 0–9, _ or -).');
      return;
    }
    if (!name || name.length > 80) {
      setAddonError('Add-on name is required (1–80 chars).');
      return;
    }
    const cleanDesc = addonDescription.trim();
    if (cleanDesc.length > 240) {
      setAddonError('Description must be 240 characters or fewer.');
      return;
    }
    if (!Number.isFinite(bdt) || bdt < 0 || bdt > 1_000_000) {
      setAddonError('Price must be 0 or greater (BDT).');
      return;
    }

    const payload: Record<string, unknown> = { ...addonExtraPayload };
    if (addonKind === 'SMS_PACK') {
      const credits = Number(addonCredits);
      if (!Number.isInteger(credits) || credits < 1 || credits > 1_000_000) {
        setAddonError('SMS credits must be a positive integer (1–1,000,000).');
        return;
      }
      payload.credits = credits;
    } else if (addonKind === 'FEATURE') {
      const fk = (addonFeatureKey === '__custom__' ? addonCustomFeatureKey : addonFeatureKey).trim().toLowerCase();
      if (!FEATURE_KEY_RE.test(fk)) {
        setAddonError('Feature key must look like namespace.feature (e.g. reports.profit).');
        return;
      }
      payload.featureKey = fk;
      if (addonDays.trim()) {
        const d = Number(addonDays);
        if (!Number.isInteger(d) || d < 1 || d > 3650) {
          setAddonError('Duration days must be between 1 and 3650.');
          return;
        }
        payload.days = d;
      }
      if (addonUsageLimit.trim()) {
        const lim = Number(addonUsageLimit);
        if (!Number.isInteger(lim) || lim < 1 || lim > 1_000_000) {
          setAddonError('Usage limit must be a positive integer.');
          return;
        }
        payload.usageLimit = lim;
        payload.usagePeriod = addonUsagePeriod === 'NONE' ? 'LIFETIME' : addonUsagePeriod;
      } else if (addonUsagePeriod !== 'NONE') {
        payload.usagePeriod = addonUsagePeriod;
      }
    } else if (addonKind === 'USERS') {
      const extraUsers = Number(addonExtraUsers);
      if (!Number.isInteger(extraUsers) || extraUsers < 1 || extraUsers > 500) {
        setAddonError('Extra users must be an integer between 1 and 500.');
        return;
      }
      payload.extraUsers = extraUsers;
    } else if (addonKind === 'SHOPS') {
      const extraShops = Number(addonExtraShops);
      if (!Number.isInteger(extraShops) || extraShops < 1 || extraShops > 100) {
        setAddonError('Extra shops must be an integer between 1 and 100.');
        return;
      }
      payload.extraShops = extraShops;
    }

    setAddonError('');
    setSaving(true);
    try {
      const res = await upsertSaasCatalogItem({
        entity: 'addon',
        code,
        name,
        description: cleanDesc,
        kind: addonKind,
        priceMinor: Math.round(bdt * 100),
        payload,
        status: addonStatus,
      });
      if (!res.ok) {
        setAddonError(res.error || 'Could not save add-on');
        return;
      }
      toast.success(addonModalMode === 'edit' ? `Updated add-on ${code}` : `Created add-on ${code}`);
      setAddonModalMode(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  // --- Offer handlers ---
  const openCreateOffer = () => {
    setOfferModalMode('create');
    setOfferCode('');
    setOfferName('');
    setDiscountType('PERCENT');
    setDiscountValue('15');
    setMaxRedemptions('');
    setOfferValidFrom('');
    setOfferValidTo('');
    setOfferStatus('ACTIVE');
    setOfferError('');
  };

  const openEditOffer = (o: SaasOfferItem) => {
    setOfferModalMode('edit');
    setOfferCode(o.code);
    setOfferName(o.name);
    setDiscountType(o.discountType);
    setDiscountValue(
      o.discountType === 'FIXED_MINOR'
        ? String(Number((o.discountValue / 100).toFixed(2)))
        : String(o.discountValue),
    );
    setMaxRedemptions(o.maxRedemptions != null ? String(o.maxRedemptions) : '');
    setOfferValidFrom(epochMsToDhakaDateInput(o.validFromMs));
    setOfferValidTo(epochMsToDhakaDateInput(o.validToMs));
    setOfferStatus(o.status);
    setOfferError('');
  };

  const saveOffer = async () => {
    const code = offerCode.trim().toUpperCase();
    const name = offerName.trim();
    const rawVal = Number(discountValue);
    if (!CATALOG_CODE_RE.test(code)) {
      setOfferError('Offer code must be 2–48 chars (A–Z, 0–9, _ or -).');
      return;
    }
    if (!name || name.length > 80) {
      setOfferError('Offer name is required.');
      return;
    }
    const normalizedVal = discountType === 'FIXED_MINOR' ? Math.round(rawVal * 100) : Math.round(rawVal);
    if (!Number.isFinite(rawVal) || normalizedVal < 1 || (discountType === 'PERCENT' && normalizedVal > 100)) {
      setOfferError(discountType === 'PERCENT' ? 'Percent discount must be 1–100.' : 'Fixed discount must be positive BDT.');
      return;
    }
    const validFromMs = offerValidFrom.trim() ? dhakaDateInputToEpochMs(offerValidFrom, 'start') : null;
    const validToMs = offerValidTo.trim() ? dhakaDateInputToEpochMs(offerValidTo, 'end') : null;
    if ((offerValidFrom.trim() && validFromMs === null) || (offerValidTo.trim() && validToMs === null)) {
      setOfferError('Enter valid YYYY-MM-DD start/end dates or leave blank.');
      return;
    }
    if (validFromMs !== null && validToMs !== null && validToMs <= validFromMs) {
      setOfferError('Valid Until date cannot be earlier than Valid From date.');
      return;
    }
    setOfferError('');
    setSaving(true);
    try {
      const res = await upsertSaasCatalogItem({
        entity: 'offer',
        code,
        name,
        discountType,
        discountValue: normalizedVal,
        validFromMs,
        validToMs,
        maxRedemptions: maxRedemptions.trim() ? Number(maxRedemptions) : null,
        status: offerStatus,
      });
      if (!res.ok) {
        setOfferError(res.error || 'Could not save offer');
        return;
      }
      toast.success(offerModalMode === 'edit' ? `Updated offer ${code}` : `Saved offer ${code}`);
      setOfferModalMode(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  // --- Archive & Delete handlers ---
  const openDeleteModal = (target: DeleteCatalogTarget) => {
    setDeleteTarget(target);
    setDeleteError('');
  };

  const archiveDeleteTarget = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    setDeleteError('');
    try {
      let res;
      if (deleteTarget.entity === 'plan') {
        const p = deleteTarget.item;
        const nextStatus = p.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED';
        res = await upsertSaasCatalogItem({
          entity: 'plan',
          code: p.code,
          name: p.name,
          description: p.description ?? '',
          priceMinor: p.priceMinor,
          maxShops: p.maxShops,
          maxUsers: p.maxUsers,
          features: p.features,
          status: nextStatus,
        });
        if (!res.ok) {
          setDeleteError(res.error || 'Could not update plan status');
          return;
        }
        toast.success(nextStatus === 'ARCHIVED' ? `Archived plan ${p.code}` : `Re-activated plan ${p.code}`);
      } else if (deleteTarget.entity === 'addon') {
        const a = deleteTarget.item;
        const nextStatus = a.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED';
        res = await upsertSaasCatalogItem({
          entity: 'addon',
          code: a.code,
          name: a.name,
          description: a.description ?? '',
          kind: a.kind,
          priceMinor: a.priceMinor,
          payload: a.payload,
          status: nextStatus,
        });
        if (!res.ok) {
          setDeleteError(res.error || 'Could not update add-on status');
          return;
        }
        toast.success(nextStatus === 'ARCHIVED' ? `Archived add-on ${a.code}` : `Re-activated add-on ${a.code}`);
      } else {
        const o = deleteTarget.item;
        const nextStatus = o.status === 'ENDED' ? 'ACTIVE' : 'ENDED';
        res = await upsertSaasCatalogItem({
          entity: 'offer',
          code: o.code,
          name: o.name,
          discountType: o.discountType,
          discountValue: o.discountValue,
          validFromMs: o.validFromMs,
          validToMs: o.validToMs,
          maxRedemptions: o.maxRedemptions,
          status: nextStatus,
        });
        if (!res.ok) {
          setDeleteError(res.error || 'Could not update offer status');
          return;
        }
        toast.success(nextStatus === 'ENDED' ? `Ended offer ${o.code}` : `Re-activated offer ${o.code}`);
      }
      setDeleteTarget(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const confirmPermanentDelete = async () => {
    if (!deleteTarget) return;
    setSaving(true);
    setDeleteError('');
    try {
      const res = await deleteSaasCatalogItem({
        entity: deleteTarget.entity,
        code: deleteTarget.item.code,
      });
      if (!res.ok) {
        setDeleteError(res.error || 'Could not delete item');
        return;
      }
      toast.success(`Deleted ${deleteTarget.entity} ${deleteTarget.item.code}`);
      setDeleteTarget(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const isProtectedSystemPlan =
    deleteTarget?.entity === 'plan' && PROTECTED_SYSTEM_PLANS.has(deleteTarget.item.code);

  const customFeaturesSelected = planFeatures.filter(
    (fk) => !CATALOG_FEATURE_PRESETS.some((preset) => preset.value === fk),
  );

  return (
    <div className="space-y-4" data-catalog-page>
      <PageTitle
        title={section === 'plans' ? 'Plans' : section === 'addons' ? 'Add-ons & packages' : 'Offers'}
        bn="ক্যাটালগ"
        description="Live Control D1 catalog for subscription plans, SMS/feature add-ons, and discount offers."
        actions={
          <>
            {canManageCatalog && section === 'plans' && (
              <Button kind="primary" onClick={openCreatePlan}>
                <Plus className="size-4" />
                New Plan
              </Button>
            )}
            {canManageCatalog && section === 'addons' && (
              <Button kind="primary" onClick={openCreateAddon}>
                <Plus className="size-4" />
                New Add-on
              </Button>
            )}
            {canManageCatalog && section === 'offers' && (
              <Button kind="primary" onClick={openCreateOffer}>
                <Plus className="size-4" />
                New Offer
              </Button>
            )}
            <Button onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </>
        }
      />
      <Card>
        <Tabs
          label="Catalog sections"
          value={section}
          onChange={(v) => setSection(v as 'plans' | 'addons' | 'offers')}
          items={[
            { id: 'plans', label: 'Plans', count: plans.length },
            { id: 'addons', label: 'Add-ons', count: addons.length },
            { id: 'offers', label: 'Offers', count: offers.length },
          ]}
        />
        {section === 'plans' && (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-ink-100">
                  <th className={th}>Code</th>
                  <th className={th}>Name</th>
                  <th className={th}>Monthly Price</th>
                  <th className={th}>Limits</th>
                  <th className={th}>Features</th>
                  <th className={th}>Status</th>
                  {canManageCatalog && <th className={`${th} text-right`}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {plans.length === 0 ? (
                  <EmptyRow cols={canManageCatalog ? 7 : 6} text="No plans configured." />
                ) : (
                  plans.map((p) => (
                    <tr key={p.id} className="border-b border-ink-100 last:border-0" data-plan-row={p.code}>
                      <td className={`${td} font-mono text-xs font-semibold`}>{p.code}</td>
                      <td className={td}>
                        <div className="font-medium text-ink">{p.name}</div>
                        {p.description && (
                          <p className="mt-0.5 max-w-xs text-[11px] leading-snug text-ink-500">{p.description}</p>
                        )}
                      </td>
                      <td className={`${td} font-semibold`}>{formatBdtMinor(p.priceMinor)}</td>
                      <td className={`${td} whitespace-nowrap`}>{p.maxShops} shop(s) · {p.maxUsers} user(s)</td>
                      <td className={`${td} text-xs text-ink-600`}>
                        {p.features.length > 0 ? p.features.join(', ') : '—'}
                      </td>
                      <td className={td}><Badge tone={p.status === 'ACTIVE' ? 'success' : 'neutral'}>{p.status}</Badge></td>
                      {canManageCatalog && (
                        <td className={`${td} text-right`}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button onClick={() => openEditPlan(p)} className="h-8 px-2.5 text-xs" title={`Edit plan ${p.code}`}>
                              <Pencil className="size-3.5" />
                              Edit
                            </Button>
                            <Button
                              kind="danger"
                              onClick={() => openDeleteModal({ entity: 'plan', item: p })}
                              className="h-8 px-2.5 text-xs"
                              title={`Archive or delete plan ${p.code}`}
                            >
                              <Trash2 className="size-3.5" />
                              Delete
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        {section === 'addons' && (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-ink-100">
                  <th className={th}>Code</th>
                  <th className={th}>Name</th>
                  <th className={th}>Kind</th>
                  <th className={th}>Price</th>
                  <th className={th}>Details</th>
                  <th className={th}>Status</th>
                  {canManageCatalog && <th className={`${th} text-right`}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {addons.length === 0 ? (
                  <EmptyRow cols={canManageCatalog ? 7 : 6} text="No add-ons configured." />
                ) : (
                  addons.map((a) => (
                    <tr key={a.id} className="border-b border-ink-100 last:border-0" data-addon-row={a.code}>
                      <td className={`${td} font-mono text-xs font-semibold`}>{a.code}</td>
                      <td className={td}>
                        <div className="font-medium text-ink">{a.name}</div>
                        {a.description && (
                          <p className="mt-0.5 max-w-xs text-[11px] leading-snug text-ink-500">{a.description}</p>
                        )}
                      </td>
                      <td className={td}><Badge tone="info">{a.kind}</Badge></td>
                      <td className={`${td} font-semibold`}>{formatBdtMinor(a.priceMinor)}</td>
                      <td className={`${td} text-xs text-ink-600`}>{summarizeAddonPayload(a.kind, a.payload)}</td>
                      <td className={td}><Badge tone={a.status === 'ACTIVE' ? 'success' : 'neutral'}>{a.status}</Badge></td>
                      {canManageCatalog && (
                        <td className={`${td} text-right`}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button onClick={() => openEditAddon(a)} className="h-8 px-2.5 text-xs" title={`Edit add-on ${a.code}`}>
                              <Pencil className="size-3.5" />
                              Edit
                            </Button>
                            <Button
                              kind="danger"
                              onClick={() => openDeleteModal({ entity: 'addon', item: a })}
                              className="h-8 px-2.5 text-xs"
                              title={`Archive or delete add-on ${a.code}`}
                            >
                              <Trash2 className="size-3.5" />
                              Delete
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
        {section === 'offers' && (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-ink-100">
                  <th className={th}>Code</th>
                  <th className={th}>Name</th>
                  <th className={th}>Discount</th>
                  <th className={th}>Validity</th>
                  <th className={th}>Redemptions</th>
                  <th className={th}>Status</th>
                  {canManageCatalog && <th className={`${th} text-right`}>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {offers.length === 0 ? (
                  <EmptyRow cols={canManageCatalog ? 7 : 6} text="No discount offers configured yet." />
                ) : (
                  offers.map((o) => {
                    const validity = formatOfferValidity(o.validFromMs, o.validToMs);
                    return (
                    <tr key={o.id} className="border-b border-ink-100 last:border-0" data-offer-row={o.code}>
                      <td className={`${td} font-mono text-xs font-semibold`}>{o.code}</td>
                      <td className={td}>{o.name}</td>
                      <td className={td}>
                        {o.discountType === 'PERCENT' ? `${o.discountValue}%` : formatBdtMinor(o.discountValue)}
                      </td>
                      <td className={`${td} whitespace-nowrap text-xs text-ink-600`}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{validity.label}</span>
                          {o.status === 'ACTIVE' && validity.scheduleTag === 'Scheduled' && (
                            <Badge tone="info">Scheduled</Badge>
                          )}
                          {o.status === 'ACTIVE' && validity.scheduleTag === 'Expired' && (
                            <Badge tone="warning">Expired</Badge>
                          )}
                        </div>
                      </td>
                      <td className={td}>
                        {o.redemptionsCount} / {o.maxRedemptions ?? '∞'}
                      </td>
                      <td className={td}><Badge tone={o.status === 'ACTIVE' ? 'success' : 'neutral'}>{o.status}</Badge></td>
                      {canManageCatalog && (
                        <td className={`${td} text-right`}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button onClick={() => openEditOffer(o)} className="h-8 px-2.5 text-xs" title={`Edit offer ${o.code}`}>
                              <Pencil className="size-3.5" />
                              Edit
                            </Button>
                            <Button
                              kind="danger"
                              onClick={() => openDeleteModal({ entity: 'offer', item: o })}
                              className="h-8 px-2.5 text-xs"
                              title={`End or delete offer ${o.code}`}
                            >
                              <Trash2 className="size-3.5" />
                              Delete
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Create / Edit Plan Modal */}
      {planModalMode && (
        <Modal
          title={planModalMode === 'edit' ? `Edit Plan · ${planCode}` : 'Create New Plan'}
          onClose={() => !saving && setPlanModalMode(null)}
          footer={
            <>
              <Button onClick={() => setPlanModalMode(null)} disabled={saving}>Cancel</Button>
              <Button kind="primary" onClick={() => void savePlan()} disabled={saving}>
                {saving ? 'Saving...' : planModalMode === 'edit' ? 'Save Plan Changes' : 'Create Plan'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {planError && (
              <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                {planError}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Plan Code" hint="2–32 chars (A–Z, 0–9, _ or -)">
                <Input
                  value={planCode}
                  onChange={(v) => setPlanCode(v.toUpperCase())}
                  placeholder="BUSINESS_PRO"
                  disabled={planModalMode === 'edit'}
                />
              </Field>
              <Field label="Display Name">
                <Input value={planName} onChange={setPlanName} placeholder="Business Pro" />
              </Field>
            </div>
            <Field
              label="Short Description"
              hint={`Optional · shown to owners on Subscription page (${planDescription.trim().length}/240 chars)`}
            >
              <Input
                value={planDescription}
                onChange={setPlanDescription}
                placeholder="Best for growing shops with multiple counters"
              />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <Field label="Price (BDT/mo)">
                <Input type="number" min={0} value={planPriceBdt} onChange={setPlanPriceBdt} />
              </Field>
              <Field label="Max Shops">
                <Input type="number" min={1} value={planMaxShops} onChange={setPlanMaxShops} />
              </Field>
              <Field label="Max Users">
                <Input type="number" min={1} value={planMaxUsers} onChange={setPlanMaxUsers} />
              </Field>
              <Field label="Status">
                <Select
                  label="Plan status"
                  value={planStatus}
                  onChange={(v) => setPlanStatus(v as 'ACTIVE' | 'ARCHIVED')}
                  options={['ACTIVE', 'ARCHIVED']}
                />
              </Field>
            </div>
            <div className="space-y-2">
              <span className="block text-xs font-medium text-ink-700">Included Features ({planFeatures.length})</span>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {CATALOG_FEATURE_PRESETS.map((preset) => {
                  const checked = planFeatures.includes(preset.value);
                  return (
                    <label
                      key={preset.value}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                        checked
                          ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-200'
                          : 'border-ink-100 bg-card text-ink-700 hover:bg-ink-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePlanFeature(preset.value)}
                        className="size-3.5 accent-teal-600"
                      />
                      <span className="truncate font-mono text-[11px]">{preset.value}</span>
                    </label>
                  );
                })}
              </div>
              {customFeaturesSelected.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {customFeaturesSelected.map((fk) => (
                    <button
                      key={fk}
                      type="button"
                      onClick={() => togglePlanFeature(fk)}
                      className="inline-flex items-center gap-1 rounded-full border border-teal-500 bg-teal-50 px-2 py-0.5 font-mono text-[11px] text-teal-700 dark:bg-teal-950/60 dark:text-teal-200"
                      title="Click to remove"
                    >
                      {fk} ×
                    </button>
                  ))}
                </div>
              )}
              <div className="flex gap-2 pt-1">
                <Input
                  value={customPlanFeature}
                  onChange={setCustomPlanFeature}
                  placeholder="Custom key e.g. cnc.milling"
                />
                <Button onClick={addCustomPlanFeature}>Add</Button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Create / Edit Add-on Modal */}
      {addonModalMode && (
        <Modal
          title={addonModalMode === 'edit' ? `Edit Add-on · ${addonCode}` : 'Create New Add-on'}
          onClose={() => !saving && setAddonModalMode(null)}
          footer={
            <>
              <Button onClick={() => setAddonModalMode(null)} disabled={saving}>Cancel</Button>
              <Button kind="primary" onClick={() => void saveAddon()} disabled={saving}>
                {saving ? 'Saving...' : addonModalMode === 'edit' ? 'Save Add-on Changes' : 'Create Add-on'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {addonError && (
              <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                {addonError}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Add-on Code" hint="2–48 chars (A–Z, 0–9, _ or -)">
                <Input
                  value={addonCode}
                  onChange={(v) => setAddonCode(v.toUpperCase())}
                  placeholder="SMS_1000"
                  disabled={addonModalMode === 'edit'}
                />
              </Field>
              <Field label="Display Name">
                <Input value={addonName} onChange={setAddonName} placeholder="SMS Pack 1000" />
              </Field>
            </div>
            <Field
              label="Short Description"
              hint={`Optional · shown to owners on Subscription page (${addonDescription.trim().length}/240 chars)`}
            >
              <Input
                value={addonDescription}
                onChange={setAddonDescription}
                placeholder="Instant SMS credits for invoice & due alerts"
              />
            </Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Kind">
                <Select
                  label="Add-on kind"
                  value={addonKind}
                  onChange={(v) => setAddonKind(v as 'SMS_PACK' | 'FEATURE' | 'USERS' | 'SHOPS')}
                  options={[
                    { value: 'SMS_PACK', label: 'SMS Pack' },
                    { value: 'FEATURE', label: 'Feature Unlock' },
                    { value: 'USERS', label: 'Extra Users' },
                    { value: 'SHOPS', label: 'Extra Shops' },
                  ]}
                />
              </Field>
              <Field label="Price (BDT)">
                <Input type="number" min={0} value={addonPriceBdt} onChange={setAddonPriceBdt} />
              </Field>
              <Field label="Status">
                <Select
                  label="Add-on status"
                  value={addonStatus}
                  onChange={(v) => setAddonStatus(v as 'ACTIVE' | 'ARCHIVED')}
                  options={['ACTIVE', 'ARCHIVED']}
                />
              </Field>
            </div>

            {addonKind === 'SMS_PACK' && (
              <Field label="SMS Credits Included" hint="Credited automatically to saas_sms_ledger on payment approval">
                <Input type="number" min={1} value={addonCredits} onChange={setAddonCredits} placeholder="500" />
              </Field>
            )}

            {addonKind === 'FEATURE' && (
              <div className="space-y-3 rounded-lg border border-ink-100 bg-ink-50/50 p-3">
                <Field label="Feature Key">
                  <Select
                    label="Add-on feature key"
                    value={addonFeatureKey}
                    onChange={setAddonFeatureKey}
                    options={[
                      ...CATALOG_FEATURE_PRESETS,
                      { value: '__custom__', label: 'Custom feature key...' },
                    ]}
                  />
                </Field>
                {addonFeatureKey === '__custom__' && (
                  <Field label="Custom Feature Key" hint="Format: namespace.feature">
                    <Input value={addonCustomFeatureKey} onChange={setAddonCustomFeatureKey} placeholder="reports.custom" />
                  </Field>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label="Duration (Days)" hint="Blank = permanent">
                    <Input type="number" min={1} value={addonDays} onChange={setAddonDays} placeholder="30" />
                  </Field>
                  <Field label="Usage Limit" hint="Blank = unlimited">
                    <Input type="number" min={1} value={addonUsageLimit} onChange={setAddonUsageLimit} placeholder="100" />
                  </Field>
                  <Field label="Usage Period">
                    <Select
                      label="Usage period"
                      value={addonUsagePeriod}
                      onChange={(v) => setAddonUsagePeriod(v as 'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY')}
                      options={['NONE', 'LIFETIME', 'MONTHLY', 'DAILY']}
                    />
                  </Field>
                </div>
              </div>
            )}

            {addonKind === 'USERS' && (
              <Field label="Extra Staff Seats">
                <Input type="number" min={1} value={addonExtraUsers} onChange={setAddonExtraUsers} placeholder="2" />
              </Field>
            )}

            {addonKind === 'SHOPS' && (
              <Field label="Extra Shop Slots">
                <Input type="number" min={1} value={addonExtraShops} onChange={setAddonExtraShops} placeholder="1" />
              </Field>
            )}
          </div>
        </Modal>
      )}

      {/* Create / Edit Offer Modal */}
      {offerModalMode && (
        <Modal
          title={offerModalMode === 'edit' ? `Edit Offer · ${offerCode}` : 'Create Discount Offer'}
          onClose={() => !saving && setOfferModalMode(null)}
          footer={
            <>
              <Button onClick={() => setOfferModalMode(null)} disabled={saving}>Cancel</Button>
              <Button kind="primary" onClick={() => void saveOffer()} disabled={saving}>
                {saving ? 'Saving...' : 'Save Offer'}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {offerError && (
              <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                {offerError}
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Code">
                <Input
                  value={offerCode}
                  onChange={(v) => setOfferCode(v.toUpperCase())}
                  placeholder="EID20"
                  disabled={offerModalMode === 'edit'}
                />
              </Field>
              <Field label="Name"><Input value={offerName} onChange={setOfferName} placeholder="Eid 20% Promo" /></Field>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Type">
                <Select
                  label="Offer discount type"
                  value={discountType}
                  onChange={(v) => setDiscountType(v as 'PERCENT' | 'FIXED_MINOR')}
                  options={[
                    { value: 'PERCENT', label: 'Percent (%)' },
                    { value: 'FIXED_MINOR', label: 'Fixed Amount (BDT)' },
                  ]}
                />
              </Field>
              <Field label={discountType === 'PERCENT' ? 'Discount (%)' : 'Discount (BDT)'}>
                <Input type="number" min={1} value={discountValue} onChange={setDiscountValue} />
              </Field>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Max Uses"><Input type="number" min={1} value={maxRedemptions} onChange={setMaxRedemptions} placeholder="Unlimited" /></Field>
              <Field label="Status">
                <Select
                  label="Offer status"
                  value={offerStatus}
                  onChange={(v) => setOfferStatus(v as 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED')}
                  options={['ACTIVE', 'DRAFT', 'PAUSED', 'ENDED']}
                />
              </Field>
            </div>
            <div className="space-y-2 rounded-lg border border-ink-100 bg-ink-50/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-700">Validity Window (Asia/Dhaka · Optional)</span>
                {(offerValidFrom || offerValidTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setOfferValidFrom('');
                      setOfferValidTo('');
                    }}
                    className="text-[11px] font-medium text-teal-700 hover:underline dark:text-teal-300"
                  >
                    Clear dates
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Valid From" hint="Start of Dhaka day (blank = immediate)">
                  <Input
                    type="date"
                    value={offerValidFrom}
                    onChange={setOfferValidFrom}
                  />
                </Field>
                <Field label="Valid Until" hint="End of Dhaka day (blank = no expiry)">
                  <Input
                    type="date"
                    value={offerValidTo}
                    onChange={setOfferValidTo}
                  />
                </Field>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Archive or Permanently Delete Confirmation Modal */}
      {deleteTarget && (
        <Modal
          title={`Remove ${deleteTarget.entity === 'plan' ? 'Plan' : deleteTarget.entity === 'addon' ? 'Add-on' : 'Offer'} · ${deleteTarget.item.code}`}
          onClose={() => !saving && setDeleteTarget(null)}
          footer={
            <>
              <Button onClick={() => setDeleteTarget(null)} disabled={saving}>Cancel</Button>
              <Button onClick={() => void archiveDeleteTarget()} disabled={saving}>
                <Archive className="size-4" />
                {deleteTarget.entity === 'offer'
                  ? deleteTarget.item.status === 'ENDED' ? 'Re-activate' : 'End Offer'
                  : deleteTarget.item.status === 'ARCHIVED' ? 'Re-activate' : 'Archive'}
              </Button>
              {!isProtectedSystemPlan && (
                <Button kind="danger" onClick={() => void confirmPermanentDelete()} disabled={saving}>
                  <Trash2 className="size-4" />
                  {saving ? 'Deleting...' : 'Delete Permanently'}
                </Button>
              )}
            </>
          }
        >
          <div className="space-y-3 text-[13px] text-ink-700">
            <p>
              Choose whether to <strong>archive</strong> <span className="font-mono font-semibold text-ink">{deleteTarget.item.code}</span> ({deleteTarget.item.name}) to hide it from new owner purchases while preserving existing history, or <strong>delete it permanently</strong>.
            </p>
            {isProtectedSystemPlan && (
              <div className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
                <strong>{deleteTarget.item.code}</strong> is a core system plan used by signup trials and account recovery. It cannot be permanently deleted, but you can edit or archive it.
              </div>
            )}
            {deleteError && (
              <div className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger">
                {deleteError}
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

export function SmsLedgerPage() {
  const [shops, setShops] = useState<SaasShopListItem[]>([]);
  const [selectedShop, setSelectedShop] = useState('');
  const [balance, setBalance] = useState(0);
  const [entries, setEntries] = useState<SaasSmsEntry[]>([]);
  const [pendingSenders, setPendingSenders] = useState(0);
  const [delta, setDelta] = useState('500');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);

  const loadShopsAndLedger = useCallback(async (shopId?: string) => {
    setLoading(true);
    try {
      const shopRes = await fetchSaasShops({ limit: 100 });
      const list = shopRes.ok && shopRes.data ? shopRes.data.shops : [];
      setShops(list);
      const targetShop = shopId || selectedShop || list[0]?.shopId || '';
      if (targetShop !== selectedShop) setSelectedShop(targetShop);
      if (targetShop) {
        const ledRes = await fetchSaasSmsLedger({ shopId: targetShop, limit: 100 });
        if (ledRes.ok && ledRes.data) {
          setBalance(ledRes.data.balance);
          setEntries(ledRes.data.entries || []);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [selectedShop]);

  useEffect(() => {
    void loadShopsAndLedger();
  }, [loadShopsAndLedger]);

  const onAdjust = async () => {
    const parsed = Number(delta);
    if (!selectedShop || !Number.isSafeInteger(parsed) || parsed === 0) {
      return toast.error('Select a shop and non-zero credit delta.');
    }
    const res = await adjustSaasSmsCredits({
      shopId: selectedShop,
      deltaCredits: parsed,
      kind: parsed > 0 ? 'GRANT' : 'ADJUSTMENT',
      note: note.trim() || 'SMS Admin Console adjustment',
    });
    if (!res.ok) return toast.error(res.error || 'Adjustment failed');
    toast.success(`SMS ledger posted. Balance: ${res.data?.balanceAfter ?? 0}`);
    setNote('');
    await loadShopsAndLedger(selectedShop);
  };

  return (
    <div className="space-y-4">
      <PageTitle
        title="SMS credits ledger"
        bn="এসএমএস"
        description="Append-only immutable SMS credit ledger (saas_sms_ledger) with SQL non-negative balance protection."
      />
      <SummaryStrip
        items={[
          { label: 'Selected Shop Balance', value: balance.toLocaleString('en-IN') },
          { label: 'Ledger Entries', value: entries.length },
          { label: 'Pending Sender IDs', value: pendingSenders },
        ]}
      />
      <Card className="p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Field label="Shop">
            <Select
              value={selectedShop}
              onChange={(v) => {
                setSelectedShop(v);
                void loadShopsAndLedger(v);
              }}
              options={shops.length ? shops.map((s) => ({ value: s.shopId, label: s.businessName })) : [{ value: '', label: 'No shops' }]}
            />
          </Field>
          <Field label="Delta Credits (+/-)">
            <Input type="number" value={delta} onChange={setDelta} />
          </Field>
          <Field label="Note">
            <Input value={note} onChange={setNote} placeholder="Top-up / adjustment reason" />
          </Field>
          <div className="flex items-end">
            <Button kind="primary" onClick={() => void onAdjust()} className="w-full">
              Post Credit Entry
            </Button>
          </div>
        </div>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Time</th>
                <th className={th}>Kind</th>
                <th className={th}>Delta</th>
                <th className={th}>Balance After</th>
                <th className={th}>Note</th>
              </tr>
            </thead>
            <tbody>
              {entries.length === 0 ? (
                <EmptyRow cols={5} text={loading ? 'Loading ledger…' : 'No SMS ledger entries for this shop.'} />
              ) : (
                entries.map((e) => (
                  <tr key={e.id} className="border-b border-ink-100 last:border-0">
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(e.createdAtMs)}</td>
                    <td className={td}><Badge tone="info">{e.kind}</Badge></td>
                    <td className={`${td} font-semibold ${e.deltaCredits > 0 ? 'text-success' : 'text-danger'}`}>
                      {e.deltaCredits > 0 ? `+${e.deltaCredits}` : e.deltaCredits}
                    </td>
                    <td className={td}>{e.balanceAfter}</td>
                    <td className={td}>{e.note || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
      <SmsSenderApprovalsPanel onCountChange={setPendingSenders} />
    </div>
  );
}
