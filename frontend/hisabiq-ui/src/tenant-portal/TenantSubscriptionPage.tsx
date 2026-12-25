import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  CreditCard,
  FileText,
  Layers,
  LifeBuoy,
  Lock,
  MessageSquareText,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import {
  createOwnerPortalInvoice,
  formatPortalBdt,
  formatPortalDate,
  submitOwnerPortalPayment,
  type PortalAddonItem,
  type PortalInvoiceItem,
  type PortalPlanItem,
} from '../integration/tenant-portal-client.ts';
import { useTenantPortal } from './TenantPortalProvider';
import { BusinessesManagerSection } from './MultiShopControls';

const STATUS_BADGE_CLS: Record<string, string> = {
  ACTIVE: 'bg-success-bg text-success',
  PAID: 'bg-success-bg text-success',
  APPROVED: 'bg-success-bg text-success',
  TRIAL: 'bg-teal-50 text-teal-800 dark:bg-teal-950/70 dark:text-teal-200',
  GRACE: 'bg-warning-bg text-warning',
  PAST_DUE: 'bg-warning-bg text-warning',
  VERIFICATION_PENDING: 'bg-warning-bg text-warning',
  UNPAID: 'bg-ink-50 text-ink-700',
  EXPIRED: 'bg-danger-bg text-danger',
  SUSPENDED: 'bg-danger-bg text-danger',
  REJECTED: 'bg-danger-bg text-danger',
};

const FEATURE_LABELS: Record<string, string> = {
  'invoices.premium': '6-Design Premium Invoice Studio',
  'pos.receipt_print': 'POS Receipt Printing',
  'reports.sales_summary': 'Sales Summary Report',
  'reports.stock': 'Stock & Inventory Valuation Report',
  'reports.due': 'Due & Collection Report',
  'reports.profit': 'Profit & Margin Report',
  'reports.daybook': 'Daybook Report',
  'reports.balance_sheet': 'Balance Sheet Report',
  'sms.gateway': 'SMS Gateway Alerts',
  'backup.r2': 'Cloud R2 Backup',
};

