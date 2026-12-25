import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Ban,
  ChevronRight,
  Download,
  KeyRound,
  LogOut,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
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
  downloadCsv,
  td,
  th,
  type StatusTone,
} from '../AdminUi';
import {
  DEMO_CATEGORY_OPTIONS,
  applyDemoAccountControl,
  canControlDemoAccounts,
  fetchDemoAccounts,
  fetchSaasShops,
  formatAdminDate,
  formatAdminDateTime,
  setDemoStoreGlobalPause,
  type DemoAccountControlAction,
  type DemoAccountDto,
  type DemoAccountsSummary,
  type DemoStoreSettingsDto,
  type SaasShopListItem,
} from '../adminApi';
import { useAdminShell } from '../AdminShell';

const STATUS_TONE: Record<string, StatusTone> = {
  ACTIVE: 'success',
  TRIAL: 'info',
  GRACE: 'warning',
  PAST_DUE: 'warning',
  EXPIRED: 'danger',
  SUSPENDED: 'danger',
  CANCELLED: 'ink',
};

const DEMO_STATUS_TONE: Record<'ACTIVE' | 'SUSPENDED' | 'BLOCKED', StatusTone> = {
  ACTIVE: 'success',
  SUSPENDED: 'warning',
  BLOCKED: 'danger',
};

type ShopSegmentTab = 'ALL' | 'PAID' | 'TRIAL' | 'DEMO' | 'BLOCKED_OR_SUSPENDED';

interface DemoActionModalState {
  readonly account: DemoAccountDto;
  readonly action: DemoAccountControlAction;
}

const DEFAULT_DEMO_SUMMARY: DemoAccountsSummary = {
  total: 0,
  active: 0,
  suspended: 0,
  blocked: 0,
};

const DEFAULT_DEMO_SETTINGS: DemoStoreSettingsDto = {
  paused: false,
  pauseMessage: '',
  updatedBy: null,
  updatedAtMs: null,
};

function demoActionMeta(action: DemoAccountControlAction): {
  title: string;
  confirmLabel: string;
  danger: boolean;
  needsReason: boolean;
} {
  switch (action) {
    case 'block':
      return { title: 'Block Demo Account (ডেমো অ্যাকাউন্ট ব্লক)', confirmLabel: 'Block Account', danger: true, needsReason: true };
    case 'suspend':
      return { title: 'Suspend Demo Account (ডেমো সাসপেন্ড)', confirmLabel: 'Suspend Account', danger: true, needsReason: true };
    case 'unblock':
      return { title: 'Restore Demo Account (অ্যাকাউন্ট আনব্লক)', confirmLabel: 'Unblock & Restore', danger: false, needsReason: false };
    case 'force_signout':
      return { title: 'Force Sign-Out Demo Devices', confirmLabel: 'Force Sign-Out', danger: true, needsReason: false };
    case 'change_category':
      return { title: 'Unlock / Change Locked Demo Category', confirmLabel: 'Update Category', danger: false, needsReason: false };
    case 'reset_otp':
      return { title: 'Reset Demo OTP Cooldown & Daily Limit', confirmLabel: 'Reset OTP Limits', danger: false, needsReason: false };
  }
}

