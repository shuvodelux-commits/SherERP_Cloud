import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Download, RefreshCw } from 'lucide-react';
import { Badge, Button, Card, EmptyRow, PageTitle, SearchBox, Select, Tabs, downloadCsv, td, th, type StatusTone } from '../AdminUi';
import { fetchSaasShops, formatAdminDate, type SaasShopListItem } from '../adminApi';

const STATUS_TONE: Record<string, StatusTone> = {
  ACTIVE: 'success',
  TRIAL: 'info',
  GRACE: 'warning',
  PAST_DUE: 'warning',
  EXPIRED: 'danger',
  SUSPENDED: 'danger',
  CANCELLED: 'ink',
};

export function ShopsPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [lifecycleFilter, setLifecycleFilter] = useState<'ACTIVE' | 'DELETED'>('ACTIVE');
  const [shops, setShops] = useState<SaasShopListItem[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSaasShops({
        search: search.trim() || undefined,
        statusFilter: statusFilter === 'ALL' ? undefined : statusFilter,
        lifecycleFilter,
        limit: 100,
      });
      if (res.ok && res.data) {
        setShops(res.data.shops || []);
      }
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, lifecycleFilter]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 150);
    return () => window.clearTimeout(timer);
  }, [load]);

  return (
    <div className="space-y-4">
      <PageTitle
        title="Businesses"
        bn="ব্যবসা প্রতিষ্ঠান"
        description="Live Control D1 roster across all shops. Opening a business reads Control D1 metadata only; live Shop D1 access requires an audited Support session."
        actions={
          <>
            <Button
              onClick={() =>
                downloadCsv('hisabiq-shops.csv', [
                  ['Shop ID', 'Business', 'Owner Email', 'Plan', 'Sub Status', 'Billing State', 'Security Frozen', 'Pool Binding', 'Expires'],
                  ...shops.map((s) => [
                    s.shopId,
                    s.businessName,
                    s.ownerEmail,
                    s.planCode,
                    s.subscriptionStatus,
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
            <Button onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`size-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </>
        }
      />

      <Card>
        <Tabs
          label="Subscription status filter"
          value={statusFilter}
          onChange={setStatusFilter}
          items={[
            { id: 'ALL', label: 'All' },
            { id: 'ACTIVE', label: 'Active' },
            { id: 'TRIAL', label: 'Trial' },
            { id: 'GRACE', label: 'Grace' },
            { id: 'EXPIRED', label: 'Expired' },
            { id: 'SUSPENDED', label: 'Suspended' },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 p-3">
          <div className="inline-flex shrink-0 rounded-lg border border-ink-200 bg-ink-50 p-0.5">
            <button
              type="button"
              onClick={() => setLifecycleFilter('ACTIVE')}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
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
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                lifecycleFilter === 'DELETED'
                  ? 'bg-card text-danger ring-1 ring-danger/30'
                  : 'text-ink-500 hover:text-ink'
              }`}
            >
              Deleted &amp; Purged
            </button>
          </div>
          <SearchBox value={search} onChange={setSearch} placeholder="Search business name, owner Gmail, or shop ID" />
          <div className="w-full sm:w-[160px]">
            <Select
              label="Status"
              value={statusFilter}
              onChange={setStatusFilter}
              options={['ALL', 'ACTIVE', 'TRIAL', 'GRACE', 'PAST_DUE', 'EXPIRED', 'SUSPENDED']}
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
                <th className={th}>Security / Billing Lock</th>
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
                    className="cursor-pointer border-b border-ink-100 last:border-0 hover:bg-ink-50/60"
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
                        {s.securityFrozen ? (
                          <Badge tone="danger">Security Frozen</Badge>
                        ) : (
                          <Badge tone="success">Security OK</Badge>
                        )}
                        {s.billingState === 'PLAN_FROZEN' && <Badge tone="warning">Plan Frozen</Badge>}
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
                        className="inline-flex h-8 items-center rounded-md border border-ink-200 px-2.5 text-xs font-medium text-ink hover:border-teal-300 hover:bg-teal-50/60"
                      >
                        Open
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
                      {s.lifecycleState === 'SOFT_DELETED' && <Badge tone="warning">SOFT_DELETED</Badge>}
                      {s.lifecycleState === 'PURGED' && <Badge tone="danger">PURGED</Badge>}
                      {s.isPilotShop && <Badge tone="info">Pilot</Badge>}
                    </div>
                    <p className="truncate text-[11px] text-ink-500">
                      {s.ownerEmail} · {s.planCode} · {s.subscriptionStatus}
                    </p>
                  </div>
                  <Badge tone={s.securityFrozen ? 'danger' : STATUS_TONE[s.subscriptionStatus] || 'neutral'} dot>
                    {s.securityFrozen ? 'Frozen' : s.subscriptionStatus}
                  </Badge>
                  <ChevronRight className="size-4 shrink-0 text-ink-300" aria-hidden="true" />
                </Link>
              </li>
            ))
          )}
        </ul>
      </Card>
    </div>
  );
}