export function TenantSubscriptionPage({ embedded = false }: { embedded?: boolean }) {
  const { text } = useUiCopy();
  const { isPreview, loading, unavailable, staffDenied, error, data, refreshPortal } = useTenantPortal();

  const [orderModal, setOrderModal] = useState<
    | { kind: 'PLAN_RENEWAL' | 'PLAN_UPGRADE'; plan: PortalPlanItem }
    | { kind: 'ADDON' | 'SMS_PACK' | 'FEATURE_UNLOCK'; addon: PortalAddonItem }
    | null
  >(null);
  const [orderMonths, setOrderMonths] = useState('1');
  const [offerCode, setOfferCode] = useState('');
  const [orderBusy, setOrderBusy] = useState(false);
  const [orderError, setOrderError] = useState('');

  const [payInvoice, setPayInvoice] = useState<PortalInvoiceItem | null>(null);
  const [payMethod, setPayMethod] = useState<'BKASH' | 'NAGAD' | 'ROCKET' | 'BANK'>('BKASH');
  const [senderNumber, setSenderNumber] = useState('');
  const [trxId, setTrxId] = useState('');
  const [referenceNote, setReferenceNote] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState('');

  if (staffDenied) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 text-center shadow-card" data-portal-staff-denied="">
        <Lock className="mx-auto size-7 text-ink-400" aria-hidden="true" />
        <h2 className="mt-2 text-base font-semibold text-ink">
          {text('Owner Access Only', 'শুধুমাত্র ব্যবসার মালিকের জন্য')}
        </h2>
        <p className="mt-1 text-xs text-ink-500">
          {text(
            'Subscription billing, plan upgrades, and business switching are restricted to the Owner account.',
            'সাবস্ক্রিপশন, বিলিং এবং ব্যবসা পরিচালনা শুধুমাত্র মালিক অ্যাকাউন্ট থেকে করা যাবে।',
          )}
        </p>
      </div>
    );
  }

  if (unavailable) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 shadow-card" data-portal-unavailable="">
        <h2 className="text-base font-semibold text-ink">
          {text('Subscription Portal Not Enabled Yet', 'সাবস্ক্রিপশন পোর্টাল এখনো চালু হয়নি')}
        </h2>
        <p className="mt-1 text-xs text-ink-500">
          {text(
            'Your shop operates with full access while billing portal controls remain disabled on this server.',
            'এই সার্ভারে বিলিং পোর্টাল চালু না থাকায় আপনার ব্যবসা সম্পূর্ণ সচল আছে।',
          )}
        </p>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="space-y-3" aria-busy="true">
        <div className="h-24 animate-pulse rounded-xl bg-ink-50" />
        <div className="h-44 animate-pulse rounded-xl bg-ink-50" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-danger/30 bg-danger-bg p-4 text-xs text-danger">
        <p className="font-medium">{error || text('Unable to load subscription details.', 'সাবস্ক্রিপশন তথ্য লোড করা যায়নি।')}</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => void refreshPortal()}>
          {text('Retry', 'আবার চেষ্টা করুন')}
        </Button>
      </div>
    );
  }

  const { subscription, shop, effectiveFeatures, smsBalance, invoices, payments, catalog, settings, shopsSummary } = data;
  const featureEntries = Object.entries(effectiveFeatures || {});
  const paymentChannels = Object.entries(settings.payment_channels || {}).filter(
    ([, cfg]) => cfg && cfg.enabled !== false && (cfg.number || cfg.accountNumber),
  );

  const submitInvoiceOrder = async () => {
    if (!orderModal) return;
    setOrderError('');
    if (isPreview) {
      toast.info(text('Preview mode: invoice creation uses live Control D1 pricing.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে ইনভয়েস তৈরি হবে।'));
      setOrderModal(null);
      return;
    }
    setOrderBusy(true);
    try {
      const monthsNum = Math.max(1, Math.min(24, Number.parseInt(orderMonths, 10) || 1));
      const res = await createOwnerPortalInvoice(
        'plan' in orderModal
          ? {
              kind: orderModal.kind,
              planCode: orderModal.plan.code,
              months: monthsNum,
              offerCode: offerCode.trim() || undefined,
            }
          : {
              kind: orderModal.kind,
              addonCode: orderModal.addon.code,
              offerCode: offerCode.trim() || undefined,
              shopId: shop.shopId,
            },
      );
      if (!res.ok || !res.data?.invoice) {
        setOrderError(res.message || text('Could not create invoice.', 'ইনভয়েস তৈরি করা যায়নি।'));
        return;
      }
      toast.success(
        text(
          `Invoice ${res.data.invoice.invoiceNumber} created (${formatPortalBdt(res.data.invoice.amountMinor)}).`,
          `ইনভয়েস ${res.data.invoice.invoiceNumber} তৈরি হয়েছে (${formatPortalBdt(res.data.invoice.amountMinor)})।`,
        ),
      );
      const createdInv = res.data.invoice;
      setOrderModal(null);
      setOfferCode('');
      await refreshPortal();
      setPayInvoice(createdInv);
    } finally {
      setOrderBusy(false);
    }
  };

  const submitPayment = async () => {
    if (!payInvoice) return;
    setPayError('');
    if (senderNumber.trim().length < 6 || trxId.trim().length < 4) {
      setPayError(text('Enter your sender number and valid Transaction ID (TrxID).', 'প্রেরকের নম্বর এবং সঠিক TrxID লিখুন।'));
      return;
    }
    if (isPreview) {
      toast.info(text('Preview mode: payment verification runs on live Control D1.', 'প্রিভিউ মোড: লাইভ অ্যাকাউন্টে পেমেন্ট যাচাই হবে।'));
      setPayInvoice(null);
      return;
    }
    setPayBusy(true);
    try {
      const res = await submitOwnerPortalPayment({
        invoiceId: payInvoice.id,
        method: payMethod,
        senderNumber: senderNumber.trim(),
        trxId: trxId.trim().toUpperCase(),
        amountMinor: payInvoice.amountMinor,
        referenceNote: referenceNote.trim(),
      });
      if (!res.ok) {
        setPayError(
          res.status === 409
            ? res.message || text('This Transaction ID or invoice already has a pending payment.', 'এই TrxID বা ইনভয়েসের পেমেন্ট ইতিমধ্যে জমা আছে।')
            : res.message || text('Could not submit payment proof.', 'পেমেন্ট প্রমাণ জমা দেওয়া যায়নি।'),
        );
        return;
      }
      toast.success(text('Payment proof submitted for verification.', 'পেমেন্ট প্রমাণ যাচাইয়ের জন্য জমা হয়েছে।'));
      setPayInvoice(null);
      setSenderNumber('');
      setTrxId('');
      setReferenceNote('');
      await refreshPortal();
    } finally {
      setPayBusy(false);
    }
  };

  return (
    <div className="space-y-5" data-tenant-subscription-page="">
      {!embedded && (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-ink">
              {text('Subscription & Billing', 'সাবস্ক্রিপশন ও বিলিং')}
            </h1>
            <p className="mt-0.5 text-xs text-ink-500">
              {isPreview
                ? text('Interactive preview · live billing & quotas connect automatically on your hosted shop.', 'প্রিভিউ মোড · লাইভ শপে স্বয়ংক্রিয়ভাবে বিলিং ও কোটা যুক্ত হবে।')
                : text('Manage your plan, businesses, SMS credits, invoices, and payment proofs.', 'প্ল্যান, ব্যবসা, এসএমএস ক্রেডিট, ইনভয়েস এবং পেমেন্ট প্রমাণ পরিচালনা করুন।')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/app/support"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-ink hover:bg-ink-50"
            >
              <LifeBuoy className="size-4 text-teal-600" aria-hidden="true" />
              {text('Support & Access', 'সাপোর্ট ও অ্যাক্সেস')}
            </Link>
            <Button size="sm" variant="outline" onClick={() => void refreshPortal()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {text('Refresh', 'রিফ্রেশ')}
            </Button>
          </div>
        </header>
      )}

      {/* Top KPI summary cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
              {text('Current Plan', 'বর্তমান প্ল্যান')}
            </span>
            <Layers className="size-4 text-teal-600" aria-hidden="true" />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span className="text-xl font-semibold text-ink">{subscription.planName}</span>
            <span
              className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${STATUS_BADGE_CLS[subscription.effectiveStatus] || 'bg-ink-50 text-ink-700'}`}
            >
              {subscription.effectiveStatus}
            </span>
          </div>
          <p className="mt-1 text-xs text-ink-500">
            {subscription.endsAtMs
              ? text(`Renews / ends ${formatPortalDate(subscription.endsAtMs)}`, `মেয়াদ: ${formatPortalDate(subscription.endsAtMs)}`)
              : text('Legacy continuous access', 'নিরবচ্ছিন্ন অ্যাক্সেস')}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
              {text('Businesses & Team', 'ব্যবসা ও স্টাফ সীমা')}
            </span>
            <ShieldCheck className="size-4 text-teal-600" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-xl font-semibold tabular-nums text-ink">
            {shopsSummary.activeShopCount} / {shopsSummary.maxShops}
            <span className="ml-1 text-xs font-normal text-ink-500">{text('shops', 'ব্যবসা')}</span>
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {text(`Up to ${subscription.maxUsers} staff seats per shop`, `প্রতি ব্যবসায় সর্বোচ্চ ${subscription.maxUsers} জন স্টাফ`)}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
              {text('SMS Credits', 'এসএমএস ক্রেডিট')}
            </span>
            <MessageSquareText className="size-4 text-teal-600" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-xl font-semibold tabular-nums text-ink">
            {smsBalance.toLocaleString('en-IN')}
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {text('Shared across your owner account', 'আপনার মালিক অ্যাকাউন্টের মোট ব্যালেন্স')}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
              {text('Open Invoices', 'বকেয়া ইনভয়েস')}
            </span>
            <FileText className="size-4 text-teal-600" aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-xl font-semibold tabular-nums text-ink">
            {invoices.filter((i) => i.status === 'UNPAID' || i.status === 'VERIFICATION_PENDING').length}
          </p>
          <p className="mt-1 text-xs text-ink-500">
            {text(`${invoices.length} total billing document(s)`, `মোট ${invoices.length}টি বিলিং ইনভয়েস`)}
          </p>
        </div>
      </div>

      {/* Multi-shop Switcher + Self-Service Create + Downgrade Freeze / Monthly Swap */}
      <BusinessesManagerSection
        shops={shopsSummary.shops}
        plans={catalog.plans}
        activeShopCount={shopsSummary.activeShopCount}
        maxShops={shopsSummary.maxShops}
        monthlySwapUsed={shopsSummary.monthlySwapUsed}
        dhakaYearMonth={shopsSummary.dhakaYearMonth}
        isPreview={isPreview}
        onRefresh={refreshPortal}
      />

      {/* Plans & Add-ons Catalog */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            {text('Plans & Add-ons', 'প্ল্যান ও অ্যাড-অন')}
          </h2>
          <p className="mt-0.5 text-xs text-ink-500">
            {text(
              'Select a plan to renew or upgrade. Early renewals automatically stack days onto your current expiry date.',
              'প্ল্যান রিনিউ বা আপগ্রেড করুন। আগাম রিনিউ করলে বর্তমান মেয়াদের সাথে নতুন দিন যোগ হবে।',
            )}
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {catalog.plans.map((plan) => {
            const isCurrent = plan.code === subscription.planCode;
            return (
              <div
                key={plan.code}
                className={`flex flex-col justify-between rounded-xl border p-4 ${
                  isCurrent
                    ? 'border-teal-500 bg-teal-50/40 dark:bg-teal-950/30'
                    : 'border-border bg-background'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-ink">{plan.name}</h3>
                    {isCurrent && (
                      <span className="rounded-md bg-teal-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        {text('Current', 'বর্তমান')}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-lg font-semibold tabular-nums text-ink">
                    {formatPortalBdt(plan.priceMinor)}
                    <span className="text-xs font-normal text-ink-500">/mo</span>
                  </p>
                  <p className="mt-1 text-xs text-ink-500">
                    {plan.maxShops} {plan.maxShops === 1 ? 'shop' : 'shops'} · {plan.maxUsers} users
                  </p>
                  {plan.description && (
                    <p className="mt-1.5 text-xs leading-snug text-ink-600">{plan.description}</p>
                  )}
                </div>
                {plan.priceMinor > 0 && (
                  <Button
                    size="sm"
                    variant={isCurrent ? 'default' : 'outline'}
                    className="mt-3 w-full"
                    onClick={() => {
                      setOrderMonths('1');
                      setOfferCode('');
                      setOrderError('');
                      setOrderModal({
                        kind: isCurrent ? 'PLAN_RENEWAL' : 'PLAN_UPGRADE',
                        plan,
                      });
                    }}
                  >
                    {isCurrent ? text('Renew Plan', 'রিনিউ করুন') : text('Choose Plan', 'নির্বাচন করুন')}
                  </Button>
                )}
              </div>
            );
          })}
        </div>

        {catalog.addons.length > 0 && (
          <div className="pt-2">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
              {text('SMS Packs & Add-ons', 'এসএমএস প্যাক ও অ্যাড-অন')}
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {catalog.addons.map((addon) => (
                <div
                  key={addon.code}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">{addon.name}</p>
                    <p className="text-xs text-ink-500">
                      {formatPortalBdt(addon.priceMinor)} · {addon.kind}
                    </p>
                    {addon.description && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-600">{addon.description}</p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setOfferCode('');
                      setOrderError('');
                      setOrderModal({
                        kind: addon.kind === 'SMS_PACK' ? 'SMS_PACK' : addon.kind === 'FEATURE' ? 'FEATURE_UNLOCK' : 'ADDON',
                        addon,
                      });
                    }}
                  >
                    {text('Order', 'অর্ডার')}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Payment Instructions + Active Features & Quotas */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center gap-2">
            <Wallet className="size-4 text-teal-600" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold text-ink">
              {text('Payment Channels', 'পেমেন্ট মাধ্যম')}
            </h2>
          </div>
          {paymentChannels.length === 0 ? (
            <p className="text-xs text-ink-500">
              {text('Contact support for manual bKash / Nagad / Bank payment instructions.', 'পেমেন্ট নম্বরের জন্য সাপোর্টে যোগাযোগ করুন।')}
            </p>
          ) : (
            <ul className="space-y-2 text-xs">
              {paymentChannels.map(([channel, cfg]) => (
                <li
                  key={channel}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2"
                >
                  <span className="font-semibold uppercase text-ink">{channel}</span>
                  <span className="font-mono text-ink-700">
                    {cfg.number || cfg.accountNumber}
                    {cfg.accountType ? ` (${cfg.accountType})` : cfg.bankName ? ` · ${cfg.bankName}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-teal-600" aria-hidden="true" />
            <h2 className="text-[15px] font-semibold text-ink">
              {text('Included Features & Quotas', 'ফিচার ও কোটা')}
            </h2>
          </div>
          {featureEntries.length === 0 ? (
            <p className="text-xs text-ink-500">{text('Standard ERP modules included.', 'স্ট্যান্ডার্ড ইআরপি মডিউল সচল।')}</p>
          ) : (
            <ul className="space-y-1.5 text-xs">
              {featureEntries.map(([key, feat]) => (
                <li
                  key={key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2"
                >
                  <span className="font-medium text-ink">{FEATURE_LABELS[key] || key}</span>
                  <span className="flex items-center gap-2">
                    {feat.usageLimit != null && (
                      <span className="font-mono text-[11px] text-ink-500">
                        {feat.usageUsed} / {feat.usageLimit} ({feat.usagePeriod})
                      </span>
                    )}
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                        feat.enabled
                          ? 'bg-success-bg text-success'
                          : 'bg-ink-50 text-ink-500'
                      }`}
                    >
                      {feat.enabled ? text('Enabled', 'চালু') : text('Locked', 'লক')}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Invoices & Payments */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-card">
        <div className="flex items-center gap-2">
          <CreditCard className="size-4 text-teal-600" aria-hidden="true" />
          <h2 className="text-[15px] font-semibold text-ink">
            {text('Invoices & Payment Verification', 'ইনভয়েস ও পেমেন্ট যাচাই')}
          </h2>
        </div>

        {invoices.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-ink-500">
            {text('No billing invoices yet. Choose a plan or SMS pack above to generate an invoice.', 'এখনো কোনো ইনভয়েস নেই। উপরে থেকে প্ল্যান বা এসএমএস প্যাক বাছাই করুন।')}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {invoices.map((inv) => {
              const relatedPayments = payments.filter((p) => p.invoiceId === inv.id);
              const rejectedPayment = relatedPayments.find((p) => p.status === 'REJECTED');
              return (
                <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-xs">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-ink">{inv.invoiceNumber}</span>
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${STATUS_BADGE_CLS[inv.status] || 'bg-ink-50 text-ink-700'}`}
                      >
                        {inv.status}
                      </span>
                    </div>
                    <p className="mt-0.5 text-ink-600">
                      {inv.description} · {formatPortalDate(inv.createdAtMs)}
                    </p>
                    {inv.status === 'UNPAID' && rejectedPayment?.rejectionReason && (
                      <p className="mt-0.5 text-danger">
                        {text(`Previous proof rejected: ${rejectedPayment.rejectionReason}`, `আগের প্রমাণ বাতিল: ${rejectedPayment.rejectionReason}`)}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold tabular-nums text-ink">
                      {formatPortalBdt(inv.amountMinor)}
                    </span>
                    {inv.status === 'UNPAID' && (
                      <Button
                        size="sm"
                        onClick={() => {
                          setPayError('');
                          setPayInvoice(inv);
                        }}
                        data-submit-payment-btn={inv.invoiceNumber}
                      >
                        {text('Submit Payment Proof', 'পেমেন্ট প্রমাণ দিন')}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Create Server-Priced Invoice Modal */}
      <Dialog open={orderModal !== null} onOpenChange={(next) => !next && setOrderModal(null)}>
        <DialogContent className="max-w-md">
          <DialogTitle>
            {orderModal && 'plan' in orderModal
              ? text(`${orderModal.plan.name} Plan Invoice`, `${orderModal.plan.name} প্ল্যান ইনভয়েস`)
              : orderModal && 'addon' in orderModal
                ? orderModal.addon.name
                : text('Create Invoice', 'ইনভয়েস তৈরি')}
          </DialogTitle>
          <DialogDescription>
            {text(
              'Final amount is calculated strictly by the server from the live catalog and optional promo code.',
              'সঠিক মূল্য সার্ভার থেকে স্বয়ংক্রিয়ভাবে হিসাব করা হবে।',
            )}
          </DialogDescription>
          <div className="mt-3 space-y-3 text-sm">
            {orderModal && 'plan' in orderModal && (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-ink-700">{text('Duration (Months)', 'মেয়াদ (মাস)')}</span>
                <select
                  value={orderMonths}
                  onChange={(e) => setOrderMonths(e.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink"
                >
                  <option value="1">1 Month</option>
                  <option value="3">3 Months</option>
                  <option value="6">6 Months</option>
                  <option value="12">12 Months</option>
                </select>
              </label>
            )}
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink-700">{text('Offer / Promo Code (Optional)', 'অফার কোড (ঐচ্ছিক)')}</span>
              <Input
                value={offerCode}
                onChange={(e) => setOfferCode(e.target.value.toUpperCase())}
                placeholder="e.g. EID20"
              />
            </label>
            {orderError && <p role="alert" className="rounded-lg bg-danger-bg p-2.5 text-xs text-danger">{orderError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setOrderModal(null)} disabled={orderBusy}>
                {text('Cancel', 'বাতিল')}
              </Button>
              <Button onClick={() => void submitInvoiceOrder()} disabled={orderBusy}>
                {orderBusy ? text('Creating…', 'তৈরি হচ্ছে…') : text('Generate Invoice', 'ইনভয়েস তৈরি করুন')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Submit Payment Proof Modal */}
      <Dialog open={payInvoice !== null} onOpenChange={(next) => !next && setPayInvoice(null)}>
        <DialogContent className="max-w-md">
          <DialogTitle>{text('Submit Payment Proof', 'পেমেন্ট প্রমাণ জমা দিন')}</DialogTitle>
          <DialogDescription>
            {payInvoice
              ? text(
                  `Invoice ${payInvoice.invoiceNumber} · Exact amount ${formatPortalBdt(payInvoice.amountMinor)}`,
                  `ইনভয়েস ${payInvoice.invoiceNumber} · পরিমাণ ${formatPortalBdt(payInvoice.amountMinor)}`,
                )
              : ''}
          </DialogDescription>
          <div className="mt-3 space-y-3 text-sm">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink-700">{text('Payment Method', 'পেমেন্ট মাধ্যম')}</span>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as 'BKASH' | 'NAGAD' | 'ROCKET' | 'BANK')}
                className="h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm text-ink"
              >
                <option value="BKASH">bKash</option>
                <option value="NAGAD">Nagad</option>
                <option value="ROCKET">Rocket</option>
                <option value="BANK">Bank Transfer</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink-700">{text('Sender Mobile / Account', 'প্রেরকের নম্বর')}</span>
              <Input
                value={senderNumber}
                onChange={(e) => setSenderNumber(e.target.value)}
                placeholder="017XXXXXXXX"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink-700">{text('Transaction ID (TrxID)', 'ট্রানজেকশন আইডি (TrxID)')}</span>
              <Input
                value={trxId}
                onChange={(e) => setTrxId(e.target.value.toUpperCase())}
                placeholder="e.g. BKS987654321"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-ink-700">{text('Note (Optional)', 'নোট (ঐচ্ছিক)')}</span>
              <Input
                value={referenceNote}
                onChange={(e) => setReferenceNote(e.target.value)}
                placeholder={text('Optional payment note', 'ঐচ্ছিক নোট')}
              />
            </label>
            {payError && <p role="alert" className="rounded-lg bg-danger-bg p-2.5 text-xs text-danger">{payError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setPayInvoice(null)} disabled={payBusy}>
                {text('Cancel', 'বাতিল')}
              </Button>
              <Button onClick={() => void submitPayment()} disabled={payBusy}>
                {payBusy ? text('Submitting…', 'জমা হচ্ছে…') : text('Submit Proof', 'প্রমাণ জমা দিন')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
