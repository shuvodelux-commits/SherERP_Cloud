import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Edit3,
  FolderCog,
  Lock,
  Plus,
  Power,
  RefreshCw,
  Scale,
  Search,
  ShieldAlert,
  Upload,
  UserCheck,
  Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { StatusBadge, type StatusTone } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { useUiCopy } from '../i18n/useUiCopy';
import { taka } from '../utils/currency';
import { useSession } from './SessionProvider.tsx';
import { ApiError } from './errors.ts';
import { readPartySetup, type ServerPartySetup } from './party-setup.ts';
import {
  readHistoricalPartyOpening,
  readTradingParties,
  readTradingParty,
  readTradingPartyLedger,
  type BalanceDirection,
  type HistoricalPartyOpening,
  type TradingLedger,
  type TradingParty,
  type TradingPartyList,
  type TradingPartyQuery,
  type TradingRole,
  type TradingStatus,
} from './party-reads.ts';
import { setTradingPartyStatusV2 } from './party-v2-status.ts';
import {
  allowedTradingRolesFromPermissions,
  canManageTradingRole,
  canViewTradingRole,
} from './party-writes.ts';
import { ConnectedCustomerGroupsDialog } from './ConnectedCustomerGroupsDialog.tsx';
import { ConnectedPartyFormDialog, type PartyFormMode } from './ConnectedPartyFormDialog.tsx';
import { ConnectedPartyOpeningDialog } from './ConnectedPartyOpeningDialog.tsx';
import { ConnectedPartyImportDialog } from './ConnectedPartyImportDialog.tsx';

const DEFAULT_SETUP: ServerPartySetup = {
  groups: [],
  features: {
    customerGroups: true,
    vendors: true,
  },
  fields: {
    address: true,
    guardianName: true,
    nid: true,
    email: true,
    notes: true,
  },
};

const ALL_FILTER = '__ALL__';

function formatMinor(minor: number): string {
  return taka(minor / 100, minor % 100 === 0 ? 0 : 2);
}

function directionTone(dir: BalanceDirection): StatusTone {
  if (dir === 'RECEIVABLE') return 'warning';
  if (dir === 'PAYABLE') return 'info';
  return 'success';
}

function directionLabel(dir: BalanceDirection, text: (en: string, bn: string) => string): string {
  if (dir === 'RECEIVABLE') return text('Receivable', 'পাওনা');
  if (dir === 'PAYABLE') return text('Payable', 'দেনা');
  return text('Settled', 'পরিশোধিত');
}

function balanceDirectionFromMinor(netMinor: number): BalanceDirection {
  if (netMinor > 0) return 'RECEIVABLE';
  if (netMinor < 0) return 'PAYABLE';
  return 'SETTLED';
}

function roleLabel(role: TradingRole, text: (en: string, bn: string) => string): string {
  if (role === 'CUSTOMER') return text('Customers', 'ক্রেতা');
  if (role === 'SUPPLIER') return text('Suppliers', 'সরবরাহকারী');
  return text('Vendors', 'ভেন্ডর');
}

function roleSingular(role: TradingRole, text: (en: string, bn: string) => string): string {
  if (role === 'CUSTOMER') return text('Customer', 'ক্রেতা');
  if (role === 'SUPPLIER') return text('Supplier', 'সরবরাহকারী');
  return text('Vendor', 'ভেন্ডর');
}

const EMPTY_PERMISSIONS: readonly string[] = [];

