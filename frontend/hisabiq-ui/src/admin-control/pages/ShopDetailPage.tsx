import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft, Ban, CalendarPlus, Clock, Database, ExternalLink, KeyRound, Lock, LogOut, Mail,
  Plus, RefreshCw, ShieldAlert, ShieldOff, SlidersHorizontal, Unlock,
} from 'lucide-react';
import { adminToast as toast } from '../AdminToast';
import { Badge, Button, Card, EmptyRow, Field, Input, Modal, Notice, Panel, Select, Tabs, td, th } from '../AdminUi';
import {
  adjustSaasSmsCredits,
  applyShopAccountControl,
  bootstrapShopPoolDb,
  canControlShopAccounts,
  endSupportSession,
  extendSupportSession,
  fetchRecoveryEvents,
  fetchSaasAuditLog,
  fetchSaasShopDetail,
  fetchSaasSupportRequests,
  fetchSaasSupportSessions,
  formatAdminDate,
  formatAdminDateTime,
  formatBdtMinor,
  startHostedSupportVisit,
  startSupportSessionApproved,
  updateSaasSubscription,
  type OwnerRecoveryEventItem,
  type SaasAuditEventItem,
  type SaasFeatureGrantItem,
  type SaasShopDetailResponse,
  type SaasSupportRequestItem,
  type SaasSupportSessionItem,
  type ShopAccountControlAction,
} from '../adminApi';
import {
  AssistedSafeConfigModal,
  FeatureQuotaEditorModal,
  RecoverOwnerGmailModal,
  SecurityFreezeModal,
  SupportConsentRequestModal,
  TotpEmergencyOverrideModal,
} from '../AdminModals';
import { ShopContactCrmCard } from '../components/ShopContactCrmCard';
import { ShopDeleteDangerCard } from '../components/ShopDeleteDangerCard';
import { canManageCrm, isSuperAdminSession } from '../crmApi';
import { useAdminShell } from '../AdminShell';

type DetailTab = 'overview' | 'plan' | 'support' | 'security' | 'history';

function shopControlMeta(action: ShopAccountControlAction): {
  title: string;
  confirmLabel: string;
  danger: boolean;
  description: string;
} {
  switch (action) {
    case 'block_signin':
      return {
        title: 'Block Sign-In (সাইন-ইন ব্লক)',
        confirmLabel: 'Block Sign-In',
        danger: true,
        description: 'Immediately blocks Owner & Staff sign-in and revokes all active browser sessions for this shop.',
      };
    case 'unblock_signin':
      return {
        title: 'Unblock Sign-In (সাইন-ইন চালু)',
        confirmLabel: 'Unblock Sign-In',
        danger: false,
        description: 'Restores Owner & Staff sign-in access for this shop.',
      };
    case 'suspend':
      return {
        title: 'Suspend Store Account (অ্যাকাউন্ট সাসপেন্ড)',
        confirmLabel: 'Suspend Store',
        danger: true,
        description: 'Suspends the shop subscription, blocks writes/sign-in, and revokes active sessions until unsuspended.',
      };
    case 'unsuspend':
      return {
        title: 'Unsuspend Store Account (সাসপেন্ড প্রত্যাহার)',
        confirmLabel: 'Unsuspend Store',
        danger: false,
        description: 'Restores the shop from SUSPENDED back to its prior subscription status.',
      };
    case 'force_signout':
      return {
        title: 'Force Sign-Out All Devices',
        confirmLabel: 'Force Sign-Out',
        danger: true,
        description: 'Invalidates every active Owner & Staff session cookie across all devices without blocking future logins.',
      };
    case 'extend_trial':
      return {
        title: 'Extend Trial Period (ট্রায়াল মেয়াদ বাড়ান)',
        confirmLabel: 'Extend Trial',
        danger: false,
        description: 'Extends the shop trial expiry by the selected number of days (1–90 days).',
      };
    case 'expire_trial':
      return {
        title: 'Expire Trial Immediately (ট্রায়াল শেষ করুন)',
        confirmLabel: 'Expire Trial Now',
        danger: true,
        description: 'Marks this trial expired immediately; the Owner ERP switches to read-only renewal mode.',
      };
  }
}

