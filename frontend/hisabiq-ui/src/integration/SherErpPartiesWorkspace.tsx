import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { Button } from '../components/Button';
import { useUiCopy } from '../i18n/useUiCopy';
import { useSession } from './SessionProvider.tsx';
import {
  CANONICAL_PARTY_ROLES,
  fetchSherErpParties,
  type SherErpPartiesResult,
  type SherErpPartyRecord,
  type SherErpPartyRole,
} from './shererp-parties-adapter.ts';

function formatMoney(amount: number, symbol = '৳'): string {
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(amount) ? amount : 0);
  return `${symbol}${formatted}`;
}

function formatDhakaTime(ms: number | null): string {
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: 'short',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

const ROLE_LABELS_BN: Record<SherErpPartyRole, string> = {
  Customer: 'ক্রেতা',
  Supplier: 'সরবরাহকারী',
  Vendor: 'ভেন্ডর',
  Lender: 'ঋণদাতা',
  Borrower: 'ঋণগ্রহীতা',
  Payee: 'প্রাপক',
  Owner: 'মালিক',
};

type RoleFilter = 'all' | SherErpPartyRole;
type StatusFilter = 'all' | 'active' | 'inactive';

export function SherErpPartiesWorkspace() {
  const { offlineMode } = useSession();
  const { text } = useUiCopy();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<SherErpPartiesResult | null>(null);
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadParties = useCallback(async () => {
    setLoading(true);
    const next = await fetchSherErpParties({
      isOnline: () => !offlineMode && (typeof navigator === 'undefined' ? true : navigator.onLine !== false),
    });
    if (!mountedRef.current) return;
    setResult(next);
    setLoading(false);
  }, [offlineMode]);

  useEffect(() => {
    void loadParties();
  }, [loadParties]);

  const payload = result?.data ?? null;
  const source = result?.source ?? (loading ? 'loading' : 'empty-offline');
  const savedStamp = formatDhakaTime(result?.updatedAtMs ?? null);

  const filteredParties = useMemo(() => {
    if (!payload) return [];
    const q = query.trim().toLowerCase();
    return payload.parties.filter((party: SherErpPartyRecord) => {
      if (roleFilter !== 'all' && !party.roles.includes(roleFilter)) return false;
      const isInactive = party.status.toLowerCase() === 'inactive';
      if (statusFilter === 'active' && isInactive) return false;
      if (statusFilter === 'inactive' && !isInactive) return false;
      if (!q) return true;
      const sourceMatch = Object.values(party.sourceIds).some(
        id => typeof id === 'string' && id.toLowerCase().includes(q),
      );
      return (
        party.displayName.toLowerCase().includes(q) ||
        party.nameBn.toLowerCase().includes(q) ||
        party.partyId.toLowerCase().includes(q) ||
        party.phone.toLowerCase().includes(q) ||
        party.address.toLowerCase().includes(q) ||
        sourceMatch
      );
    });
  }, [payload, query, roleFilter, statusFilter]);

  return (
    <section
      aria-label={text('Parties & Ledgers', 'ক্রেতা, সরবরাহকারী ও পার্টি')}
      data-shererp-parties=""
      data-shererp-parties-source={source}
      className="mx-auto max-w-6xl space-y-5"
    >
      <header className="rounded-xl border border-border bg-card p-5 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
              <ShieldCheck className="size-4" aria-hidden="true" />
              {source === 'offline-cache' || offlineMode
                ? text('Parties & Ledgers · Offline IndexedDB Snapshot', 'পার্টি ও লেজার · অফলাইন স্ন্যাপশট')
                : text('Parties & Ledgers · Live Cloudflare D1 Directory', 'পার্টি ও লেজার · লাইভ ক্লাউডফ্লেয়ার ডি১')}
            </p>
            <h1 className="text-xl font-semibold text-ink">
              {text('Parties & Ledgers', 'পার্টি ও লেজার')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Unified multi-role party directory with strictly independent gross balances per role (no cross-role netting).',
                'বহু-ভূমিকা পার্টি তালিকা — প্রতিটি ভূমিকার (ক্রেতা, সরবরাহকারী, ঋণদাতা, ঋণগ্রহীতা) হিসাব সম্পূর্ণ আলাদা।',
              )}
              {savedStamp ? ` · ${text('Updated', 'আপডেট')}: ${savedStamp}` : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!offlineMode && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={loading}
                className="gap-1.5"
                onClick={() => { void loadParties(); }}
              >
                <RefreshCw className={'size-3.5 ' + (loading ? 'animate-spin' : '')} aria-hidden="true" />
                {text('Refresh', 'রিফ্রেশ')}
              </Button>
            )}
            <a
              href="/app"
              className="inline-flex h-9 items-center rounded-lg border border-border bg-background px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50"
            >
              {text('Manage in Classic ERP (/app)', 'পুরোনো ইআরপি (/app)')}
            </a>
          </div>
        </div>
      </header>

      {loading && !payload ? (
        <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[0, 1, 2, 3, 4].map(idx => (
            <div key={idx} className="h-24 animate-pulse rounded-xl border border-border bg-card p-4 shadow-card" />
          ))}
        </div>
      ) : payload ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" data-shererp-parties-summary="">
            <SummaryCard
              testId="total-parties"
              icon={<Users className="size-4 text-teal-600" aria-hidden="true" />}
              label={text('Total Parties', 'মোট পার্টি')}
              value={String(payload.summary.totalParties)}
              sub={text(
                `${payload.summary.activeParties} active · ${payload.summary.multiRoleParties} multi-role`,
                `${payload.summary.activeParties} সক্রিয় · ${payload.summary.multiRoleParties} বহু-ভূমিকা`,
              )}
            />
            <SummaryCard
              testId="customer-receivable"
              icon={<ArrowDownLeft className="size-4 text-indigo-600" aria-hidden="true" />}
              label={text('Customer Receivable', 'ক্রেতার বকেয়া')}
              value={formatMoney(payload.summary.grossByRole.Customer.receivable)}
              sub={text('Customer role only (gross)', 'শুধুমাত্র ক্রেতা হিসাব')}
            />
            <SummaryCard
              testId="supplier-payable"
              icon={<Wallet className="size-4 text-rose-600" aria-hidden="true" />}
              label={text('Supplier Payable', 'সরবরাহকারীর পাওনা')}
              value={formatMoney(payload.summary.grossByRole.Supplier.payable)}
              sub={text('Supplier role only (gross)', 'শুধুমাত্র সরবরাহকারী হিসাব')}
            />
            <SummaryCard
              testId="borrower-receivable"
              icon={<ArrowDownLeft className="size-4 text-cyan-600" aria-hidden="true" />}
              label={text('Borrower Receivable', 'ঋণগ্রহীতার পাওনা')}
              value={formatMoney(payload.summary.grossByRole.Borrower.receivable)}
              sub={text('Borrower role only (gross)', 'শুধুমাত্র ঋণগ্রহীতা হিসাব')}
            />
            <SummaryCard
              testId="lender-payable"
              icon={<ArrowUpRight className="size-4 text-orange-600" aria-hidden="true" />}
              label={text('Lender Payable', 'ঋণদাতার পাওনা')}
              value={formatMoney(payload.summary.grossByRole.Lender.payable)}
              sub={text('Lender role only (gross)', 'শুধুমাত্র ঋণদাতা হিসাব')}
            />
          </div>

          <div className="rounded-xl border border-border bg-card p-4 shadow-card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={text('Filter by role', 'ভূমিকা ফিল্টার')}>
                <RolePill
                  active={roleFilter === 'all'}
                  onClick={() => setRoleFilter('all')}
                  label={text(`All (${payload.summary.totalParties})`, `সব (${payload.summary.totalParties})`)}
                />
                {CANONICAL_PARTY_ROLES.map(role => {
                  const count = payload.summary.roleCounts[role];
                  if (count === 0 && roleFilter !== role) return null;
                  return (
                    <RolePill
                      key={role}
                      active={roleFilter === role}
                      onClick={() => setRoleFilter(role)}
                      label={text(`${role} (${count})`, `${ROLE_LABELS_BN[role]} (${count})`)}
                    />
                  );
                })}
              </div>

              <div className="flex flex-1 flex-wrap items-center justify-end gap-2 min-w-[220px]">
                <label className="relative flex-1 min-w-[180px] max-w-xs">
                  <span className="sr-only">{text('Search parties', 'পার্টি খুঁজুন')}</span>
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder={text('Search name, phone, ID…', 'নাম, ফোন, আইডি খুঁজুন…')}
                    data-shererp-parties-search=""
                    className="h-9 w-full rounded-lg border border-border bg-background pl-8 pr-3 text-xs text-ink placeholder:text-ink-400 focus:border-teal-600 focus:outline-none"
                  />
                </label>

                <select
                  aria-label={text('Filter by status', 'স্ট্যাটাস ফিল্টার')}
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value as StatusFilter)}
                  className="h-9 rounded-lg border border-border bg-background px-2.5 text-xs text-ink focus:border-teal-600 focus:outline-none"
                >
                  <option value="all">{text('All Status', 'সব স্ট্যাটাস')}</option>
                  <option value="active">{text('Active', 'সক্রিয়')}</option>
                  <option value="inactive">{text('Inactive', 'নিষ্ক্রিয়')}</option>
                </select>
              </div>
            </div>

            {filteredParties.length === 0 ? (
              <div role="status" className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-ink-500">
                {payload.parties.length === 0
                  ? text('No parties found in this shop yet.', 'এই দোকানে এখনো কোনো পার্টি যোগ করা হয়নি।')
                  : text('No parties match the current search or filters.', 'বর্তমান ফিল্টারে কোনো পার্টি পাওয়া যায়নি।')}
              </div>
            ) : (
              <>
                {/* Desktop table */}
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] font-medium uppercase tracking-wider text-ink-500">
                        <th className="py-2.5 pr-3">{text('Party', 'পার্টি')}</th>
                        <th className="py-2.5 px-3">{text('Contact', 'যোগাযোগ')}</th>
                        <th className="py-2.5 px-3">{text('Roles', 'ভূমিকা')}</th>
                        <th className="py-2.5 px-3">{text('Independent Gross Balances', 'পৃথক হিসাব (নেটিং ছাড়া)')}</th>
                        <th className="py-2.5 pl-3 text-right">{text('Status', 'স্ট্যাটাস')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredParties.map(party => (
                        <tr key={party.partyId} data-shererp-party-row={party.partyId} className="align-top hover:bg-ink-50/50">
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-ink">{party.displayName}</div>
                            <div className="text-[11px] text-ink-500">
                              {party.partyId}
                              {party.nameBn ? ` · ${party.nameBn}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-ink-600">
                            {party.phone ? (
                              <div className="inline-flex items-center gap-1 tabular-nums">
                                <Phone className="size-3 text-ink-400" aria-hidden="true" />
                                {party.phone}
                              </div>
                            ) : (
                              <div>—</div>
                            )}
                            {party.address && <div className="text-[11px] text-ink-400">{party.address}</div>}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="flex flex-wrap gap-1">
                              {party.roles.map(role => (
                                <span
                                  key={role}
                                  className="inline-flex items-center rounded-md bg-ink-100 px-1.5 py-0.5 text-[11px] font-medium text-ink-700"
                                >
                                  {text(role, ROLE_LABELS_BN[role])}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-2.5 px-3">
                            <RoleBalanceList party={party} />
                          </td>
                          <td className="py-2.5 pl-3 text-right">
                            <PartyStatusBadge status={party.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile cards (390px zero-overflow layout) */}
                <div className="space-y-2.5 md:hidden">
                  {filteredParties.map(party => (
                    <article
                      key={party.partyId}
                      data-shererp-party-card={party.partyId}
                      className="rounded-lg border border-border bg-background p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h2 className="truncate text-sm font-medium text-ink">{party.displayName}</h2>
                          <p className="truncate text-[11px] text-ink-500">
                            {party.partyId}
                            {party.phone ? ` · ${party.phone}` : ''}
                          </p>
                        </div>
                        <PartyStatusBadge status={party.status} />
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {party.roles.map(role => (
                          <span
                            key={role}
                            className="inline-flex items-center rounded-md bg-ink-100 px-1.5 py-0.5 text-[11px] font-medium text-ink-700"
                          >
                            {text(role, ROLE_LABELS_BN[role])}
                          </span>
                        ))}
                      </div>
                      <div className="border-t border-border pt-2">
                        <RoleBalanceList party={party} />
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      ) : (
        <div role="status" className="rounded-xl border border-border bg-card p-5 text-[13px] text-ink-600 shadow-card">
          {source === 'unauthorized'
            ? text('Your Owner session expired. Sign in again to load live parties & ledgers.', 'আপনার সেশনের মেয়াদ শেষ হয়েছে। লাইভ পার্টি তালিকা দেখতে আবার সাইন-ইন করুন।')
            : source === 'empty-offline'
              ? text('No offline parties snapshot has been cached on this device yet. Connect once to sync.', 'এই ডিভাইসে এখনো পার্টির অফলাইন স্ন্যাপশট সেভ হয়নি। একবার অনলাইনে সংযুক্ত হন।')
              : (result?.error || text('Could not load parties directory right now.', 'পার্টি তালিকা লোড করা যায়নি।'))}
        </div>
      )}
    </section>
  );
}

function RoleBalanceList({ party }: { party: SherErpPartyRecord }) {
  const { text } = useUiCopy();
  const nonZero = party.roleBalances.filter(b => b.receivablePaisa > 0 || b.payablePaisa > 0);
  if (nonZero.length === 0) {
    return <span className="text-[11px] text-ink-400">{text('Settled (৳0)', 'পরিশোধিত (৳0)')}</span>;
  }
  return (
    <ul className="space-y-1 text-[11px]">
      {nonZero.map(b => (
        <li key={b.role} className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium text-ink-600">{text(b.role, ROLE_LABELS_BN[b.role])}</span>
          <span className="flex flex-wrap items-center gap-2 tabular-nums">
            {b.receivablePaisa > 0 && (
              <span className="text-indigo-700 dark:text-indigo-300">
                {text('Rec', 'পাওনা')}: {formatMoney(b.receivable)}
              </span>
            )}
            {b.payablePaisa > 0 && (
              <span className="text-rose-700 dark:text-rose-300">
                {text('Pay', 'দেনা')}: {formatMoney(b.payable)}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function SummaryCard({
  testId,
  icon,
  label,
  value,
  sub,
}: {
  testId: string;
  icon: JSX.Element;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div data-shererp-parties-kpi={testId} className="rounded-xl border border-border bg-card p-4 shadow-card">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink-500">
        <span className="truncate">{label}</span>
        {icon}
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums text-ink">{value}</p>
      <p className="mt-1 truncate text-[11px] text-ink-500">{sub}</p>
    </div>
  );
}

function RolePill({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ' +
        (active
          ? 'border-teal-600 bg-teal-600 text-white'
          : 'border-border bg-background text-ink-600 hover:text-ink')
      }
    >
      {label}
    </button>
  );
}

function PartyStatusBadge({ status }: { status: string }) {
  const { text } = useUiCopy();
  const isInactive = status.toLowerCase() === 'inactive';
  return (
    <span
      className={
        'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium ' +
        (isInactive
          ? 'bg-ink-100 text-ink-600'
          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200')
      }
    >
      {isInactive ? text('Inactive', 'নিষ্ক্রিয়') : text('Active', 'সক্রিয়')}
    </span>
  );
}