export function ConnectedPartiesWorkspace() {
  const { snapshot } = useSession();
  const { text } = useUiCopy();

  const isAuth = snapshot.status === 'authenticated';
  const principalKey = isAuth ? `${snapshot.tenantId}:${snapshot.userId}` : '';
  const permissions = isAuth ? snapshot.permissions : EMPTY_PERMISSIONS;
  const tokenRef = useRef(isAuth ? snapshot.accessToken : '');
  tokenRef.current = isAuth ? snapshot.accessToken : '';
  const textRef = useRef(text);
  textRef.current = text;

  const [setup, setSetup] = useState<ServerPartySetup>(DEFAULT_SETUP);
  const [setupError, setSetupError] = useState<string | null>(null);

  const allowedRoles = useMemo(
    () => allowedTradingRolesFromPermissions(permissions, setup.features.vendors),
    [permissions, setup.features.vendors],
  );
  const allowedRolesKey = allowedRoles.join(',');

  const [selectedRole, setSelectedRole] = useState<TradingRole>(() => allowedRoles[0] ?? 'CUSTOMER');
  const isSelectedRoleAllowed = allowedRoles.includes(selectedRole);
  const canViewCurrentRole = canViewTradingRole(permissions, selectedRole);

  // Directory filters
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>(ALL_FILTER);
  const [groupFilter, setGroupFilter] = useState<string>(ALL_FILTER);
  const [sortBy, setSortBy] = useState<NonNullable<TradingPartyQuery['sort']>>('name');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');

  // Directory state
  const [listState, setListState] = useState<TradingPartyList | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listLoadingMore, setListLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // Selected party detail + opening + ledger
  const [selectedPartyId, setSelectedPartyId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TradingParty | null>(null);
  const [opening, setOpening] = useState<HistoricalPartyOpening | null>(null);
  const [ledger, setLedger] = useState<TradingLedger | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [ledgerFromDate, setLedgerFromDate] = useState('');
  const [ledgerToDate, setLedgerToDate] = useState('');
  const [ledgerLoadingMore, setLedgerLoadingMore] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  // Monotonic refresh ticks + AbortController refs to prevent stale page/refresh merges
  const [listRefreshTick, setListRefreshTick] = useState(0);
  const [detailRefreshTick, setDetailRefreshTick] = useState(0);
  const listLoadMoreCtrlRef = useRef<AbortController | null>(null);
  const ledgerLoadMoreCtrlRef = useRef<AbortController | null>(null);
  const listEpochRef = useRef(0);
  const detailEpochRef = useRef(0);

  // Dialog states
  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<PartyFormMode>('create');
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const handleSelectRole = useCallback(
    (nextRole: TradingRole) => {
      if (nextRole === selectedRole) return;
      listLoadMoreCtrlRef.current?.abort();
      ledgerLoadMoreCtrlRef.current?.abort();
      listEpochRef.current += 1;
      detailEpochRef.current += 1;
      setSelectedRole(nextRole);
      setListState(null);
      setListError(null);
      setListLoadingMore(false);
      setSelectedPartyId(null);
      setDetail(null);
      setOpening(null);
      setLedger(null);
      setDetailError(null);
      setLedgerLoadingMore(false);
      setLedgerFromDate('');
      setLedgerToDate('');
      if (nextRole !== 'CUSTOMER') {
        setGroupFilter(ALL_FILTER);
        setSortBy((prev) => (prev === 'groupName' || prev === 'creditLimit' ? 'name' : prev));
      }
    },
    [selectedRole],
  );

  const handleSelectParty = useCallback((partyId: string) => {
    if (partyId === selectedPartyId) return;
    ledgerLoadMoreCtrlRef.current?.abort();
    detailEpochRef.current += 1;
    setSelectedPartyId(partyId);
    setDetail(null);
    setOpening(null);
    setLedger(null);
    setDetailError(null);
    setLedgerLoadingMore(false);
  }, [selectedPartyId]);

  // Keep selectedRole strictly inside allowedRoles and clear stale role state on fallback
  useEffect(() => {
    if (allowedRoles.length > 0 && !allowedRoles.includes(selectedRole)) {
      handleSelectRole(allowedRoles[0]);
    }
  }, [allowedRolesKey, selectedRole, allowedRoles, handleSelectRole]);

  // Reset deleted groupFilter automatically when setup.groups refreshes
  useEffect(() => {
    if (groupFilter !== ALL_FILTER && !setup.groups.some((g) => g.id === groupFilter)) {
      setGroupFilter(ALL_FILTER);
    }
  }, [setup.groups, groupFilter]);

  // Reset all workspace state synchronously when tenant/user identity changes
  useEffect(() => {
    listLoadMoreCtrlRef.current?.abort();
    ledgerLoadMoreCtrlRef.current?.abort();
    listEpochRef.current += 1;
    detailEpochRef.current += 1;
    setSetup(DEFAULT_SETUP);
    setSetupError(null);
    setListState(null);
    setListError(null);
    setListLoadingMore(false);
    setSelectedPartyId(null);
    setDetail(null);
    setOpening(null);
    setLedger(null);
    setDetailError(null);
    setLedgerLoadingMore(false);
    setSearchInput('');
    setAppliedSearch('');
    setStatusFilter(ALL_FILTER);
    setGroupFilter(ALL_FILTER);
    setSortBy('name');
    setSortDir('ASC');
    setLedgerFromDate('');
    setLedgerToDate('');
  }, [principalKey]);

  // Abort load-more controllers on unmount
  useEffect(() => {
    return () => {
      listLoadMoreCtrlRef.current?.abort();
      ledgerLoadMoreCtrlRef.current?.abort();
    };
  }, []);

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setAppliedSearch(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Load party-setup (groups, features, field visibility)
  const loadSetup = useCallback(
    async (signal?: AbortSignal) => {
      if (!principalKey || !tokenRef.current) return;
      setSetupError(null);
      try {
        const res = await readPartySetup(tokenRef.current, signal);
        if (signal?.aborted) return;
        setSetup(res.data);
      } catch (err) {
        if (signal?.aborted) return;
        setSetupError(
          err instanceof ApiError
            ? err.message
            : textRef.current('Could not load party setup.', 'পার্টি সেটআপ লোড করা যায়নি।'),
        );
      }
    },
    [principalKey],
  );

  const hasAnyAllowedRole = allowedRoles.length > 0;
  useEffect(() => {
    if (!principalKey || !hasAnyAllowedRole) return;
    const ctrl = new AbortController();
    void loadSetup(ctrl.signal);
    return () => ctrl.abort();
  }, [principalKey, hasAnyAllowedRole, loadSetup]);

  const effectiveSort = useMemo<NonNullable<TradingPartyQuery['sort']>>(() => {
    if (selectedRole !== 'CUSTOMER' && (sortBy === 'groupName' || sortBy === 'creditLimit')) {
      return 'name';
    }
    return sortBy;
  }, [selectedRole, sortBy]);

  const effectiveGroupId = useMemo(() => {
    if (selectedRole !== 'CUSTOMER' || !setup.features.customerGroups || groupFilter === ALL_FILTER) {
      return undefined;
    }
    if (!setup.groups.some((g) => g.id === groupFilter)) {
      return undefined;
    }
    return groupFilter;
  }, [selectedRole, setup.features.customerGroups, setup.groups, groupFilter]);

  const buildListQuery = useCallback(
    (cursor?: string): TradingPartyQuery => {
      const q: TradingPartyQuery = {
        limit: 50,
        sort: effectiveSort,
        direction: sortDir,
      };
      if (appliedSearch) q.search = appliedSearch;
      if (statusFilter === 'ACTIVE' || statusFilter === 'INACTIVE') q.status = statusFilter;
      if (effectiveGroupId) q.groupId = effectiveGroupId;
      if (cursor) q.cursor = cursor;
      return q;
    },
    [appliedSearch, statusFilter, effectiveGroupId, effectiveSort, sortDir],
  );

  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      if (!principalKey || !tokenRef.current || !isSelectedRoleAllowed || !canViewCurrentRole) return;
      listLoadMoreCtrlRef.current?.abort();
      const myEpoch = ++listEpochRef.current;
      setListLoading(true);
      setListLoadingMore(false);
      setListError(null);
      try {
        const res = await readTradingParties(tokenRef.current, selectedRole, buildListQuery(), signal);
        if (signal?.aborted || myEpoch !== listEpochRef.current) return;
        setListState(res);
      } catch (err) {
        if (signal?.aborted || myEpoch !== listEpochRef.current) return;
        setListError(
          err instanceof ApiError
            ? err.message
            : textRef.current('Could not load parties.', 'পার্টি তালিকা লোড করা যায়নি।'),
        );
      } finally {
        if (!signal?.aborted && myEpoch === listEpochRef.current) setListLoading(false);
      }
    },
    [principalKey, isSelectedRoleAllowed, canViewCurrentRole, selectedRole, buildListQuery],
  );

  useEffect(() => {
    if (!principalKey || !isSelectedRoleAllowed || !canViewCurrentRole) {
      setListState(null);
      setListError(null);
      setListLoading(false);
      return;
    }
    const ctrl = new AbortController();
    void loadList(ctrl.signal);
    return () => ctrl.abort();
  }, [principalKey, isSelectedRoleAllowed, canViewCurrentRole, listRefreshTick, loadList]);

  const handleLoadMoreList = async () => {
    if (!canViewCurrentRole || !listState?.page.hasMore || !listState.page.nextCursor || listLoadingMore) return;
    listLoadMoreCtrlRef.current?.abort();
    const ctrl = new AbortController();
    listLoadMoreCtrlRef.current = ctrl;
    const myEpoch = listEpochRef.current;
    setListLoadingMore(true);
    try {
      const next = await readTradingParties(
        tokenRef.current,
        selectedRole,
        buildListQuery(listState.page.nextCursor),
        ctrl.signal,
      );
      if (ctrl.signal.aborted || myEpoch !== listEpochRef.current) return;
      setListState((prev) => {
        if (!prev) return next;
        const existingIds = new Set(prev.data.map((p) => p.id));
        const merged = [...prev.data, ...next.data.filter((p) => !existingIds.has(p.id))];
        return { data: merged, page: next.page, summary: next.summary };
      });
    } catch (err) {
      if (!ctrl.signal.aborted && myEpoch === listEpochRef.current) {
        toast.error(err instanceof ApiError ? err.message : text('Could not load more parties.', 'আরও পার্টি লোড করা যায়নি।'));
      }
    } finally {
      if (!ctrl.signal.aborted && myEpoch === listEpochRef.current) setListLoadingMore(false);
    }
  };

  const loadPartyDetailBundle = useCallback(
    async (partyId: string, role: TradingRole, fromDate: string, toDate: string, signal?: AbortSignal) => {
      if (!tokenRef.current || !canViewCurrentRole) return;
      ledgerLoadMoreCtrlRef.current?.abort();
      const myEpoch = ++detailEpochRef.current;
      setDetailLoading(true);
      setLedgerLoadingMore(false);
      setDetailError(null);
      try {
        const ledgerQuery: { fromDate?: string; toDate?: string; limit: number } = { limit: 50 };
        if (fromDate) ledgerQuery.fromDate = fromDate;
        if (toDate) ledgerQuery.toDate = toDate;
        if (fromDate && toDate && fromDate > toDate) {
          setDetailError(textRef.current('From date cannot be after To date.', 'শুরুর তারিখ শেষ তারিখের পরে হতে পারবে না।'));
          setDetailLoading(false);
          return;
        }
        const [detailRes, openingRes, ledgerRes] = await Promise.all([
          readTradingParty(tokenRef.current, partyId, role, signal),
          readHistoricalPartyOpening(tokenRef.current, partyId, role, signal),
          readTradingPartyLedger(tokenRef.current, partyId, role, ledgerQuery, signal),
        ]);
        if (signal?.aborted || myEpoch !== detailEpochRef.current) return;
        setDetail(detailRes.data);
        setOpening(openingRes.data);
        setLedger(ledgerRes);
      } catch (err) {
        if (signal?.aborted || myEpoch !== detailEpochRef.current) return;
        setDetailError(
          err instanceof ApiError
            ? err.message
            : textRef.current('Could not load party details and ledger.', 'পার্টির বিবরণ ও লেজার লোড করা যায়নি।'),
        );
      } finally {
        if (!signal?.aborted && myEpoch === detailEpochRef.current) setDetailLoading(false);
      }
    },
    [canViewCurrentRole],
  );

  useEffect(() => {
    if (!principalKey || !selectedPartyId || !isSelectedRoleAllowed || !canViewCurrentRole) {
      setDetail(null);
      setOpening(null);
      setLedger(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    const ctrl = new AbortController();
    void loadPartyDetailBundle(selectedPartyId, selectedRole, ledgerFromDate, ledgerToDate, ctrl.signal);
    return () => ctrl.abort();
  }, [
    principalKey,
    selectedPartyId,
    selectedRole,
    ledgerFromDate,
    ledgerToDate,
    isSelectedRoleAllowed,
    canViewCurrentRole,
    detailRefreshTick,
    loadPartyDetailBundle,
  ]);

  const handleLoadMoreLedger = async () => {
    if (!canViewCurrentRole || !selectedPartyId || !ledger?.page.hasMore || !ledger.page.nextCursor || ledgerLoadingMore) {
      return;
    }
    ledgerLoadMoreCtrlRef.current?.abort();
    const ctrl = new AbortController();
    ledgerLoadMoreCtrlRef.current = ctrl;
    const myEpoch = detailEpochRef.current;
    setLedgerLoadingMore(true);
    try {
      const next = await readTradingPartyLedger(
        tokenRef.current,
        selectedPartyId,
        selectedRole,
        {
          fromDate: ledgerFromDate || undefined,
          toDate: ledgerToDate || undefined,
          cursor: ledger.page.nextCursor,
          limit: 50,
        },
        ctrl.signal,
      );
      if (ctrl.signal.aborted || myEpoch !== detailEpochRef.current) return;
      setLedger((prev) => {
        if (!prev) return next;
        const seen = new Set(prev.rows.map((r) => r.journalLineId));
        return {
          ...next,
          openingBalance: prev.openingBalance,
          rows: [...prev.rows, ...next.rows.filter((r) => !seen.has(r.journalLineId))],
        };
      });
    } catch (err) {
      if (!ctrl.signal.aborted && myEpoch === detailEpochRef.current) {
        toast.error(err instanceof ApiError ? err.message : text('Could not load more ledger lines.', 'আরও লেজার লাইন লোড করা যায়নি।'));
      }
    } finally {
      if (!ctrl.signal.aborted && myEpoch === detailEpochRef.current) setLedgerLoadingMore(false);
    }
  };

  const refreshAll = useCallback(
    async (focusPartyId?: string) => {
      await loadSetup();
      if (canViewCurrentRole) {
        setListRefreshTick((t) => t + 1);
        if (focusPartyId && focusPartyId !== selectedPartyId) {
          setSelectedPartyId(focusPartyId);
        } else if (focusPartyId || selectedPartyId) {
          setDetailRefreshTick((t) => t + 1);
        }
      }
    },
    [loadSetup, canViewCurrentRole, selectedPartyId],
  );

  const handleToggleStatus = async (party: TradingParty) => {
    if (statusBusy || party.isSystemReserved) return;
    const nextStatus: TradingStatus = party.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    setStatusBusy(true);
    try {
      await setTradingPartyStatusV2(tokenRef.current, party.id, {
        selectedRole,
        version: party.version,
        status: nextStatus,
      });
      toast.success(
        nextStatus === 'ACTIVE'
          ? text('Party activated', 'পার্টি সক্রিয় করা হয়েছে')
          : text('Party deactivated', 'পার্টি নিষ্ক্রিয় করা হয়েছে'),
      );
      await refreshAll(party.id);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : text('Could not update party status.', 'স্ট্যাটাস পরিবর্তন করা যায়নি।'));
    } finally {
      setStatusBusy(false);
    }
  };

  if (!isAuth) return null;

  if (allowedRoles.length === 0) {
    return (
      <section
        role="status"
        data-connected-parties-workspace=""
        className="mx-auto max-w-xl rounded-xl border border-border bg-card p-6 text-center shadow-card"
      >
        <ShieldAlert className="mx-auto size-8 text-amber-600" aria-hidden="true" />
        <h1 className="mt-2 text-lg font-semibold text-ink">
          {text('Parties & Ledgers Access Restricted', 'পার্টি ও লেজার অ্যাক্সেস সীমাবদ্ধ')}
        </h1>
        <p className="mt-1 text-[13px] text-ink-600">
          {text(
            'Your role does not include Customer, Supplier, or Vendor permissions.',
            'আপনার ভূমিকায় ক্রেতা, সরবরাহকারী বা ভেন্ডর দেখার অনুমতি নেই।',
          )}
        </p>
      </section>
    );
  }

  const canManageCurrentRole = canManageTradingRole(permissions, selectedRole);
  const canManageCustomer = canManageTradingRole(permissions, 'CUSTOMER');
  const summary = listState?.summary ?? null;
  const rows = listState?.data ?? [];

  return (
    <div data-connected-parties-workspace="" data-selected-role={selectedRole} className="space-y-4">
      <PageHeader
        title="Parties & Ledgers"
        titleBn="পার্টি ও লেজার"
        description="Role-isolated balances, non-cash historical openings, and immutable double-entry ledgers."
        descriptionBn="ভূমিকা-ভিত্তিক আলাদা হিসাব, নন-ক্যাশ প্রারম্ভিক জের ও অপরিবর্তনীয় লেজার।"
        showModuleSettings={false}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void refreshAll()}
              disabled={listLoading}
            >
              <RefreshCw className={`size-3.5 ${listLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {text('Refresh', 'রিফ্রেশ')}
            </Button>

            {selectedRole === 'CUSTOMER' && setup.features.customerGroups && canManageCustomer && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                data-testid="parties-manage-groups-btn"
                onClick={() => setGroupsOpen(true)}
              >
                <FolderCog className="size-3.5" aria-hidden="true" />
                {text('Groups', 'গ্রুপ')}
              </Button>
            )}

            {canManageCurrentRole && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                data-testid="parties-import-btn"
                onClick={() => setImportOpen(true)}
              >
                <Upload className="size-3.5" aria-hidden="true" />
                {text('Import CSV', 'CSV ইম্পোর্ট')}
              </Button>
            )}

            {canManageCurrentRole && (
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                data-testid="parties-add-btn"
                onClick={() => {
                  setFormMode('create');
                  setFormOpen(true);
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                {text('Add Party', 'নতুন পার্টি')}
              </Button>
            )}
          </div>
        }
      />

      {setupError && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {setupError}
        </div>
      )}

      {/* Role-scoped Tabs */}
      <div
        role="tablist"
        aria-label={text('Trading party roles', 'পার্টির ভূমিকা')}
        className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2"
      >
        {allowedRoles.map((role) => {
          const active = role === selectedRole;
          return (
            <button
              key={role}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`party-role-tab-${role.toLowerCase()}`}
              onClick={() => handleSelectRole(role)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-medium transition-colors ${
                active
                  ? 'bg-primary text-white shadow-xs'
                  : 'border border-border bg-card text-ink-600 hover:bg-ink-50 hover:text-ink'
              }`}
            >
              <Users className="size-3.5" aria-hidden="true" />
              <span>{roleLabel(role, text)}</span>
            </button>
          );
        })}
      </div>

      {/* KPI Summary Strip (strictly role-isolated) */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
            {roleLabel(selectedRole, text)}
          </p>
          <p className="mt-1 text-lg font-semibold text-ink" data-testid="parties-kpi-total">
            {summary ? summary.total : '—'}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">
            {!canViewCurrentRole
              ? text('View permission required', 'দেখার অনুমতি প্রয়োজন')
              : summary
                ? `${summary.active} ${text('active', 'সক্রিয়')} · ${summary.inactive} ${text('inactive', 'নিষ্ক্রিয়')}`
                : text('Loading…', 'লোড হচ্ছে…')}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
            {text('Total Receivable', 'মোট পাওনা')}
          </p>
          <p className="mt-1 text-lg font-semibold text-amber-700" data-testid="parties-kpi-outstanding">
            {summary ? formatMinor(summary.totalOutstandingMinor) : '—'}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">
            {text('Role-isolated net', 'আলাদা ভূমিকা-ভিত্তিক')}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
            {text('Total Payable / Advance', 'মোট দেনা / অগ্রিম')}
          </p>
          <p className="mt-1 text-lg font-semibold text-teal-700" data-testid="parties-kpi-advance">
            {summary ? formatMinor(summary.totalAdvanceMinor) : '—'}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">
            {text('Never netted cross-role', 'অন্য ভূমিকার সাথে মেশে না')}
          </p>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
          <p className="text-[11px] font-medium uppercase tracking-wide text-ink-500">
            {selectedRole === 'CUSTOMER'
              ? text('Over Credit Limit', 'ক্রেডিট লিমিট অতিক্রম')
              : text('Selected Ledger Scope', 'নির্বাচিত লেজার স্কোপ')}
          </p>
          <p className="mt-1 text-lg font-semibold text-ink">
            {selectedRole === 'CUSTOMER'
              ? summary ? summary.overCreditLimit : '—'
              : roleSingular(selectedRole, text)}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">
            {selectedRole === 'CUSTOMER' && summary && summary.ungrouped !== null
              ? `${summary.ungrouped} ${text('ungrouped', 'গ্রুপবিহীন')}`
              : text('Independent sub-ledger', 'স্বতন্ত্র সাব-লেজার')}
          </p>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3 shadow-card">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-400" aria-hidden="true" />
          <Input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={text('Search name or phone…', 'নাম বা মোবাইল দিয়ে খুঁজুন…')}
            className="pl-8"
            data-testid="parties-search-input"
          />
        </div>

        <div className="w-[136px]">
          <AppSelect
            value={statusFilter}
            onChange={setStatusFilter}
            label={text('Status filter', 'স্ট্যাটাস ফিল্টার')}
            options={[
              { value: ALL_FILTER, label: text('All statuses', 'সব স্ট্যাটাস') },
              { value: 'ACTIVE', label: text('Active', 'সক্রিয়') },
              { value: 'INACTIVE', label: text('Inactive', 'নিষ্ক্রিয়') },
            ]}
          />
        </div>

        {selectedRole === 'CUSTOMER' && setup.features.customerGroups && (
          <div className="w-[164px]">
            <AppSelect
              value={groupFilter}
              onChange={setGroupFilter}
              label={text('Customer group filter', 'কাস্টমার গ্রুপ ফিল্টার')}
              options={[
                { value: ALL_FILTER, label: text('All groups', 'সব গ্রুপ') },
                ...setup.groups.map((g) => ({ value: g.id, label: g.name })),
              ]}
            />
          </div>
        )}

        <div className="w-[152px]">
          <AppSelect
            value={effectiveSort}
            onChange={(v) => setSortBy(v as NonNullable<TradingPartyQuery['sort']>)}
            label={text('Sort by', 'সাজান')}
            options={[
              { value: 'name', label: text('Sort: Name', 'নাম অনুযায়ী') },
              { value: 'balance', label: text('Sort: Balance', 'জের অনুযায়ী') },
              { value: 'phone', label: text('Sort: Phone', 'ফোন অনুযায়ী') },
              ...(selectedRole === 'CUSTOMER'
                ? [
                    { value: 'groupName', label: text('Sort: Group', 'গ্রুপ অনুযায়ী') },
                    { value: 'creditLimit', label: text('Sort: Credit Limit', 'লিমিট অনুযায়ী') },
                  ]
                : []),
              { value: 'status', label: text('Sort: Status', 'স্ট্যাটাস অনুযায়ী') },
            ]}
          />
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setSortDir((d) => (d === 'ASC' ? 'DESC' : 'ASC'))}
          aria-label={text('Toggle sort direction', 'ক্রম পরিবর্তন')}
        >
          {sortDir === 'ASC' ? text('A → Z', 'উর্ধ্বক্রম') : text('Z → A', 'নিম্নক্রম')}
        </Button>
      </div>

      {/* Master-Detail Split Grid */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Master Directory */}
        <div className="rounded-xl border border-border bg-card shadow-card">
          {listError && (
            <div role="alert" className="m-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {listError}
            </div>
          )}

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{text('Party', 'পার্টি')}</TableHead>
                  {selectedRole === 'CUSTOMER' && setup.features.customerGroups && (
                    <TableHead>{text('Group', 'গ্রুপ')}</TableHead>
                  )}
                  <TableHead>{text('Status', 'স্ট্যাটাস')}</TableHead>
                  <TableHead className="text-right">{text('Role Balance', 'ভূমিকার জের')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!canViewCurrentRole ? (
                  <TableRow>
                    <TableCell colSpan={selectedRole === 'CUSTOMER' && setup.features.customerGroups ? 4 : 3} className="py-8 text-center text-ink-500">
                      {text(
                        'Your role can create or import parties here, but viewing the directory and ledgers requires view permission.',
                        'আপনার ভূমিকায় এখানে পার্টি যোগ বা ইমপোর্ট করা যাবে, তবে তালিকা ও লেজার দেখতে দেখার অনুমতি প্রয়োজন।',
                      )}
                    </TableCell>
                  </TableRow>
                ) : listLoading && rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={selectedRole === 'CUSTOMER' && setup.features.customerGroups ? 4 : 3} className="py-8 text-center text-ink-500">
                      {text('Loading parties…', 'পার্টি লোড হচ্ছে…')}
                    </TableCell>
                  </TableRow>
                ) : rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={selectedRole === 'CUSTOMER' && setup.features.customerGroups ? 4 : 3} className="py-8 text-center text-ink-500">
                      {text(
                        'No parties found for this role yet.',
                        'এই ভূমিকার জন্য এখনো কোনো পার্টি নেই।',
                      )}
                    </TableCell>
                  </TableRow>
                ) : (
                  rows.map((party) => {
                    const isSelected = party.id === selectedPartyId;
                    return (
                      <TableRow
                        key={party.id}
                        tabIndex={0}
                        aria-selected={isSelected}
                        data-connected-party-row={party.id}
                        onClick={() => handleSelectParty(party.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectParty(party.id);
                          }
                        }}
                        className={`cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40 ${
                          isSelected ? 'bg-primary/5' : 'hover:bg-ink-50/70'
                        }`}
                      >
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
                              <span>{party.name}</span>
                              {party.isSystemReserved && (
                                <StatusBadge tone="ink">{text('System', 'সিস্টেম')}</StatusBadge>
                              )}
                            </span>
                            <span data-table-helper="" className="text-[11px] text-ink-500">
                              {party.phone ?? text('No phone', 'ফোন নেই')}
                              {party.roles.length > 1 && ` · ${party.roles.join(' / ')}`}
                            </span>
                          </div>
                        </TableCell>

                        {selectedRole === 'CUSTOMER' && setup.features.customerGroups && (
                          <TableCell>
                            <span className="text-ink-700">
                              {party.customerGroupName ?? text('—', '—')}
                            </span>
                          </TableCell>
                        )}

                        <TableCell>
                          <StatusBadge tone={party.status === 'ACTIVE' ? 'success' : 'neutral'} dot>
                            {party.status === 'ACTIVE' ? text('Active', 'সক্রিয়') : text('Inactive', 'নিষ্ক্রিয়')}
                          </StatusBadge>
                        </TableCell>

                        <TableCell className="text-right">
                          <div className="flex flex-col items-end gap-0.5">
                            <span className="font-medium text-ink">
                              {formatMinor(Math.abs(party.balance.netMinor))}
                            </span>
                            <StatusBadge tone={directionTone(party.balance.direction)}>
                              {directionLabel(party.balance.direction, text)}
                            </StatusBadge>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          {listState?.page.hasMore && (
            <div className="border-t border-border p-3 text-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={listLoadingMore}
                onClick={() => void handleLoadMoreList()}
              >
                {listLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load more parties', 'আরও পার্টি লোড করুন')}
              </Button>
            </div>
          )}
        </div>

        {/* Detail + Historical Opening + Role-Isolated Ledger Panel */}
        <div className="space-y-4">
          {!selectedPartyId ? (
            <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center shadow-card">
              <BookOpen className="mx-auto size-7 text-ink-400" aria-hidden="true" />
              <p className="mt-2 text-[13px] font-medium text-ink">
                {text('Select a party to inspect its role ledger', 'লেজার দেখতে একটি পার্টি নির্বাচন করুন')}
              </p>
              <p className="mt-1 text-xs text-ink-500">
                {text(
                  'Balances, historical openings, and ledger rows strictly reflect the active role tab.',
                  'জের, প্রারম্ভিক হিসাব ও লেজার শুধুমাত্র নির্বাচিত ভূমিকার জন্য প্রদর্শিত হবে।',
                )}
              </p>
            </div>
          ) : detailLoading && !detail ? (
            <div className="rounded-xl border border-border bg-card p-6 text-center text-[13px] text-ink-500 shadow-card">
              {text('Loading party profile & ledger…', 'পার্টির বিবরণ ও লেজার লোড হচ্ছে…')}
            </div>
          ) : detailError && !detail ? (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
              {detailError}
            </div>
          ) : detail ? (
            <div data-connected-party-detail={detail.id} className="space-y-4">
              {/* Identity & Actions Card */}
              <section className="rounded-xl border border-border bg-card p-4 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h2 className="text-base font-semibold text-ink">{detail.name}</h2>
                      <StatusBadge tone={detail.status === 'ACTIVE' ? 'success' : 'neutral'} dot>
                        {detail.status === 'ACTIVE' ? text('Active', 'সক্রিয়') : text('Inactive', 'নিষ্ক্রিয়')}
                      </StatusBadge>
                      {detail.isSystemReserved && (
                        <StatusBadge tone="ink">{text('System Reserved', 'সিস্টেম সংরক্ষিত')}</StatusBadge>
                      )}
                    </div>
                    <p className="text-xs text-ink-500">
                      {detail.phone ?? text('No phone recorded', 'ফোন নম্বর নেই')}
                      {selectedRole === 'CUSTOMER' && detail.customerGroupName && ` · ${detail.customerGroupName}`}
                    </p>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {detail.roles.map((r) => (
                        <StatusBadge key={r} tone={r === selectedRole ? 'teal' : 'neutral'}>
                          {roleSingular(r, text)}
                        </StatusBadge>
                      ))}
                    </div>
                  </div>

                  {!detail.isSystemReserved &&
                    detail.roles.every((r) => canManageTradingRole(permissions, r)) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1"
                        data-testid="party-edit-quick-btn"
                        onClick={() => {
                          setFormMode('edit-quick');
                          setFormOpen(true);
                        }}
                      >
                        <Edit3 className="size-3.5" aria-hidden="true" />
                        {text('Name/Phone', 'নাম/ফোন')}
                      </Button>

                      {/* Prevent wiping Customer Group & Credit Limit when viewing a Customer party from Supplier/Vendor tab */}
                      {detail.profile.state === 'VISIBLE' &&
                        (selectedRole === 'CUSTOMER' || !detail.roles.includes('CUSTOMER')) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="party-edit-profile-btn"
                          onClick={() => {
                            setFormMode('edit-profile');
                            setFormOpen(true);
                          }}
                        >
                          {text('Edit Profile', 'প্রোফাইল')}
                        </Button>
                      )}

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1"
                        disabled={statusBusy}
                        data-testid="party-toggle-status-btn"
                        onClick={() => void handleToggleStatus(detail)}
                      >
                        <Power className="size-3.5" aria-hidden="true" />
                        {detail.status === 'ACTIVE' ? text('Deactivate', 'নিষ্ক্রিয়') : text('Activate', 'সক্রিয়')}
                      </Button>
                    </div>
                  )}
                </div>

                {/* Role Balance Summary */}
                <div className="mt-4 grid grid-cols-2 gap-2.5 rounded-lg border border-border bg-ink-50/50 p-3">
                  <div>
                    <p className="text-[11px] text-ink-500">
                      {roleSingular(selectedRole, text)} {text('Net Balance', 'নিট জের')}
                    </p>
                    <div className="mt-0.5 flex items-center gap-2">
                      <span className="text-base font-semibold text-ink" data-testid="party-detail-balance">
                        {formatMinor(Math.abs(detail.balance.netMinor))}
                      </span>
                      <StatusBadge tone={directionTone(detail.balance.direction)}>
                        {directionLabel(detail.balance.direction, text)}
                      </StatusBadge>
                    </div>
                  </div>
                  <div className="text-right">
                    {selectedRole === 'CUSTOMER' ? (
                      <>
                        <p className="text-[11px] text-ink-500">{text('Credit Limit', 'ক্রেডিট লিমিট')}</p>
                        <p className="mt-0.5 text-[13px] font-medium text-ink">
                          {detail.creditLimitMinor !== null ? formatMinor(detail.creditLimitMinor) : text('Unlimited', 'সীমাহীন')}
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="text-[11px] text-ink-500">{text('Role Scope', 'ভূমিকার স্কোপ')}</p>
                        <p className="mt-0.5 text-[13px] font-medium text-ink">
                          {roleSingular(selectedRole, text)}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {/* Private Profile Section (VISIBLE vs WITHHELD) */}
                <div
                  data-connected-party-profile-state={detail.profile.state}
                  className="mt-3 rounded-lg border border-border p-3"
                >
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">
                    {text('Private Profile', 'ব্যক্তিগত বিবরণ')}
                  </p>
                  {detail.profile.state === 'WITHHELD' ? (
                    <p className="mt-1.5 flex items-center gap-1.5 text-xs text-ink-600" data-testid="party-profile-withheld">
                      <Lock className="size-3.5 text-ink-400" aria-hidden="true" />
                      {text(
                        'Private contact details are withheld for your role.',
                        'আপনার ভূমিকার জন্য গোপন ব্যক্তিগত তথ্য সীমাবদ্ধ রাখা হয়েছে।',
                      )}
                    </p>
                  ) : (
                    <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-2">
                      {setup.fields.address && (
                        <div className="sm:col-span-2">
                          <dt className="text-ink-500">{text('Address', 'ঠিকানা')}</dt>
                          <dd className="text-ink">{detail.profile.data.address ?? '—'}</dd>
                        </div>
                      )}
                      {setup.fields.guardianName && (
                        <div>
                          <dt className="text-ink-500">{text('Guardian / C/O', 'অভিভাবক')}</dt>
                          <dd className="text-ink">{detail.profile.data.guardianName ?? '—'}</dd>
                        </div>
                      )}
                      {setup.fields.nid && (
                        <div>
                          <dt className="text-ink-500">{text('NID', 'এনআইডি')}</dt>
                          <dd className="text-ink">{detail.profile.data.nid ?? '—'}</dd>
                        </div>
                      )}
                      {setup.fields.email && (
                        <div>
                          <dt className="text-ink-500">{text('Email', 'ইমেইল')}</dt>
                          <dd className="text-ink">{detail.profile.data.email ?? '—'}</dd>
                        </div>
                      )}
                      {setup.fields.notes && (
                        <div className="sm:col-span-2">
                          <dt className="text-ink-500">{text('Notes', 'নোট')}</dt>
                          <dd className="whitespace-pre-wrap text-ink">{detail.profile.data.notes ?? '—'}</dd>
                        </div>
                      )}
                    </dl>
                  )}

                  <div
                    data-connected-party-history-state={detail.globalHistory.state}
                    className="mt-2.5 flex items-center gap-1.5 border-t border-border pt-2 text-[11px] text-ink-500"
                  >
                    <UserCheck className="size-3.5 text-ink-400" aria-hidden="true" />
                    {detail.globalHistory.state === 'WITHHELD'
                      ? text('Cross-role history status withheld.', 'অন্য ভূমিকার লেনদেনের তথ্য সীমাবদ্ধ।')
                      : detail.globalHistory.hasLedgerEntries
                        ? text('Has posted ledger entries.', 'পোস্ট করা লেজার এন্ট্রি রয়েছে।')
                        : text('No posted ledger entries yet.', 'এখনো কোনো লেজার এন্ট্রি নেই।')}
                  </div>
                </div>
              </section>

              {/* Non-Cash Historical Opening Balance Card */}
              <section
                data-connected-party-opening-card=""
                className="rounded-xl border border-border bg-card p-4 shadow-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Scale className="size-4 text-teal-600" aria-hidden="true" />
                    <h3 className="text-[13px] font-semibold text-ink">
                      {text('Historical Opening Balance', 'ঐতিহাসিক প্রারম্ভিক জের')} ({roleSingular(selectedRole, text)})
                    </h3>
                  </div>

                  {canManageCurrentRole && !detail.isSystemReserved && detail.status === 'ACTIVE' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid={opening ? 'party-correct-opening-btn' : 'party-set-opening-btn'}
                      onClick={() => setOpeningOpen(true)}
                    >
                      {opening
                        ? text('Correct Opening', 'প্রারম্ভিক জের সংশোধন')
                        : text('Set Opening', 'প্রারম্ভিক জের যোগ')}
                    </Button>
                  )}
                </div>

                <p className="mt-1 text-[11px] text-ink-500">
                  {text(
                    'Posted directly against Opening Equity (non-cash; no cash drawer session required).',
                    'সরাসরি ওপেনিং ইক্যুইটির বিপরীতে পোস্ট হয় (নন-ক্যাশ; ক্যাশ সেশন প্রয়োজন নেই)।',
                  )}
                </p>

                {opening ? (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-ink-50/50 px-3 py-2 text-xs">
                    <div className="space-y-0.5">
                      <p className="font-medium text-ink" data-testid="party-opening-number">
                        {opening.number} · {opening.businessDate}
                      </p>
                      <p className="text-[11px] text-ink-500">
                        {text(`Revision v${opening.version}`, `সংস্করণ v${opening.version}`)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-ink" data-testid="party-opening-amount">
                        {formatMinor(opening.amountMinor)}
                      </span>
                      <StatusBadge tone={directionTone(opening.direction)}>
                        {directionLabel(opening.direction, text)}
                      </StatusBadge>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-ink-500" data-testid="party-opening-empty">
                    {text('No historical opening balance recorded for this role.', 'এই ভূমিকার জন্য কোনো প্রারম্ভিক জের নেই।')}
                  </p>
                )}
              </section>

              {/* Role-Isolated Ledger Table */}
              <section
                data-connected-party-ledger=""
                className="rounded-xl border border-border bg-card shadow-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-3.5">
                  <div>
                    <h3 className="text-[13px] font-semibold text-ink">
                      {roleSingular(selectedRole, text)} {text('Ledger', 'লেজার')}
                    </h3>
                    {ledger && (
                      <p className="text-[11px] text-ink-500">
                        {text('Opening:', 'শুরু:')} {formatMinor(Math.abs(ledger.openingBalance.netMinor))} (
                        {directionLabel(ledger.openingBalance.direction, text)}) ·{' '}
                        {text('Closing:', 'শেষ:')} {formatMinor(Math.abs(ledger.closingBalance.netMinor))} (
                        {directionLabel(ledger.closingBalance.direction, text)})
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Input
                      type="date"
                      value={ledgerFromDate}
                      onChange={(e) => setLedgerFromDate(e.target.value)}
                      aria-label={text('Ledger from date', 'শুরুর তারিখ')}
                      className="w-[136px]"
                    />
                    <Input
                      type="date"
                      value={ledgerToDate}
                      onChange={(e) => setLedgerToDate(e.target.value)}
                      aria-label={text('Ledger to date', 'শেষ তারিখ')}
                      className="w-[136px]"
                    />
                    {(ledgerFromDate || ledgerToDate) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setLedgerFromDate('');
                          setLedgerToDate('');
                        }}
                      >
                        {text('Clear', 'মুছুন')}
                      </Button>
                    )}
                  </div>
                </div>

                {detailError && (
                  <div role="alert" className="m-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                    {detailError}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{text('Date', 'তারিখ')}</TableHead>
                        <TableHead>{text('Document', 'ডকুমেন্ট')}</TableHead>
                        <TableHead className="text-right">{text('Debit', 'ডেবিট')}</TableHead>
                        <TableHead className="text-right">{text('Credit', 'ক্রেডিট')}</TableHead>
                        <TableHead className="text-right">{text('Balance', 'জের')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {!ledger || ledger.rows.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={5} className="py-6 text-center text-ink-500">
                            {text('No ledger entries in this period.', 'এই সময়ে কোনো লেজার এন্ট্রি নেই।')}
                          </TableCell>
                        </TableRow>
                      ) : (
                        ledger.rows.map((row) => {
                          const rowDir = balanceDirectionFromMinor(row.runningBalanceMinor);
                          return (
                            <TableRow key={row.journalLineId} data-connected-ledger-row={row.journalLineId}>
                              <TableCell className="whitespace-nowrap">{row.businessDate}</TableCell>
                              <TableCell>
                                <div className="flex flex-col">
                                  <span className="font-medium text-ink">{row.sourceNumber}</span>
                                  <span data-table-helper="" className="text-[11px] text-ink-500">
                                    {row.sourceDocumentType} · {row.account}
                                  </span>
                                </div>
                              </TableCell>
                              <TableCell className="text-right">
                                {row.debitMinor > 0 ? formatMinor(row.debitMinor) : '—'}
                              </TableCell>
                              <TableCell className="text-right">
                                {row.creditMinor > 0 ? formatMinor(row.creditMinor) : '—'}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="flex flex-col items-end">
                                  <span className="font-medium text-ink">
                                    {formatMinor(Math.abs(row.runningBalanceMinor))}
                                  </span>
                                  <span data-table-helper="" className="text-[11px] text-ink-500">
                                    {directionLabel(rowDir, text)}
                                  </span>
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>

                {ledger?.page.hasMore && (
                  <div className="border-t border-border p-3 text-center">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={ledgerLoadingMore}
                      onClick={() => void handleLoadMoreLedger()}
                    >
                      {ledgerLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load more entries', 'আরও এন্ট্রি দেখুন')}
                    </Button>
                  </div>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </div>

      {/* Connected Modals */}
      <ConnectedPartyFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        mode={formMode}
        accessToken={snapshot.accessToken}
        selectedRole={selectedRole}
        permissions={permissions}
        setup={setup}
        party={formMode === 'create' ? null : detail}
        onSaved={async (savedId) => {
          await refreshAll(savedId);
        }}
      />

      <ConnectedCustomerGroupsDialog
        open={groupsOpen}
        onOpenChange={setGroupsOpen}
        accessToken={snapshot.accessToken}
        canManage={canManageCustomer}
        onChanged={async () => {
          await refreshAll();
        }}
      />

      {detail && (
        <ConnectedPartyOpeningDialog
          open={openingOpen}
          onOpenChange={setOpeningOpen}
          accessToken={snapshot.accessToken}
          partyId={detail.id}
          partyName={detail.name}
          role={selectedRole}
          existing={opening}
          onSaved={async () => {
            await refreshAll(detail.id);
          }}
        />
      )}

      <ConnectedPartyImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        accessToken={snapshot.accessToken}
        defaultRole={selectedRole}
        customerGroupsEnabled={setup.features.customerGroups}
        onImported={async () => {
          await refreshAll();
        }}
      />
    </div>
  );
}