export function ShopsPage() {
  const navigate = useNavigate();
  const { session } = useAdminShell();
  const canControlDemo = canControlDemoAccounts(session);

  // Unified segment tab: All | Paid | Trial | Demo | Blocked / Suspended
  const [segmentTab, setSegmentTab] = useState<ShopSegmentTab>('ALL');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [lifecycleFilter, setLifecycleFilter] = useState<'ACTIVE' | 'DELETED'>('ACTIVE');
  const [shops, setShops] = useState<SaasShopListItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Demo accounts state
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoDbConnected, setDemoDbConnected] = useState(true);
  const [demoSearch, setDemoSearch] = useState('');
  const [demoStatusFilter, setDemoStatusFilter] = useState<'ALL' | 'ACTIVE' | 'SUSPENDED' | 'BLOCKED'>('ALL');
  const [demoSettings, setDemoSettings] = useState<DemoStoreSettingsDto>(DEFAULT_DEMO_SETTINGS);
  const [demoSummary, setDemoSummary] = useState<DemoAccountsSummary>(DEFAULT_DEMO_SUMMARY);
  const [demoAccounts, setDemoAccounts] = useState<DemoAccountDto[]>([]);
  const [flashDemoGmail, setFlashDemoGmail] = useState<string | null>(null);

  // Demo modals
  const [pauseModalOpen, setPauseModalOpen] = useState(false);
  const [pauseMsgInput, setPauseMsgInput] = useState('');
  const [pauseBusy, setPauseBusy] = useState(false);

  const [demoActionModal, setDemoActionModal] = useState<DemoActionModalState | null>(null);
  const [demoReason, setDemoReason] = useState('');
  const [demoNewCategory, setDemoNewCategory] = useState('hardware');
  const [demoActionBusy, setDemoActionBusy] = useState(false);

  const loadShops = useCallback(async () => {
    setLoading(true);
    try {
      const effectiveStatus =
        segmentTab === 'PAID' || segmentTab === 'TRIAL' || segmentTab === 'BLOCKED_OR_SUSPENDED'
          ? segmentTab
          : statusFilter === 'ALL'
            ? undefined
            : statusFilter;
      const res = await fetchSaasShops({
        search: search.trim() || undefined,
        statusFilter: effectiveStatus,
        lifecycleFilter,
        limit: 100,
      });
      if (res.ok && res.data) {
        setShops(res.data.shops || []);
      }
    } finally {
      setLoading(false);
    }
  }, [search, segmentTab, statusFilter, lifecycleFilter]);

  const loadDemoAccounts = useCallback(async () => {
    setDemoLoading(true);
    try {
      const res = await fetchDemoAccounts({
        search: demoSearch.trim() || undefined,
        statusFilter: demoStatusFilter,
        limit: 100,
      });
      if (res.ok && res.data) {
        setDemoDbConnected(res.data.demoDbConnected !== false);
        setDemoSettings(res.data.storeSettings || DEFAULT_DEMO_SETTINGS);
        setDemoSummary(res.data.summary || DEFAULT_DEMO_SUMMARY);
        setDemoAccounts(res.data.accounts || []);
      }
    } finally {
      setDemoLoading(false);
    }
  }, [demoSearch, demoStatusFilter]);

  useEffect(() => {
    if (segmentTab === 'DEMO') return;
    if (!search.trim()) {
      void loadShops();
      return;
    }
    const timer = window.setTimeout(() => void loadShops(), 150);
    return () => window.clearTimeout(timer);
  }, [segmentTab, search, loadShops]);

  useEffect(() => {
    if (segmentTab !== 'DEMO') return;
    if (!demoSearch.trim()) {
      void loadDemoAccounts();
      return;
    }
    const timer = window.setTimeout(() => void loadDemoAccounts(), 120);
    return () => window.clearTimeout(timer);
  }, [segmentTab, demoSearch, loadDemoAccounts]);

  const handleSegmentChange = (nextTab: string) => {
    const cast = nextTab as ShopSegmentTab;
    setSegmentTab(cast);
    if (cast === 'ALL') setStatusFilter('ALL');
    else if (cast === 'PAID') setStatusFilter('PAID');
    else if (cast === 'TRIAL') setStatusFilter('TRIAL');
    else if (cast === 'BLOCKED_OR_SUSPENDED') setStatusFilter('BLOCKED_OR_SUSPENDED');
  };

  const openDemoPauseModal = () => {
    setPauseMsgInput(
      demoSettings.pauseMessage ||
        'Interactive demo is temporarily paused for maintenance. Please try again shortly.',
    );
    setPauseModalOpen(true);
  };

  const onConfirmGlobalPause = async () => {
    setPauseBusy(true);
    try {
      const nextPaused = !demoSettings.paused;
      const res = await setDemoStoreGlobalPause({
        paused: nextPaused,
        pauseMessage: nextPaused ? pauseMsgInput.trim() : '',
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Could not update Demo Store pause state.');
        return;
      }
      setDemoSettings(res.data.storeSettings);
      setPauseModalOpen(false);
      toast.success(
        nextPaused
          ? 'Global Demo Store paused — demo.myhisabiq.com now shows maintenance notice.'
          : 'Global Demo Store resumed — interactive demo is live.',
      );
      await loadDemoAccounts();
    } finally {
      setPauseBusy(false);
    }
  };

  const openDemoControlModal = (account: DemoAccountDto, action: DemoAccountControlAction) => {
    setDemoActionModal({ account, action });
    setDemoReason('');
    setDemoNewCategory(account.lockedCategory || 'hardware');
  };

  const onConfirmDemoControl = async () => {
    if (!demoActionModal) return;
    const meta = demoActionMeta(demoActionModal.action);
    if (meta.needsReason && demoReason.trim().length < 4) {
      toast.error('Please enter a short audit reason (at least 4 characters).');
      return;
    }
    setDemoActionBusy(true);
    try {
      const res = await applyDemoAccountControl({
        canonicalGmail: demoActionModal.account.canonicalGmail,
        mobileKey: demoActionModal.account.mobileKey,
        action: demoActionModal.action,
        reason: demoReason.trim() || `Admin action: ${demoActionModal.action}`,
        ...(demoActionModal.action === 'change_category' ? { newCategory: demoNewCategory } : {}),
      });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Demo account control failed.');
        return;
      }
      const updatedGmail = demoActionModal.account.canonicalGmail;
      setDemoActionModal(null);
      toast.success(`Updated demo account ${updatedGmail} (${demoActionModal.action}).`);
      setFlashDemoGmail(updatedGmail);
      window.setTimeout(() => {
        setFlashDemoGmail((prev) => (prev === updatedGmail ? null : prev));
      }, 1500);
      await loadDemoAccounts();
    } finally {
      setDemoActionBusy(false);
    }
  };

  const isBusy = segmentTab === 'DEMO' ? demoLoading : loading;

  return (
    <div className="space-y-4">
      <PageTitle
        title="Businesses"
        bn="ব্যবসা প্রতিষ্ঠান ও অ্যাকাউন্ট কন্ট্রোল"
        description="Unified Paid, Trial, and Demo store roster with sign-in blocking, suspension, trial management, and global Demo Store pause controls."
        actions={
          <>
            {segmentTab !== 'DEMO' && (
              <Button
                onClick={() =>
                  downloadCsv('hisabiq-shops.csv', [
                    ['Shop ID', 'Business', 'Owner Email', 'Plan', 'Sub Status', 'Sign-In Blocked', 'Suspended', 'Billing State', 'Security Frozen', 'Pool Binding', 'Expires'],
                    ...shops.map((s) => [
                      s.shopId,
                      s.businessName,
                      s.ownerEmail,
                      s.planCode,
                      s.subscriptionStatus,
                      s.signinBlocked ? 'BLOCKED' : 'OK',
                      s.suspended ? 'SUSPENDED' : 'OK',
                      s.billingState,
                      s.securityFrozen ? 'FROZEN' : 'ACTIVE',
                      s.bindingKey || '—',
                      formatAdminDate(s.endsAtMs),
                    ]),
                  ])
                }
              >
                <Download className="size-4" />
                CSV
              </Button>
            )}
            <Button
              onClick={() => void (segmentTab === 'DEMO' ? loadDemoAccounts() : loadShops())}
              disabled={isBusy}
            >
              <RefreshCw className={`size-4 ${isBusy ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </>
        }
      />

      <Card>
        <Tabs
          label="Business account segment filter"
          value={segmentTab}
          onChange={handleSegmentChange}
          items={[
            { id: 'ALL', label: 'All' },
            { id: 'PAID', label: 'Paid' },
            { id: 'TRIAL', label: 'Trial' },
            { id: 'DEMO', label: 'Demo' },
            { id: 'BLOCKED_OR_SUSPENDED', label: 'Blocked / Suspended' },
          ]}
        />

        {segmentTab === 'DEMO' ? (
          <div data-demo-accounts-panel="" className="space-y-4 p-4">
            {/* Global Demo Store Pause / Maintenance Banner */}
            <div
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${
                demoSettings.paused
                  ? 'border-danger/35 bg-danger-bg/60 text-danger'
                  : 'border-teal-200 bg-teal-50/50 text-teal-900 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-100'
              }`}
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {demoSettings.paused ? (
                    <PauseCircle className="size-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="size-4 shrink-0 text-teal-600" aria-hidden="true" />
                  )}
                  <span className="text-xs font-semibold">
                    {demoSettings.paused ? 'Demo Store Paused' : 'Demo Store Live'}
                  </span>
                  <Badge tone={demoSettings.paused ? 'danger' : 'success'} dot>
                    {demoSettings.paused ? 'MAINTENANCE' : 'ONLINE'}
                  </Badge>
                  {!demoDbConnected && <Badge tone="warning">DEMO_DB Unbound</Badge>}
                </div>
                <p className="text-xs opacity-90">
                  {demoSettings.paused
                    ? demoSettings.pauseMessage || 'Demo store sign-in and interactive sessions are globally paused.'
                    : 'Visitors on demo.myhisabiq.com can verify OTP and explore locked industry demos.'}
                </p>
              </div>
              {canControlDemo && (
                <Button
                  kind={demoSettings.paused ? 'primary' : 'danger'}
                  data-demo-global-pause-btn=""
                  disabled={!demoDbConnected}
                  onClick={openDemoPauseModal}
                >
                  {demoSettings.paused ? (
                    <>
                      <PlayCircle className="size-4" aria-hidden="true" />
                      Resume Demo Store
                    </>
                  ) : (
                    <>
                      <PauseCircle className="size-4" aria-hidden="true" />
                      Pause Demo Store
                    </>
                  )}
                </Button>
              )}
            </div>

            <SummaryStrip
              items={[
                { label: 'Total Demo Accounts', value: demoSummary.total },
                { label: 'Active Demo Users', value: demoSummary.active, tone: 'success' },
                { label: 'Suspended', value: demoSummary.suspended, tone: demoSummary.suspended > 0 ? 'warning' : undefined },
                { label: 'Blocked', value: demoSummary.blocked, tone: demoSummary.blocked > 0 ? 'danger' : undefined },
              ]}
            />

            <div className="flex flex-wrap items-center gap-2">
              <SearchBox
                value={demoSearch}
                onChange={setDemoSearch}
                placeholder="Search demo Gmail, BD mobile, shop name, or category"
              />
              <div className="w-full sm:w-[170px]">
                <Select
                  label="Demo access status"
                  value={demoStatusFilter}
                  onChange={(v) => setDemoStatusFilter(v as 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'BLOCKED')}
                  options={[
                    { value: 'ALL', label: 'All demo users' },
                    { value: 'ACTIVE', label: 'Active' },
                    { value: 'SUSPENDED', label: 'Suspended' },
                    { value: 'BLOCKED', label: 'Blocked' },
                  ]}
                />
              </div>
            </div>

            {/* Desktop Demo Accounts Table */}
            <div className="hidden overflow-x-auto rounded-lg border border-ink-100 lg:block">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-ink-100 bg-ink-50/60">
                    <th className={th}>Demo Business / User</th>
                    <th className={th}>Gmail &amp; Mobile</th>
                    <th className={th}>Locked Category</th>
                    <th className={th}>Access Status</th>
                    <th className={th}>Visits / Last Seen</th>
                    <th className={th}>Controls</th>
                  </tr>
                </thead>
                <tbody>
                  {demoLoading ? (
                    [0, 1].map((i) => (
                      <tr key={i} className="border-b border-ink-100">
                        <td colSpan={6} className="px-4 py-3">
                          <div className="h-4 animate-pulse rounded bg-ink-50" />
                        </td>
                      </tr>
                    ))
                  ) : demoAccounts.length === 0 ? (
                    <EmptyRow
                      cols={6}
                      text={
                        demoDbConnected
                          ? 'No verified demo accounts match this filter yet.'
                          : 'DEMO_DB is not bound on this environment.'
                      }
                    />
                  ) : (
                    demoAccounts.map((acct) => (
                      <tr
                        key={acct.canonicalGmail}
                        data-hisabiq-row-flash={flashDemoGmail === acct.canonicalGmail ? 'success' : undefined}
                        className="border-b border-ink-100 transition-colors last:border-0 hover:bg-ink-50/50"
                      >
                        <td className={td}>
                          <p className="font-medium text-ink">{acct.shopName || 'Demo Shop'}</p>
                          <p className="text-[11px] text-ink-500">{acct.ownerName || '—'}</p>
                        </td>
                        <td className={td}>
                          <p className="text-xs font-medium text-ink">{acct.canonicalGmail}</p>
                          <p className="font-mono text-[11px] text-ink-500">{acct.mobileKey || '—'}</p>
                        </td>
                        <td className={td}>
                          <Badge tone="teal">{acct.lockedCategory || '—'}</Badge>
                        </td>
                        <td className={td}>
                          <div className="space-y-0.5">
                            <Badge tone={DEMO_STATUS_TONE[acct.accessStatus] || 'neutral'} dot>
                              {acct.accessStatus}
                            </Badge>
                            {acct.controlReason && (
                              <p className="max-w-[180px] truncate text-[11px] text-ink-500" title={acct.controlReason}>
                                {acct.controlReason}
                              </p>
                            )}
                          </div>
                        </td>
                        <td className={`${td} whitespace-nowrap text-xs text-ink-600`}>
                          <div>{acct.visitCount} visit{acct.visitCount === 1 ? '' : 's'}</div>
                          <div className="text-[11px] text-ink-400">{formatAdminDateTime(acct.lastVisitMs)}</div>
                        </td>
                        <td className={td}>
                          {canControlDemo ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {acct.accessStatus === 'ACTIVE' ? (
                                <>
                                  <Button
                                    kind="danger"
                                    data-demo-action-btn="block"
                                    onClick={() => openDemoControlModal(acct, 'block')}
                                    className="h-7 px-2 text-[11px]"
                                  >
                                    <Ban className="size-3" aria-hidden="true" />
                                    Block
                                  </Button>
                                  <Button
                                    data-demo-action-btn="suspend"
                                    onClick={() => openDemoControlModal(acct, 'suspend')}
                                    className="h-7 px-2 text-[11px]"
                                  >
                                    <ShieldAlert className="size-3" aria-hidden="true" />
                                    Suspend
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  kind="primary"
                                  data-demo-action-btn="unblock"
                                  onClick={() => openDemoControlModal(acct, 'unblock')}
                                  className="h-7 px-2 text-[11px]"
                                >
                                  Unblock
                                </Button>
                              )}
                              <Button
                                data-demo-action-btn="change_category"
                                onClick={() => openDemoControlModal(acct, 'change_category')}
                                className="h-7 px-2 text-[11px]"
                                title="Unlock / change locked industry category"
                              >
                                <SlidersHorizontal className="size-3" aria-hidden="true" />
                                Category
                              </Button>
                              <Button
                                data-demo-action-btn="reset_otp"
                                onClick={() => openDemoControlModal(acct, 'reset_otp')}
                                className="h-7 px-2 text-[11px]"
                                title="Reset OTP cooldown & daily limit"
                              >
                                <KeyRound className="size-3" aria-hidden="true" />
                                Reset OTP
                              </Button>
                              <Button
                                data-demo-action-btn="force_signout"
                                onClick={() => openDemoControlModal(acct, 'force_signout')}
                                className="h-7 px-2 text-[11px]"
                                title="Invalidate active demo cookies"
                              >
                                <LogOut className="size-3" aria-hidden="true" />
                                Sign Out
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-ink-400">Read-only</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Demo Cards */}
            <ul className="divide-y divide-ink-100 rounded-lg border border-ink-100 lg:hidden">
              {demoLoading ? (
                <li className="p-4">
                  <div className="h-12 animate-pulse rounded bg-ink-50" />
                </li>
              ) : demoAccounts.length === 0 ? (
                <li className="p-6 text-center text-[13px] text-ink-500">
                  {demoDbConnected ? 'No demo accounts match.' : 'DEMO_DB unbound.'}
                </li>
              ) : (
                demoAccounts.map((acct) => (
                  <li key={acct.canonicalGmail} className="space-y-2 p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-ink">{acct.shopName || 'Demo Shop'}</p>
                        <p className="truncate text-[11px] text-ink-500">
                          {acct.canonicalGmail} · {acct.mobileKey || '—'}
                        </p>
                      </div>
                      <Badge tone={DEMO_STATUS_TONE[acct.accessStatus] || 'neutral'} dot>
                        {acct.accessStatus}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-500">
                      <Badge tone="teal">{acct.lockedCategory || '—'}</Badge>
                      <span>{acct.visitCount} visits</span>
                      {acct.controlReason && <span className="truncate">· {acct.controlReason}</span>}
                    </div>
                    {canControlDemo && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {acct.accessStatus === 'ACTIVE' ? (
                          <>
                            <Button kind="danger" onClick={() => openDemoControlModal(acct, 'block')} className="h-8 px-2.5 text-xs">
                              Block
                            </Button>
                            <Button onClick={() => openDemoControlModal(acct, 'suspend')} className="h-8 px-2.5 text-xs">
                              Suspend
                            </Button>
                          </>
                        ) : (
                          <Button kind="primary" onClick={() => openDemoControlModal(acct, 'unblock')} className="h-8 px-2.5 text-xs">
                            Unblock
                          </Button>
                        )}
                        <Button onClick={() => openDemoControlModal(acct, 'change_category')} className="h-8 px-2.5 text-xs">
                          Category
                        </Button>
                        <Button onClick={() => openDemoControlModal(acct, 'reset_otp')} className="h-8 px-2.5 text-xs">
                          Reset OTP
                        </Button>
                        <Button onClick={() => openDemoControlModal(acct, 'force_signout')} className="h-8 px-2.5 text-xs">
                          Sign Out
                        </Button>
                      </div>
                    )}
                  </li>
                ))
              )}
            </ul>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
              <div className="inline-flex shrink-0 rounded-lg border border-ink-200 bg-ink-50 p-0.5">
                <button
                  type="button"
                  onClick={() => setLifecycleFilter('ACTIVE')}
                  className={`hisabiq-button hisabiq-btn-tactile rounded-md px-2.5 py-1 text-xs font-medium ${
                    lifecycleFilter === 'ACTIVE'
                      ? 'bg-card text-ink ring-1 ring-ink-200/80'
                      : 'text-ink-500 hover:text-ink'
                  }`}
                >
                  Active
                </button>
                <button
                  type="button"
                  onClick={() => setLifecycleFilter('DELETED')}
                  className={`hisabiq-button hisabiq-btn-tactile rounded-md px-2.5 py-1 text-xs font-medium ${
                    lifecycleFilter === 'DELETED'
                      ? 'bg-card text-danger ring-1 ring-danger/30'
                      : 'text-ink-500 hover:text-ink'
                  }`}
                >
                  Deleted &amp; Purged
                </button>
              </div>
              <SearchBox value={search} onChange={setSearch} placeholder="Search business name, owner Gmail, or shop ID" />
              <div className="w-full sm:w-[190px]">
                <Select
                  label="Status"
                  value={statusFilter}
                  onChange={(v) => {
                    setStatusFilter(v);
                    if (v === 'PAID' || v === 'TRIAL' || v === 'BLOCKED_OR_SUSPENDED' || v === 'ALL') {
                      setSegmentTab(v);
                    } else {
                      setSegmentTab('ALL');
                    }
                  }}
                  options={[
                    { value: 'ALL', label: 'All statuses' },
                    { value: 'PAID', label: 'Paid (Active)' },
                    { value: 'ACTIVE', label: 'Active' },
                    { value: 'TRIAL', label: 'Trial' },
                    { value: 'GRACE', label: 'Grace' },
                    { value: 'PAST_DUE', label: 'Past Due' },
                    { value: 'EXPIRED', label: 'Expired' },
                    { value: 'SUSPENDED', label: 'Suspended' },
                    { value: 'BLOCKED_OR_SUSPENDED', label: 'Blocked / Suspended' },
                  ]}
                />
              </div>
            </div>

            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-ink-100">
                    <th className={th}>Business</th>
                    <th className={th}>Owner Gmail</th>
                    <th className={th}>Plan &amp; Status</th>
                    <th className={th}>Account Access / Lock</th>
                    <th className={`${th} hidden xl:table-cell`}>Pool Slot</th>
                    <th className={th}>Expires</th>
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
                  ) : shops.length === 0 ? (
                    <EmptyRow cols={7} text="No businesses match this filter in Control D1." />
                  ) : (
                    shops.map((s) => (
                      <tr
                        key={s.shopId}
                        onClick={() => navigate(`/saas/tenants/${s.shopId}`)}
                        className="cursor-pointer border-b border-ink-100 transition-colors last:border-0 hover:bg-ink-50/60"
                      >
                        <td className={td}>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              to={`/saas/tenants/${s.shopId}`}
                              onClick={(e) => e.stopPropagation()}
                              className="font-medium text-ink hover:text-teal-700 hover:underline"
                            >
                              {s.businessName}
                            </Link>
                            {s.lifecycleState === 'SOFT_DELETED' && <Badge tone="warning">SOFT_DELETED</Badge>}
                            {s.lifecycleState === 'PURGED' && <Badge tone="danger">PURGED</Badge>}
                            {s.isPilotShop && <Badge tone="info">Pilot</Badge>}
                          </div>
                          <p className="font-mono text-[11px] text-ink-500">{s.shopId.slice(0, 8)}…</p>
                        </td>
                        <td className={td}>{s.ownerEmail || '—'}</td>
                        <td className={`${td} whitespace-nowrap`}>
                          <span className="mr-1.5 font-medium">{s.planCode}</span>
                          <Badge tone={STATUS_TONE[s.subscriptionStatus] || 'neutral'} dot>
                            {s.subscriptionStatus}
                          </Badge>
                        </td>
                        <td className={td}>
                          <div className="flex flex-wrap gap-1">
                            {s.signinBlocked && <Badge tone="danger">Sign-In Blocked</Badge>}
                            {s.suspended && <Badge tone="danger">Suspended</Badge>}
                            {s.securityFrozen && <Badge tone="danger">Security Frozen</Badge>}
                            {s.billingState === 'PLAN_FROZEN' && <Badge tone="warning">Plan Frozen</Badge>}
                            {!s.signinBlocked && !s.suspended && !s.securityFrozen && s.billingState !== 'PLAN_FROZEN' && (
                              <Badge tone="success">Access OK</Badge>
                            )}
                          </div>
                        </td>
                        <td className={`${td} hidden xl:table-cell`}>
                          <span className="font-mono text-xs text-ink-600">{s.bindingKey || 'Unbound'}</span>
                          {s.provisioningStage && (
                            <span className="block text-[11px] text-ink-500">{s.provisioningStage}</span>
                          )}
                        </td>
                        <td className={`${td} whitespace-nowrap`}>{formatAdminDate(s.endsAtMs)}</td>
                        <td className={td} onClick={(e) => e.stopPropagation()}>
                          <Link
                            to={`/saas/tenants/${s.shopId}`}
                            className="hisabiq-button hisabiq-btn-tactile inline-flex h-8 items-center rounded-md border border-ink-200 px-2.5 text-xs font-medium text-ink hover:border-teal-300 hover:bg-teal-50/60"
                          >
                            Manage
                          </Link>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-ink-100 lg:hidden">
              {loading ? (
                <li className="p-4">
                  <div className="h-10 animate-pulse rounded bg-ink-50" />
                </li>
              ) : shops.length === 0 ? (
                <li className="p-6 text-center text-[13px] text-ink-500">No businesses match.</li>
              ) : (
                shops.map((s) => (
                  <li key={s.shopId}>
                    <Link to={`/saas/tenants/${s.shopId}`} className="flex items-center gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="truncate text-[13px] font-medium text-ink">{s.businessName}</p>
                          {s.signinBlocked && <Badge tone="danger">Sign-In Blocked</Badge>}
                          {s.suspended && <Badge tone="danger">Suspended</Badge>}
                          {s.lifecycleState === 'SOFT_DELETED' && <Badge tone="warning">SOFT_DELETED</Badge>}
                          {s.lifecycleState === 'PURGED' && <Badge tone="danger">PURGED</Badge>}
                          {s.isPilotShop && <Badge tone="info">Pilot</Badge>}
                        </div>
                        <p className="truncate text-[11px] text-ink-500">
                          {s.ownerEmail} · {s.planCode} · {s.subscriptionStatus}
                        </p>
                      </div>
                      <Badge
                        tone={
                          s.signinBlocked || s.suspended || s.securityFrozen
                            ? 'danger'
                            : STATUS_TONE[s.subscriptionStatus] || 'neutral'
                        }
                        dot
                      >
                        {s.signinBlocked ? 'Blocked' : s.suspended ? 'Suspended' : s.securityFrozen ? 'Frozen' : s.subscriptionStatus}
                      </Badge>
                      <ChevronRight className="size-4 shrink-0 text-ink-300" aria-hidden="true" />
                    </Link>
                  </li>
                ))
              )}
            </ul>
          </>
        )}
      </Card>

      {/* Global Demo Store Pause / Resume Modal */}
      {pauseModalOpen && (
        <Modal
          title={demoSettings.paused ? 'Resume Demo Store' : 'Pause Global Demo Store (ডেমো স্টোর পজ)'}
          dialogProps={{ 'data-demo-pause-modal': '' }}
          onClose={() => setPauseModalOpen(false)}
          footer={
            <>
              <Button onClick={() => setPauseModalOpen(false)}>Cancel</Button>
              <Button
                kind={demoSettings.paused ? 'primary' : 'danger'}
                data-demo-pause-confirm=""
                disabled={pauseBusy}
                onClick={() => void onConfirmGlobalPause()}
              >
                {pauseBusy ? 'Saving...' : demoSettings.paused ? 'Resume Demo Store' : 'Pause Demo Store'}
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-xs text-ink-600">
            {demoSettings.paused ? (
              <p>
                Resuming immediately re-enables interactive OTP sign-in and demo browsing on{' '}
                <code className="font-mono">demo.myhisabiq.com</code>.
              </p>
            ) : (
              <>
                <p>
                  Pausing blocks new OTP logins and active demo requests on{' '}
                  <code className="font-mono">demo.myhisabiq.com</code> with your maintenance message below. Paid &amp; Trial shops are unaffected.
                </p>
                <Field label="Maintenance Message (shown to visitors)">
                  <Textarea
                    data-demo-pause-message=""
                    value={pauseMsgInput}
                    onChange={setPauseMsgInput}
                    placeholder="Scheduled demo maintenance window..."
                  />
                </Field>
              </>
            )}
          </div>
        </Modal>
      )}

      {/* Demo Account Control Action Modal */}
      {demoActionModal && (() => {
        const meta = demoActionMeta(demoActionModal.action);
        return (
          <Modal
            title={meta.title}
            dialogProps={{ 'data-demo-control-modal': '' }}
            onClose={() => setDemoActionModal(null)}
            footer={
              <>
                <Button onClick={() => setDemoActionModal(null)}>Cancel</Button>
                <Button
                  kind={meta.danger ? 'danger' : 'primary'}
                  data-demo-control-confirm=""
                  disabled={demoActionBusy || (meta.needsReason && demoReason.trim().length < 4)}
                  onClick={() => void onConfirmDemoControl()}
                >
                  {demoActionBusy ? 'Applying...' : meta.confirmLabel}
                </Button>
              </>
            }
          >
            <div className="space-y-3 text-xs">
              <div className="rounded-lg border border-ink-100 bg-ink-50/50 p-3">
                <p className="font-semibold text-ink">{demoActionModal.account.shopName || 'Demo Account'}</p>
                <p className="text-ink-500">
                  {demoActionModal.account.canonicalGmail} · {demoActionModal.account.mobileKey || 'No mobile'} · Category:{' '}
                  <span className="font-mono">{demoActionModal.account.lockedCategory || '—'}</span>
                </p>
              </div>

              {demoActionModal.action === 'change_category' && (
                <Field label="New Locked Demo Category">
                  <Select
                    value={demoNewCategory}
                    onChange={setDemoNewCategory}
                    options={[...DEMO_CATEGORY_OPTIONS]}
                  />
                </Field>
              )}

              <Field
                label={meta.needsReason ? 'Audit Reason (required, min 4 chars)' : 'Audit Reason (optional)'}
              >
                <Input
                  data-demo-control-reason=""
                  value={demoReason}
                  onChange={setDemoReason}
                  placeholder="Describe why this demo action is being applied..."
                />
              </Field>
            </div>
          </Modal>
        );
      })()}
    </div>
  );
}