export function ShopDetailPage() {
  const { tenantId: shopId = '' } = useParams();
  const { session, refreshShell } = useAdminShell();
  const canControlAccount = canControlShopAccounts(session);
  const [tab, setTab] = useState<DetailTab>('overview');
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<SaasShopDetailResponse | null>(null);
  const [requests, setRequests] = useState<SaasSupportRequestItem[]>([]);
  const [sessions, setSessions] = useState<SaasSupportSessionItem[]>([]);
  const [auditEvents, setAuditEvents] = useState<SaasAuditEventItem[]>([]);
  const [recoveryEvents, setRecoveryEvents] = useState<OwnerRecoveryEventItem[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  // Inline plan/SMS quick forms
  const [planCode, setPlanCode] = useState('PRO');
  const [subStatus, setSubStatus] = useState('ACTIVE');
  const [billingState, setBillingState] = useState<'ACTIVE' | 'PLAN_FROZEN'>('ACTIVE');
  const [addDays, setAddDays] = useState('');
  const [smsDelta, setSmsDelta] = useState('100');
  const [smsNote, setSmsNote] = useState('');

  // Modals
  const [featureModal, setFeatureModal] = useState<SaasFeatureGrantItem | 'new' | null>(null);
  const [overrideModal, setOverrideModal] = useState(false);
  const [consentModal, setConsentModal] = useState(false);
  const [freezeModal, setFreezeModal] = useState(false);
  const [recoverModal, setRecoverModal] = useState(false);
  const [safeConfigModal, setSafeConfigModal] = useState(false);

  // M17 Account Access Control modal state
  const [accountCtrlAction, setAccountCtrlAction] = useState<ShopAccountControlAction | null>(null);
  const [accountCtrlReason, setAccountCtrlReason] = useState('');
  const [accountCtrlDays, setAccountCtrlDays] = useState('7');
  const [accountCtrlBusy, setAccountCtrlBusy] = useState(false);

  const load = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      const [detRes, reqRes, sessRes, auditRes, recRes] = await Promise.all([
        fetchSaasShopDetail(shopId),
        fetchSaasSupportRequests({ shopId, limit: 25 }),
        fetchSaasSupportSessions({ shopId, limit: 25 }),
        fetchSaasAuditLog({ shopId, limit: 40 }),
        fetchRecoveryEvents(shopId),
      ]);
      if (detRes.ok && detRes.data) {
        setDetail(detRes.data);
        setPlanCode(detRes.data.subscription.planCode);
        setSubStatus(detRes.data.subscription.status);
        setBillingState(detRes.data.shop.billingState);
      } else {
        setDetail(null);
      }
      if (reqRes.ok && reqRes.data) setRequests(reqRes.data.requests || []);
      if (sessRes.ok && sessRes.data) setSessions(sessRes.data.sessions || []);
      if (auditRes.ok && auditRes.data) setAuditEvents(auditRes.data.events || []);
      if (recRes.ok && recRes.data) setRecoveryEvents(recRes.data.events || []);
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  if (loading && !detail) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading business">
        <div className="h-28 animate-pulse rounded-xl bg-card" />
        <div className="h-64 animate-pulse rounded-xl bg-card" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div role="alert" className="rounded-xl border border-ink-100 bg-card p-6 text-center shadow-card">
        <p className="text-[13px] font-medium text-ink">Business {shopId} not found in Control D1.</p>
        <Link to="/saas/tenants" className="mt-2 inline-block text-xs font-medium text-teal-700 hover:underline">
          Back to businesses
        </Link>
      </div>
    );
  }

  const {
    shop,
    ownerAccount,
    siblingShops,
    subscription,
    accountControl,
    featureGrants,
    smsBalance,
    recentInvoices,
    recentPayments,
  } = detail;
  const isSigninBlocked = Boolean(accountControl?.signinBlocked);
  const isAccountSuspended = Boolean(accountControl?.suspended) || subscription.status === 'SUSPENDED';
  const activeSession = sessions.find((s) => s.active && s.expiresAtMs > nowMs && s.endedAtMs === null) ?? null;
  const approvedRequest = requests.find((r) => r.effectiveStatus === 'APPROVED') ?? null;
  const remainingMin = activeSession ? Math.max(0, Math.ceil((activeSession.expiresAtMs - nowMs) / 60_000)) : 0;
  const capRemainingMin = activeSession ? Math.max(0, Math.ceil((activeSession.maxExpiresAtMs - activeSession.expiresAtMs) / 60_000)) : 0;

  const openAccountControl = (action: ShopAccountControlAction) => {
    setAccountCtrlAction(action);
    setAccountCtrlReason('');
    setAccountCtrlDays('7');
  };

  const onConfirmAccountControl = async () => {
    if (!accountCtrlAction) return;
    if (accountCtrlReason.trim().length < 4) {
      toast.error('Please enter an audit reason (at least 4 characters).');
      return;
    }
    const parsedDays = accountCtrlAction === 'extend_trial' ? Number(accountCtrlDays.trim()) : undefined;
    if (
      accountCtrlAction === 'extend_trial' &&
      (!Number.isInteger(parsedDays) || (parsedDays ?? 0) < 1 || (parsedDays ?? 0) > 90)
    ) {
      toast.error('Enter whole trial extension days between 1 and 90.');
      return;
    }
    setAccountCtrlBusy(true);
    try {
      const res = await applyShopAccountControl({
        shopId: shop.shopId,
        action: accountCtrlAction,
        reason: accountCtrlReason.trim(),
        ...(parsedDays ? { days: parsedDays } : {}),
      });
      if (!res.ok) {
        toast.error(res.error || 'Account control update failed.');
        return;
      }
      toast.success(`Applied ${accountCtrlAction.replace(/_/g, ' ')} on ${shop.businessName}.`);
      setAccountCtrlAction(null);
      await Promise.all([load(), refreshShell()]);
    } finally {
      setAccountCtrlBusy(false);
    }
  };

  const onSyncPool = async () => {
    setBusy(true);
    try {
      const res = await bootstrapShopPoolDb(shop.shopId);
      if (!res.ok) {
        toast.error(res.error || 'Could not sync pool database.');
        return;
      }
      toast.success(`Pool D1 synced for ${shop.businessName}.`);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const onSaveSubscription = async () => {
    setBusy(true);
    try {
      const parsedDays = addDays.trim() ? Number(addDays.trim()) : undefined;
      const res = await updateSaasSubscription({
        shopId: shop.shopId,
        ownerAccountId: ownerAccount?.ownerAccountId,
        planCode,
        status: subStatus,
        billingState,
        ...(parsedDays ? { addDays: parsedDays } : {}),
        reason: 'Updated via Admin Control Center',
      });
      if (!res.ok) {
        toast.error(res.error || 'Subscription update failed.');
        return;
      }
      toast.success(`Updated subscription for ${shop.businessName}.`);
      setAddDays('');
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusy(false);
    }
  };

  const onAdjustSms = async () => {
    const delta = Number(smsDelta.trim());
    if (!Number.isSafeInteger(delta) || delta === 0) {
      toast.error('Enter a non-zero whole number of SMS credits.');
      return;
    }
    setBusy(true);
    try {
      const res = await adjustSaasSmsCredits({
        shopId: shop.shopId,
        ownerAccountId: ownerAccount?.ownerAccountId,
        deltaCredits: delta,
        kind: delta > 0 ? 'GRANT' : 'ADJUSTMENT',
        note: smsNote.trim() || 'Admin manual SMS credit adjustment',
      });
      if (!res.ok) {
        toast.error(res.error || 'SMS credit adjustment failed.');
        return;
      }
      toast.success(`SMS credits updated. New balance: ${res.data?.balanceAfter ?? 0}`);
      setSmsNote('');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const onStartApprovedSupport = async () => {
    if (!approvedRequest) return;
    setBusy(true);
    try {
      const res = await startSupportSessionApproved({
        shopId: shop.shopId,
        requestId: approvedRequest.requestId,
        reason: approvedRequest.reason,
      });
      if (!res.ok) {
        toast.error(res.error || 'Could not start support session.');
        return;
      }
      toast.success('Started 10-minute owner-approved support session.');
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusy(false);
    }
  };

  const onExtendSession = async (mins: 10 | 15) => {
    if (!activeSession) return;
    setBusy(true);
    try {
      const res = await extendSupportSession(activeSession.sessionId, mins);
      if (!res.ok) {
        toast.error(res.error || 'Could not extend support session.');
        return;
      }
      toast.success(`Extended support session by +${mins}m (capped at 60m).`);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const onEndSession = async () => {
    if (!activeSession) return;
    setBusy(true);
    try {
      const res = await endSupportSession(activeSession.sessionId, 'Ended from Shop Workspace');
      if (!res.ok) {
        toast.error(res.error || 'Could not end support session.');
        return;
      }
      toast.success('Support session ended and audited.');
      await Promise.all([load(), refreshShell()]);
    } finally {
      setBusy(false);
    }
  };

  const onLaunchSupportErp = async () => {
    setBusy(true);
    try {
      const res = await startHostedSupportVisit(
        shop.shopId,
        activeSession?.reason || 'Audited read-only support inspection from Control Center',
      );
      if (!res.ok) {
        toast.error(res.error || 'Hosted Support ERP is unavailable for this shop.');
        return;
      }
      window.open('/support/erp', '_blank', 'noopener,noreferrer');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/saas/tenants"
          className="inline-flex items-center gap-1 rounded text-xs text-ink-500 hover:text-teal-700"
        >
          <ArrowLeft className="size-3.5" /> Businesses
        </Link>
        <Button onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Active Support Session Extend Bar (+10m / +15m, max 60m, 1-click /support/erp) */}
      {activeSession && (
        <div
          role="status"
          data-support-extend-bar=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-300 bg-teal-50 px-4 py-3 text-xs text-teal-900 dark:border-teal-700 dark:bg-teal-950/60 dark:text-teal-100"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Clock className="size-4 shrink-0" aria-hidden="true" />
            <span className="font-semibold">
              Active Support Session ({activeSession.accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE' ? 'TOTP Override' : 'Owner Approved'})
            </span>
            <span>· ~{remainingMin}m left</span>
            <span>· Max cap: {formatAdminDateTime(activeSession.maxExpiresAtMs)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button disabled={busy || capRemainingMin <= 0} onClick={() => void onExtendSession(10)}>
              +10m
            </Button>
            <Button disabled={busy || capRemainingMin <= 0} onClick={() => void onExtendSession(15)}>
              +15m
            </Button>
            <Button
              disabled={busy}
              onClick={() => setSafeConfigModal(true)}
              title="Non-financial config only · Zero financial edits · Zero delete"
            >
              <SlidersHorizontal className="size-3.5" />
              Assisted Safe Config Edit
            </Button>
            <Button kind="primary" disabled={busy || session?.supportDiagnosticsEnabled === false} onClick={() => void onLaunchSupportErp()}>
              <ExternalLink className="size-3.5" />
              Open /support/erp
            </Button>
            <Button kind="danger" disabled={busy} onClick={() => void onEndSession()}>
              End
            </Button>
          </div>
        </div>
      )}

      <section className="rounded-xl border border-ink-100 bg-card shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2 text-lg font-semibold tracking-tight text-ink">
              {shop.businessName}
              <Badge tone={subscription.status === 'ACTIVE' ? 'success' : subscription.status === 'EXPIRED' ? 'danger' : 'warning'} dot>
                {subscription.planCode} · {subscription.status}
              </Badge>
              {isSigninBlocked && <Badge tone="danger">Sign-In Blocked</Badge>}
              {isAccountSuspended && <Badge tone="danger">Suspended</Badge>}
              {shop.securityFrozen && <Badge tone="danger">Security Frozen</Badge>}
              {shop.billingState === 'PLAN_FROZEN' && <Badge tone="warning">Plan Frozen</Badge>}
              {detail.lifecycle?.state === 'SOFT_DELETED' && <Badge tone="warning">SOFT_DELETED</Badge>}
              {detail.lifecycle?.state === 'PURGED' && <Badge tone="danger">PURGED</Badge>}
            </h1>
            <p className="mt-0.5 text-xs text-ink-500">
              Shop ID: <span className="font-mono">{shop.shopId}</span> · Owner: {ownerAccount?.primaryEmail || '—'} · Pool: {shop.bindingKey || 'Unbound'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => setFeatureModal('new')}>
              <SlidersHorizontal className="size-4" />
              Feature / Quota
            </Button>
            <Button onClick={() => setConsentModal(true)}>
              <KeyRound className="size-4" />
              Request Consent
            </Button>
            <Button kind="danger" onClick={() => setOverrideModal(true)}>
              <ShieldAlert className="size-4" />
              TOTP Override
            </Button>
          </div>
        </div>

        <dl className="mx-4 mt-3 grid grid-cols-2 gap-x-6 gap-y-1 border-t border-ink-100 pb-2 pt-2 text-[13px] sm:grid-cols-3 lg:grid-cols-6">
          <div>
            <dt className="text-[11px] text-ink-500">Plan / Limits</dt>
            <dd className="font-medium text-ink">{subscription.planName} ({subscription.maxShops} shop / {subscription.maxUsers} users)</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-500">Expires</dt>
            <dd className="font-medium text-ink">{formatAdminDate(subscription.endsAtMs)}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-500">SMS Credits</dt>
            <dd className="font-medium text-ink">{smsBalance.toLocaleString('en-IN')}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-500">Sibling Shops</dt>
            <dd className="font-medium text-ink">{siblingShops.length}</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-500">Provisioning</dt>
            <dd className="font-medium text-ink">{shop.provisioningStage || '—'} ({shop.bound ? 'Bound' : 'Unbound'})</dd>
          </div>
          <div>
            <dt className="text-[11px] text-ink-500">Created</dt>
            <dd className="font-medium text-ink">{formatAdminDate(shop.createdAtMs)}</dd>
          </div>
        </dl>

        <Tabs
          label="Business workspace tabs"
          value={tab}
          onChange={(v) => setTab(v as DetailTab)}
          items={[
            { id: 'overview', label: 'Overview' },
            { id: 'plan', label: 'Plan & Quotas', count: featureGrants.length },
            { id: 'support', label: 'Support & Override', count: requests.length + sessions.length },
            { id: 'security', label: 'Security & Pool' },
            { id: 'history', label: 'Audit History', count: auditEvents.length },
          ]}
        />
      </section>

      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ShopContactCrmCard
              businessName={shop.businessName}
              contact={detail.contact}
              canEditCrm={canManageCrm(session)}
              onLogged={load}
            />
            <Panel
              title="Control D1 Boundary Notice"
              subtitle="Zero direct tenant Shop D1 queries from Control Center metadata views."
            >
              <Notice>
                This workspace reads <strong>Control D1 metadata only</strong> (<code className="font-mono">POST /api/platform/saas/shops/detail</code>).
                To inspect live shop inventory, sales, or cash sessions, start an audited Owner-Approved Support session
                or Super Admin 6-digit TOTP Emergency Override and launch <code>/support/erp</code>.
              </Notice>
              {siblingShops.length > 0 && (
                <div className="mt-3">
                  <p className="text-xs font-semibold text-ink">Sibling Shops under {ownerAccount?.primaryEmail}</p>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {siblingShops.map((sib) => (
                      <li key={sib.shopId} className="flex items-center justify-between rounded-md border border-ink-100 px-2.5 py-1.5">
                        <Link to={`/saas/tenants/${sib.shopId}`} className="font-medium text-teal-700 hover:underline">
                          {sib.businessName}
                        </Link>
                        <Badge tone={sib.billingState === 'PLAN_FROZEN' ? 'warning' : 'success'}>{sib.billingState}</Badge>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Panel>
          </div>

          {/* M17 Account Access & Trial Controls Panel */}
          <Panel
            data-shop-account-controls-card=""
            title="Account Access & Trial Controls (অ্যাকাউন্ট ও ট্রায়াল কন্ট্রোল)"
            subtitle="Block Owner/Staff sign-in, suspend store access, force sign-out all devices, or extend/expire trial."
          >
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
                <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
                  <p className="text-[11px] text-ink-500">Sign-In Access</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <Badge tone={isSigninBlocked ? 'danger' : 'success'} dot>
                      {isSigninBlocked ? 'Sign-In Blocked' : 'Sign-In Allowed'}
                    </Badge>
                  </div>
                  {accountControl?.signinBlockReason && (
                    <p className="mt-1 truncate text-[11px] text-ink-500" title={accountControl.signinBlockReason}>
                      {accountControl.signinBlockReason}
                    </p>
                  )}
                </div>
                <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
                  <p className="text-[11px] text-ink-500">Store Suspension</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <Badge tone={isAccountSuspended ? 'danger' : 'success'} dot>
                      {isAccountSuspended ? 'Suspended' : 'Active Access'}
                    </Badge>
                  </div>
                  {accountControl?.suspendReason && (
                    <p className="mt-1 truncate text-[11px] text-ink-500" title={accountControl.suspendReason}>
                      {accountControl.suspendReason}
                    </p>
                  )}
                </div>
                <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
                  <p className="text-[11px] text-ink-500">Last Force Sign-Out / Trial Ends</p>
                  <p className="mt-1 font-medium text-ink">
                    {accountControl?.sessionsRevokedBeforeMs
                      ? formatAdminDateTime(accountControl.sessionsRevokedBeforeMs)
                      : 'Never revoked'}
                  </p>
                  <p className="text-[11px] text-ink-500">
                    Expires: {formatAdminDate(subscription.endsAtMs)}
                  </p>
                </div>
              </div>

              {canControlAccount ? (
                <div className="flex flex-wrap items-center gap-2">
                  {isSigninBlocked ? (
                    <Button
                      kind="primary"
                      data-shop-ctrl-btn="unblock_signin"
                      disabled={busy}
                      onClick={() => openAccountControl('unblock_signin')}
                    >
                      <Unlock className="size-3.5" aria-hidden="true" />
                      Unblock Sign-In
                    </Button>
                  ) : (
                    <Button
                      kind="danger"
                      data-shop-ctrl-btn="block_signin"
                      disabled={busy}
                      onClick={() => openAccountControl('block_signin')}
                    >
                      <Ban className="size-3.5" aria-hidden="true" />
                      Block Sign-In
                    </Button>
                  )}

                  {isAccountSuspended ? (
                    <Button
                      kind="primary"
                      data-shop-ctrl-btn="unsuspend"
                      disabled={busy}
                      onClick={() => openAccountControl('unsuspend')}
                    >
                      <Unlock className="size-3.5" aria-hidden="true" />
                      Unsuspend Store
                    </Button>
                  ) : (
                    <Button
                      kind="danger"
                      data-shop-ctrl-btn="suspend"
                      disabled={busy}
                      onClick={() => openAccountControl('suspend')}
                    >
                      <ShieldOff className="size-3.5" aria-hidden="true" />
                      Suspend Store
                    </Button>
                  )}

                  <Button
                    data-shop-ctrl-btn="force_signout"
                    disabled={busy}
                    onClick={() => openAccountControl('force_signout')}
                  >
                    <LogOut className="size-3.5" aria-hidden="true" />
                    Force Sign-Out All Devices
                  </Button>

                  <Button
                    data-shop-ctrl-btn="extend_trial"
                    disabled={busy}
                    onClick={() => openAccountControl('extend_trial')}
                  >
                    <CalendarPlus className="size-3.5" aria-hidden="true" />
                    Extend Trial
                  </Button>

                  {subscription.status === 'TRIAL' && (
                    <Button
                      kind="danger"
                      data-shop-ctrl-btn="expire_trial"
                      disabled={busy}
                      onClick={() => openAccountControl('expire_trial')}
                    >
                      <Clock className="size-3.5" aria-hidden="true" />
                      Expire Trial Now
                    </Button>
                  )}
                </div>
              ) : (
                <p className="text-xs text-ink-500">
                  Read-only access — <code className="font-mono">shops.control</code> permission required to modify account access.
                </p>
              )}
            </div>
          </Panel>

          <Panel title="Recent Invoices & Payments" subtitle="Latest Control D1 billing records for this owner account">
            <div className="space-y-2 text-xs">
              {recentInvoices.length === 0 ? (
                <p className="text-ink-500">No SaaS invoices recorded yet.</p>
              ) : (
                recentInvoices.slice(0, 5).map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between rounded-md border border-ink-100 px-3 py-2">
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{inv.invoiceNumber} · {inv.kind}</p>
                      <p className="truncate text-ink-500">{inv.description}</p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold text-ink">{formatBdtMinor(inv.amountMinor)}</p>
                      <Badge tone={inv.status === 'PAID' ? 'success' : inv.status === 'VERIFICATION_PENDING' ? 'warning' : 'neutral'}>
                        {inv.status}
                      </Badge>
                    </div>
                  </div>
                ))
              )}
              {recentPayments.length > 0 && (
                <p className="pt-1 text-[11px] text-ink-500">
                  Latest payment: {recentPayments[0].paymentNumber} ({recentPayments[0].method} · {recentPayments[0].trxId}) — {recentPayments[0].status}
                </p>
              )}
            </div>
          </Panel>

          <ShopDeleteDangerCard
            shopId={shop.shopId}
            businessName={shop.businessName}
            bindingKey={shop.bindingKey}
            lifecycle={detail.lifecycle}
            deleteWarnings={detail.deleteWarnings}
            isSuperAdmin={isSuperAdminSession(session)}
            onMutated={async () => {
              await Promise.all([load(), refreshShell()]);
            }}
          />
        </div>
      )}

      {tab === 'plan' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel title="Subscription & Billing Lock" subtitle="Owner-account plan and per-shop PLAN_FROZEN state">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Plan">
                  <Select value={planCode} onChange={setPlanCode} options={['FREE', 'COUNTER', 'PRO', 'PLUS']} />
                </Field>
                <Field label="Subscription Status">
                  <Select
                    value={subStatus}
                    onChange={setSubStatus}
                    options={['TRIAL', 'ACTIVE', 'GRACE', 'PAST_DUE', 'EXPIRED', 'SUSPENDED', 'CANCELLED']}
                  />
                </Field>
                <Field label="Shop Billing State">
                  <Select
                    value={billingState}
                    onChange={(v) => setBillingState(v as 'ACTIVE' | 'PLAN_FROZEN')}
                    options={['ACTIVE', 'PLAN_FROZEN']}
                  />
                </Field>
                <Field label="Add Days (optional)">
                  <Input type="number" min={1} value={addDays} onChange={setAddDays} placeholder="30" />
                </Field>
              </div>
              <div className="mt-3 flex justify-end">
                <Button kind="primary" disabled={busy} onClick={() => void onSaveSubscription()}>
                  Save Subscription
                </Button>
              </div>
            </Panel>

            <Panel title="SMS Credit Adjustment" subtitle={`Current owner balance: ${smsBalance} credits`}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Delta Credits (+/-)">
                  <Input type="number" value={smsDelta} onChange={setSmsDelta} placeholder="100" />
                </Field>
                <Field label="Audit Note">
                  <Input value={smsNote} onChange={setSmsNote} placeholder="Manual promo / correction" />
                </Field>
              </div>
              <div className="mt-3 flex justify-end">
                <Button kind="primary" disabled={busy} onClick={() => void onAdjustSms()}>
                  Post SMS Ledger Entry
                </Button>
              </div>
            </Panel>
          </div>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3">
              <div>
                <h2 className="text-[14px] font-semibold text-ink">Granular Feature, Report &amp; Receipt-Print Quota Overrides</h2>
                <p className="text-xs text-ink-500">Per-shop overrides stored in <code className="font-mono">platform_shop_feature_grants</code> + <code className="font-mono">saas_shop_feature_quotas</code>.</p>
              </div>
              <Button kind="primary" onClick={() => setFeatureModal('new')}>
                <Plus className="size-4" />
                Add / Edit Grant
              </Button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-ink-100">
                    <th className={th}>Feature Key</th>
                    <th className={th}>State</th>
                    <th className={th}>Quota / Usage</th>
                    <th className={th}>Expires</th>
                    <th className={th}>Reason</th>
                    <th className={th}>Edit</th>
                  </tr>
                </thead>
                <tbody>
                  {featureGrants.length === 0 ? (
                    <EmptyRow cols={6} text="No per-shop feature/quota overrides configured yet (inheriting plan features)." />
                  ) : (
                    featureGrants.map((g) => (
                      <tr key={g.featureKey} className="border-b border-ink-100 last:border-0">
                        <td className={`${td} font-mono text-xs font-medium`}>{g.featureKey}</td>
                        <td className={td}>
                          <Badge tone={g.active ? 'success' : 'neutral'}>{g.active ? `${g.grantType} ACTIVE` : 'INACTIVE'}</Badge>
                        </td>
                        <td className={td}>
                          {g.usageLimit != null
                            ? `${g.usageUsed ?? 0} / ${g.usageLimit} (${g.usagePeriod || 'LIFETIME'})`
                            : 'Unlimited'}
                        </td>
                        <td className={td}>{formatAdminDate(g.expiresAtMs)}</td>
                        <td className={`${td} max-w-[240px] truncate text-ink-600`}>{g.reason || '—'}</td>
                        <td className={td}>
                          <Button onClick={() => setFeatureModal(g)}>Edit</Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {tab === 'support' && (
        <div className="space-y-4">
          <Panel
            title="Support Access & TOTP Emergency Override"
            subtitle="Owner-approved 30m consent -> 10m session (+10/+15m up to 60m) or Super Admin 6-digit TOTP override."
            actions={
              <div className="flex flex-wrap gap-2">
                <Button kind="primary" onClick={() => setConsentModal(true)}>
                  Request Owner Consent
                </Button>
                {approvedRequest && !activeSession && (
                  <Button kind="primary" disabled={busy} onClick={() => void onStartApprovedSupport()}>
                    Start 10m Session (Approved)
                  </Button>
                )}
                <Button kind="danger" onClick={() => setOverrideModal(true)}>
                  <ShieldAlert className="size-4" />
                  TOTP Emergency Override
                </Button>
              </div>
            }
          >
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">Consent Requests</h3>
                <ul className="mt-2 space-y-2 text-xs">
                  {requests.length === 0 ? (
                    <li className="text-ink-500">No support consent requests for this shop.</li>
                  ) : (
                    requests.map((r) => (
                      <li key={r.requestId} className="rounded-lg border border-ink-100 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <Badge tone={r.effectiveStatus === 'APPROVED' ? 'success' : r.effectiveStatus === 'PENDING' ? 'warning' : 'neutral'}>
                            {r.effectiveStatus}
                          </Badge>
                          <span className="text-ink-500">{formatAdminDateTime(r.requestedAtMs)}</span>
                        </div>
                        <p className="mt-1 text-ink">{r.reason}</p>
                      </li>
                    ))
                  )}
                </ul>
              </div>
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">Support Sessions</h3>
                <ul className="mt-2 space-y-2 text-xs">
                  {sessions.length === 0 ? (
                    <li className="text-ink-500">No support sessions recorded yet.</li>
                  ) : (
                    sessions.map((s) => (
                      <li key={s.sessionId} className="rounded-lg border border-ink-100 p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <Badge tone={s.active ? 'teal' : 'neutral'}>
                            {s.accessMode === 'SUPER_ADMIN_TOTP_OVERRIDE' ? 'TOTP Override' : 'Owner Approved'} · {s.active ? 'ACTIVE' : 'ENDED'}
                          </Badge>
                          <span className="text-ink-500">{formatAdminDateTime(s.startedAtMs)}</span>
                        </div>
                        <p className="mt-1 text-ink">{s.reason}</p>
                        <p className="mt-0.5 text-[11px] text-ink-500">
                          Extensions: {s.extensionsCount} · Owner visible: {s.ownerVisible ? 'Yes' : 'No (hidden)'}
                        </p>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          </Panel>

          <Panel
            title="Assisted Safe Config Edit (Non-Financial)"
            subtitle="TOTP-protected display profile, invoice layout, dashboard cards & table column view only."
            actions={
              <Button
                kind="primary"
                disabled={!activeSession || busy}
                onClick={() => setSafeConfigModal(true)}
              >
                <SlidersHorizontal className="size-4" />
                Open Safe Config Editor
              </Button>
            }
          >
            <div className="space-y-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="warning">Non-financial config only · Zero financial edits · Zero delete</Badge>
                {activeSession ? (
                  <Badge tone="teal">Active Session Ready</Badge>
                ) : (
                  <Badge tone="neutral">Start Support Session Required</Badge>
                )}
              </div>
              <p className="text-ink-600">
                Requires an active support session and a fresh live 6-digit Super Admin TOTP code per save.
                Financial settings, transactions, ledger, stock, and delete actions are strictly forbidden (<code className="font-mono">HTTP 403</code>) even for Super Admin.
              </p>
            </div>
          </Panel>
        </div>
      )}

      {tab === 'security' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="Security Actions & Pool D1 Sync" subtitle="High-privilege Super Admin shop containment & recovery controls">
            <div className="flex flex-wrap gap-2">
              <Button kind={shop.securityFrozen ? 'primary' : 'danger'} onClick={() => setFreezeModal(true)}>
                {shop.securityFrozen ? <Unlock className="size-4" /> : <Lock className="size-4" />}
                {shop.securityFrozen ? 'Unfreeze Shop' : 'Security Freeze Shop'}
              </Button>
              <Button onClick={() => setRecoverModal(true)}>
                <Mail className="size-4" />
                Recover Owner Gmail
              </Button>
              <Button disabled={busy} onClick={() => void onSyncPool()}>
                <Database className="size-4" />
                Sync Pool D1 Schema
              </Button>
            </div>
            <p className="mt-3 text-xs text-ink-500">
              Security Freeze sets <code className="font-mono">platform_shop_owner_access.enabled = 0</code> and fences active Shop D1 write grants,
              strictly separate from billing <code className="font-mono">EXPIRED</code> / <code className="font-mono">PLAN_FROZEN</code> states.
            </p>
          </Panel>

          <Panel title="Recovery & Freeze Events" subtitle="Immutable platform_owner_recovery_events for this shop">
            {recoveryEvents.length === 0 ? (
              <p className="text-xs text-ink-500">No security freeze or Gmail recovery events recorded.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {recoveryEvents.map((ev) => (
                  <li key={ev.eventId} className="rounded-lg border border-ink-100 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <Badge tone={ev.action === 'FREEZE_SHOP' ? 'danger' : 'info'}>{ev.action}</Badge>
                      <span className="text-ink-500">{formatAdminDateTime(ev.createdAtMs)}</span>
                    </div>
                    <p className="mt-1 text-ink">{ev.reason}</p>
                    {ev.newGmail && (
                      <p className="text-[11px] text-ink-500">
                        {ev.previousGmail || '—'} → {ev.newGmail} (Epoch {ev.newSecurityEpoch})
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}

      {tab === 'history' && (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-b border-ink-100">
                  <th className={th}>Timestamp</th>
                  <th className={th}>Actor</th>
                  <th className={th}>Action</th>
                  <th className={th}>Target</th>
                </tr>
              </thead>
              <tbody>
                {auditEvents.length === 0 ? (
                  <EmptyRow cols={4} text="No SaaS audit events recorded for this shop yet." />
                ) : (
                  auditEvents.map((ev) => (
                    <tr key={ev.id} className="border-b border-ink-100 last:border-0">
                      <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>{formatAdminDateTime(ev.createdAtMs)}</td>
                      <td className={td}>
                        <Badge tone="neutral">{ev.actorType}</Badge>{' '}
                        <span className="text-xs text-ink-600">{ev.actorId}</span>
                      </td>
                      <td className={`${td} font-mono text-xs font-medium`}>{ev.action}</td>
                      <td className={`${td} text-xs text-ink-600`}>{ev.targetType} · {ev.targetId.slice(0, 12)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {featureModal && (
        <FeatureQuotaEditorModal
          shopId={shop.shopId}
          businessName={shop.businessName}
          initialGrant={featureModal === 'new' ? null : featureModal}
          onClose={() => setFeatureModal(null)}
          onSaved={load}
        />
      )}
      {overrideModal && (
        <TotpEmergencyOverrideModal
          shopId={shop.shopId}
          businessName={shop.businessName}
          securityFrozen={shop.securityFrozen}
          onClose={() => setOverrideModal(false)}
          onStarted={async () => {
            await Promise.all([load(), refreshShell()]);
          }}
        />
      )}
      {consentModal && (
        <SupportConsentRequestModal
          shopId={shop.shopId}
          businessName={shop.businessName}
          onClose={() => setConsentModal(false)}
          onCreated={async () => {
            await Promise.all([load(), refreshShell()]);
          }}
        />
      )}
      {freezeModal && (
        <SecurityFreezeModal
          shopId={shop.shopId}
          businessName={shop.businessName}
          currentlyFrozen={shop.securityFrozen}
          onClose={() => setFreezeModal(false)}
          onDone={load}
        />
      )}
      {recoverModal && (
        <RecoverOwnerGmailModal
          shopId={shop.shopId}
          businessName={shop.businessName}
          currentGmail={ownerAccount?.primaryEmail || ''}
          siblingCount={siblingShops.length}
          onClose={() => setRecoverModal(false)}
          onDone={load}
        />
      )}
      {safeConfigModal && activeSession && (
        <AssistedSafeConfigModal
          shopId={shop.shopId}
          sessionId={activeSession.sessionId}
          businessName={shop.businessName}
          accessMode={activeSession.accessMode}
          onClose={() => setSafeConfigModal(false)}
          onSaved={async () => {
            await Promise.all([load(), refreshShell()]);
          }}
        />
      )}
      {accountCtrlAction && (() => {
        const meta = shopControlMeta(accountCtrlAction);
        return (
          <Modal
            title={meta.title}
            dialogProps={{ 'data-shop-ctrl-modal': '' }}
            onClose={() => setAccountCtrlAction(null)}
            footer={
              <>
                <Button onClick={() => setAccountCtrlAction(null)}>Cancel</Button>
                <Button
                  kind={meta.danger ? 'danger' : 'primary'}
                  data-shop-ctrl-confirm=""
                  disabled={accountCtrlBusy || accountCtrlReason.trim().length < 4}
                  onClick={() => void onConfirmAccountControl()}
                >
                  {accountCtrlBusy ? 'Applying...' : meta.confirmLabel}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <div className="rounded-lg border border-ink-100 bg-ink-50/50 p-3">
                <p className="font-semibold text-ink">{shop.businessName}</p>
                <p className="text-ink-500">
                  {ownerAccount?.primaryEmail || 'No email'} · {subscription.planCode} ({subscription.status})
                </p>
              </div>
              <p className="text-ink-600">{meta.description}</p>
              {accountCtrlAction === 'extend_trial' && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['7', '14', '30'] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setAccountCtrlDays(d)}
                        className={`hisabiq-button hisabiq-btn-tactile rounded-md border px-2.5 py-1 text-xs font-medium ${
                          accountCtrlDays === d
                            ? 'border-teal-600 bg-teal-600 text-white'
                            : 'border-ink-200 bg-card text-ink hover:bg-ink-50'
                        }`}
                      >
                        +{d} days
                      </button>
                    ))}
                  </div>
                  <Field label="Extension Days (1–90)">
                    <Input
                      type="number"
                      min={1}
                      max={90}
                      value={accountCtrlDays}
                      onChange={setAccountCtrlDays}
                      placeholder="7"
                    />
                  </Field>
                </div>
              )}
              <Field label="Audit Reason (required, min 4 chars)">
                <Input
                  data-shop-ctrl-reason=""
                  value={accountCtrlReason}
                  onChange={setAccountCtrlReason}
                  placeholder="Describe why this access control action is required..."
                />
              </Field>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}
