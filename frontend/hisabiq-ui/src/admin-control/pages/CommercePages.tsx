import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, RefreshCw } from 'lucide-react';
import { adminToast as toast } from '../AdminToast';
import { Badge, Button, Card, EmptyRow, Field, Input, Modal, PageTitle, Select, SummaryStrip, Tabs, Textarea, td, th } from '../AdminUi';
import {
  adjustSaasSmsCredits,
  createSaasInvoice,
  createSaasRefund,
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

export function CatalogPage({ defaultSection }: { defaultSection: 'plans' | 'addons' | 'offers' }) {
  const [section, setSection] = useState<'plans' | 'addons' | 'offers'>(defaultSection);
  const [plans, setPlans] = useState<SaasPlanItem[]>([]);
  const [addons, setAddons] = useState<SaasAddonItem[]>([]);
  const [offers, setOffers] = useState<SaasOfferItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editOffer, setEditOffer] = useState(false);
  const [offerCode, setOfferCode] = useState('');
  const [offerName, setOfferName] = useState('');
  const [discountType, setDiscountType] = useState<'PERCENT' | 'FIXED_MINOR'>('PERCENT');
  const [discountValue, setDiscountValue] = useState('15');
  const [maxRedemptions, setMaxRedemptions] = useState('');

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

  const saveOffer = async () => {
    const res = await upsertSaasCatalogItem({
      entity: 'offer',
      code: offerCode.trim().toUpperCase(),
      name: offerName.trim(),
      discountType,
      discountValue: Number(discountValue),
      maxRedemptions: maxRedemptions.trim() ? Number(maxRedemptions) : null,
      status: 'ACTIVE',
    });
    if (!res.ok) return toast.error(res.error || 'Could not save offer');
    toast.success(`Saved offer ${offerCode.trim().toUpperCase()}`);
    setEditOffer(false);
    setOfferCode('');
    setOfferName('');
    await load();
  };

  return (
    <div className="space-y-4">
      <PageTitle
        title={section === 'plans' ? 'Plans' : section === 'addons' ? 'Add-ons & packages' : 'Offers'}
        bn="ক্যাটালগ"
        description="Live Control D1 catalog for subscription plans, SMS/feature add-ons, and discount offers."
        actions={
          <>
            {section === 'offers' && (
              <Button kind="primary" onClick={() => setEditOffer(true)}>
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
                </tr>
              </thead>
              <tbody>
                {plans.length === 0 ? (
                  <EmptyRow cols={6} text="No plans configured." />
                ) : (
                  plans.map((p) => (
                    <tr key={p.id} className="border-b border-ink-100 last:border-0">
                      <td className={`${td} font-mono text-xs font-semibold`}>{p.code}</td>
                      <td className={td}>{p.name}</td>
                      <td className={`${td} font-semibold`}>{formatBdtMinor(p.priceMinor)}</td>
                      <td className={td}>{p.maxShops} shop(s) · {p.maxUsers} user(s)</td>
                      <td className={`${td} text-xs text-ink-600`}>{p.features.join(', ')}</td>
                      <td className={td}><Badge tone={p.status === 'ACTIVE' ? 'success' : 'neutral'}>{p.status}</Badge></td>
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
                  <th className={th}>Payload</th>
                  <th className={th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {addons.length === 0 ? (
                  <EmptyRow cols={6} text="No add-ons configured." />
                ) : (
                  addons.map((a) => (
                    <tr key={a.id} className="border-b border-ink-100 last:border-0">
                      <td className={`${td} font-mono text-xs font-semibold`}>{a.code}</td>
                      <td className={td}>{a.name}</td>
                      <td className={td}><Badge tone="info">{a.kind}</Badge></td>
                      <td className={`${td} font-semibold`}>{formatBdtMinor(a.priceMinor)}</td>
                      <td className={`${td} font-mono text-xs text-ink-600`}>{JSON.stringify(a.payload)}</td>
                      <td className={td}><Badge tone={a.status === 'ACTIVE' ? 'success' : 'neutral'}>{a.status}</Badge></td>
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
                  <th className={th}>Redemptions</th>
                  <th className={th}>Status</th>
                </tr>
              </thead>
              <tbody>
                {offers.length === 0 ? (
                  <EmptyRow cols={5} text="No discount offers configured yet." />
                ) : (
                  offers.map((o) => (
                    <tr key={o.id} className="border-b border-ink-100 last:border-0">
                      <td className={`${td} font-mono text-xs font-semibold`}>{o.code}</td>
                      <td className={td}>{o.name}</td>
                      <td className={td}>
                        {o.discountType === 'PERCENT' ? `${o.discountValue}%` : formatBdtMinor(o.discountValue)}
                      </td>
                      <td className={td}>
                        {o.redemptionsCount} / {o.maxRedemptions ?? '∞'}
                      </td>
                      <td className={td}><Badge tone={o.status === 'ACTIVE' ? 'success' : 'neutral'}>{o.status}</Badge></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editOffer && (
        <Modal
          title="Upsert Discount Offer"
          onClose={() => setEditOffer(false)}
          footer={
            <>
              <Button onClick={() => setEditOffer(false)}>Cancel</Button>
              <Button kind="primary" onClick={() => void saveOffer()}>Save Offer</Button>
            </>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Code"><Input value={offerCode} onChange={setOfferCode} placeholder="EID20" /></Field>
              <Field label="Name"><Input value={offerName} onChange={setOfferName} placeholder="Eid 20% Promo" /></Field>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Field label="Type">
                <Select value={discountType} onChange={(v) => setDiscountType(v as 'PERCENT' | 'FIXED_MINOR')} options={['PERCENT', 'FIXED_MINOR']} />
              </Field>
              <Field label="Value"><Input type="number" min={1} value={discountValue} onChange={setDiscountValue} /></Field>
              <Field label="Max Uses"><Input type="number" min={1} value={maxRedemptions} onChange={setMaxRedemptions} placeholder="Unlimited" /></Field>
            </div>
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
