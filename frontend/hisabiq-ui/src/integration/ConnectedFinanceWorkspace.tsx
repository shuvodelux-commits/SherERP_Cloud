import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowLeftRight,
  Ban,
  BookOpen,
  Landmark,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Unlock,
  Wallet,
  WalletCards,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { StatusBadge } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { ConnectedCounterReadWorkspace } from '../components/finance/ConnectedCounterReadWorkspace';
import {
  ConnectedMoneyAccountActionDialog,
  type ConnectedMoneyAccountSelection,
} from '../components/finance/FinanceRecordDialogs';
import { useOptionalCashSession } from '../contexts/CashSessionContext';
import { useUiCopy } from '../i18n/useUiCopy';
import { businessToday } from '../utils/dateRange';
import { useSession } from './SessionProvider.tsx';
import { ApiError } from './errors.ts';
import {
  readMoneyAccounts,
  type ServerMoneyAccount,
  type ServerMoneyAccountList,
} from './accounts.ts';
import type { PostedMoneyTransfer } from './money-transfer.ts';
import {
  canCloseCashSession,
  canCreateMoneyMovement,
  canManageMoneyAccounts,
  canRecordCustomerPayment,
  canRecordSupplierPayment,
  canStartCashSession,
  canViewAnyMoneyAccount,
  canViewBankAccounts,
  canViewCashAccounts,
  canViewCashDay,
  canViewCustomerPayments,
  canViewSupplierPayments,
  formatMinorBdt,
  hasAnyMoneyAccess,
  readCustomerPayments,
  readMoneyMovements,
  readSupplierPayments,
  voidCustomerPayment,
  voidSupplierPayment,
  type ServerCustomerPayment,
  type ServerSupplierPayment,
} from './money-writes.ts';
import { ConnectedMoneyAccountFormDialog } from './ConnectedMoneyAccountFormDialog.tsx';
import { ConnectedMoneyTransferDialog } from './ConnectedMoneyTransferDialog.tsx';

export type ConnectedFinanceTab = 'accounts' | 'cash' | 'counter' | 'movements';

const EMPTY_PERMISSIONS: readonly string[] = [];

type VoidTarget =
  | { kind: 'CUSTOMER'; payment: ServerCustomerPayment }
  | { kind: 'SUPPLIER'; payment: ServerSupplierPayment };

export function ConnectedFinanceWorkspace({
  initialSection = 'accounts',
}: {
  initialSection?: ConnectedFinanceTab;
}) {
  const { snapshot } = useSession();
  const cash = useOptionalCashSession();
  const { text } = useUiCopy();
  const [searchParams, setSearchParams] = useSearchParams();

  const isAuth = snapshot.status === 'authenticated';
  const identityKey = isAuth ? `${snapshot.tenantId}:${snapshot.userId}:${snapshot.epoch}` : '';
  const permissions = isAuth ? snapshot.permissions : EMPTY_PERMISSIONS;
  const tokenRef = useRef(isAuth ? snapshot.accessToken : '');
  tokenRef.current = isAuth ? snapshot.accessToken : '';
  const identityRef = useRef(identityKey);
  identityRef.current = identityKey;

  const canAccounts = canViewAnyMoneyAccount(permissions);
  const canCashAcct = canViewCashAccounts(permissions);
  const canBankAcct = canViewBankAccounts(permissions);
  const canManageAccts = canManageMoneyAccounts(permissions);
  const canCashDay = canViewCashDay(permissions);
  const canStartCash = canStartCashSession(permissions);
  const canCloseCash = canCloseCashSession(permissions);
  const canTransfer = canCreateMoneyMovement(permissions);
  const canCustPay = canRecordCustomerPayment(permissions);
  const canSuppPay = canRecordSupplierPayment(permissions);
  const canViewCustPay = canViewCustomerPayments(permissions);
  const canViewSuppPay = canViewSupplierPayments(permissions);
  const canCounterTab = canCustPay || canSuppPay || canViewCustPay || canViewSuppPay;
  const canAny = hasAnyMoneyAccess(permissions);

  const availableTabs = useMemo<ConnectedFinanceTab[]>(() => {
    const list: ConnectedFinanceTab[] = [];
    if (canAccounts) list.push('accounts');
    if (canCashDay) list.push('cash');
    if (canCounterTab) list.push('counter');
    if (canAccounts || canTransfer) list.push('movements');
    return list;
  }, [canAccounts, canCashDay, canCounterTab, canTransfer]);

  const requestedTab = searchParams.get('tab') as ConnectedFinanceTab | null;
  const activeTab: ConnectedFinanceTab =
    requestedTab && availableTabs.includes(requestedTab)
      ? requestedTab
      : availableTabs.includes(initialSection)
        ? initialSection
        : (availableTabs[0] ?? 'accounts');

  const selectTab = (next: ConnectedFinanceTab) => {
    setSearchParams(
      (current) => {
        const copy = new URLSearchParams(current);
        copy.set('tab', next);
        return copy;
      },
      { replace: true },
    );
  };

  // --- Money Accounts state ---
  const [includeInactive, setIncludeInactive] = useState(false);
  const [accountsBucket, setAccountsBucket] = useState<{
    identity: string;
    loading: boolean;
    error: string | null;
    data: ServerMoneyAccountList | null;
  }>({ identity: '', loading: false, error: null, data: null });
  const [accountFormOpen, setAccountFormOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<ServerMoneyAccount | null>(null);
  const [statementSelection, setStatementSelection] = useState<ConnectedMoneyAccountSelection | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [counterRefreshTrigger, setCounterRefreshTrigger] = useState(0);

  // --- Transfers / Movements state ---
  const [movementSearch, setMovementSearch] = useState('');
  const [movementsBucket, setMovementsBucket] = useState<{
    identity: string;
    loading: boolean;
    loadingMore: boolean;
    error: string | null;
    rows: PostedMoneyTransfer[];
    nextCursor: string | null;
    hasMore: boolean;
  }>({ identity: '', loading: false, loadingMore: false, error: null, rows: [], nextCursor: null, hasMore: false });

  // --- Counter Payments History & Void state ---
  const [historyRole, setHistoryRole] = useState<'CUSTOMER' | 'SUPPLIER'>(() =>
    canViewCustPay ? 'CUSTOMER' : 'SUPPLIER',
  );
  const activeHistoryRole: 'CUSTOMER' | 'SUPPLIER' =
    historyRole === 'CUSTOMER' && canViewCustPay
      ? 'CUSTOMER'
      : canViewSuppPay
        ? 'SUPPLIER'
        : 'CUSTOMER';
  const [paymentSearch, setPaymentSearch] = useState('');
  const [custPayBucket, setCustPayBucket] = useState<{
    identity: string;
    loading: boolean;
    loadingMore: boolean;
    error: string | null;
    rows: ServerCustomerPayment[];
    nextCursor: string | null;
    hasMore: boolean;
  }>({ identity: '', loading: false, loadingMore: false, error: null, rows: [], nextCursor: null, hasMore: false });
  const [suppPayBucket, setSuppPayBucket] = useState<{
    identity: string;
    loading: boolean;
    loadingMore: boolean;
    error: string | null;
    rows: ServerSupplierPayment[];
    nextCursor: string | null;
    hasMore: boolean;
  }>({ identity: '', loading: false, loadingMore: false, error: null, rows: [], nextCursor: null, hasMore: false });

  const [voidTarget, setVoidTarget] = useState<VoidTarget | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState('');

  // Clear dialogs & stale selections on identity switch
  useEffect(() => {
    setAccountFormOpen(false);
    setEditingAccount(null);
    setStatementSelection(null);
    setTransferOpen(false);
    setVoidTarget(null);
    setVoidReason('');
    setVoidError('');
  }, [identityKey]);

  // --- Loaders ---
  const accountsAbortRef = useRef<AbortController | null>(null);
  const loadAccounts = useCallback(async () => {
    if (!identityRef.current || !tokenRef.current || !canAccounts) return;
    accountsAbortRef.current?.abort();
    const controller = new AbortController();
    accountsAbortRef.current = controller;
    const expected = identityRef.current;
    setAccountsBucket((prev) => ({
      identity: expected,
      loading: true,
      error: null,
      data: prev.identity === expected ? prev.data : null,
    }));
    try {
      const data = await readMoneyAccounts(tokenRef.current, { includeInactive }, controller.signal);
      if (controller.signal.aborted || identityRef.current !== expected) return;
      setAccountsBucket({ identity: expected, loading: false, error: null, data });
    } catch (caught) {
      if (controller.signal.aborted || identityRef.current !== expected) return;
      const msg = caught instanceof Error ? caught.message : 'Could not load money accounts';
      setAccountsBucket((prev) => ({
        identity: expected,
        loading: false,
        error: msg,
        data: prev.identity === expected ? prev.data : null,
      }));
    }
  }, [canAccounts, includeInactive]);

  useEffect(() => {
    if (!isAuth || !canAccounts) return;
    void loadAccounts();
    return () => accountsAbortRef.current?.abort();
  }, [isAuth, identityKey, canAccounts, loadAccounts]);

  const movementsAbortRef = useRef<AbortController | null>(null);
  const loadMovements = useCallback(
    async (cursor?: string) => {
      if (!identityRef.current || !tokenRef.current || (!canAccounts && !canTransfer)) return;
      if (!cursor) movementsAbortRef.current?.abort();
      const controller = new AbortController();
      movementsAbortRef.current = controller;
      const expected = identityRef.current;
      setMovementsBucket((prev) => ({
        identity: expected,
        loading: !cursor,
        loadingMore: Boolean(cursor),
        error: null,
        rows: prev.identity === expected && cursor ? prev.rows : prev.identity === expected ? prev.rows : [],
        nextCursor: prev.identity === expected ? prev.nextCursor : null,
        hasMore: prev.identity === expected ? prev.hasMore : false,
      }));
      try {
        const res = await readMoneyMovements(
          tokenRef.current,
          { limit: 25, search: movementSearch.trim() || undefined, ...(cursor ? { cursor } : {}) },
          controller.signal,
        );
        if (controller.signal.aborted || identityRef.current !== expected) return;
        setMovementsBucket((prev) => ({
          identity: expected,
          loading: false,
          loadingMore: false,
          error: null,
          rows: cursor && prev.identity === expected ? [...prev.rows, ...res.data] : res.data,
          nextCursor: res.page.nextCursor,
          hasMore: res.page.hasMore,
        }));
      } catch (caught) {
        if (controller.signal.aborted || identityRef.current !== expected) return;
        setMovementsBucket((prev) => ({
          identity: expected,
          loading: false,
          loadingMore: false,
          error: caught instanceof Error ? caught.message : 'Could not load money movements',
          rows: prev.identity === expected ? prev.rows : [],
          nextCursor: prev.identity === expected ? prev.nextCursor : null,
          hasMore: prev.identity === expected ? prev.hasMore : false,
        }));
      }
    },
    [canAccounts, canTransfer, movementSearch],
  );

  useEffect(() => {
    if (!isAuth || activeTab !== 'movements') return;
    void loadMovements();
    return () => movementsAbortRef.current?.abort();
  }, [isAuth, identityKey, activeTab, loadMovements]);

  const payAbortRef = useRef<AbortController | null>(null);
  const loadPaymentsHistory = useCallback(
    async (role: 'CUSTOMER' | 'SUPPLIER', cursor?: string) => {
      if (!identityRef.current || !tokenRef.current) return;
      if (role === 'CUSTOMER' && !canViewCustPay) return;
      if (role === 'SUPPLIER' && !canViewSuppPay) return;
      if (!cursor) payAbortRef.current?.abort();
      const controller = new AbortController();
      payAbortRef.current = controller;
      const expected = identityRef.current;

      if (role === 'CUSTOMER') {
        setCustPayBucket((prev) => ({
          identity: expected,
          loading: !cursor,
          loadingMore: Boolean(cursor),
          error: null,
          rows: prev.identity === expected ? prev.rows : [],
          nextCursor: prev.identity === expected ? prev.nextCursor : null,
          hasMore: prev.identity === expected ? prev.hasMore : false,
        }));
        try {
          const res = await readCustomerPayments(
            tokenRef.current,
            { limit: 25, search: paymentSearch.trim() || undefined, ...(cursor ? { cursor } : {}) },
            controller.signal,
          );
          if (controller.signal.aborted || identityRef.current !== expected) return;
          setCustPayBucket((prev) => ({
            identity: expected,
            loading: false,
            loadingMore: false,
            error: null,
            rows: cursor && prev.identity === expected ? [...prev.rows, ...res.data] : res.data,
            nextCursor: res.page.nextCursor,
            hasMore: res.page.hasMore,
          }));
        } catch (caught) {
          if (controller.signal.aborted || identityRef.current !== expected) return;
          setCustPayBucket((prev) => ({
            identity: expected,
            loading: false,
            loadingMore: false,
            error: caught instanceof Error ? caught.message : 'Could not load customer payments',
            rows: prev.identity === expected ? prev.rows : [],
            nextCursor: prev.identity === expected ? prev.nextCursor : null,
            hasMore: prev.identity === expected ? prev.hasMore : false,
          }));
        }
      } else {
        setSuppPayBucket((prev) => ({
          identity: expected,
          loading: !cursor,
          loadingMore: Boolean(cursor),
          error: null,
          rows: prev.identity === expected ? prev.rows : [],
          nextCursor: prev.identity === expected ? prev.nextCursor : null,
          hasMore: prev.identity === expected ? prev.hasMore : false,
        }));
        try {
          const res = await readSupplierPayments(
            tokenRef.current,
            { limit: 25, search: paymentSearch.trim() || undefined, ...(cursor ? { cursor } : {}) },
            controller.signal,
          );
          if (controller.signal.aborted || identityRef.current !== expected) return;
          setSuppPayBucket((prev) => ({
            identity: expected,
            loading: false,
            loadingMore: false,
            error: null,
            rows: cursor && prev.identity === expected ? [...prev.rows, ...res.data] : res.data,
            nextCursor: res.page.nextCursor,
            hasMore: res.page.hasMore,
          }));
        } catch (caught) {
          if (controller.signal.aborted || identityRef.current !== expected) return;
          setSuppPayBucket((prev) => ({
            identity: expected,
            loading: false,
            loadingMore: false,
            error: caught instanceof Error ? caught.message : 'Could not load supplier payments',
            rows: prev.identity === expected ? prev.rows : [],
            nextCursor: prev.identity === expected ? prev.nextCursor : null,
            hasMore: prev.identity === expected ? prev.hasMore : false,
          }));
        }
      }
    },
    [canViewCustPay, canViewSuppPay, paymentSearch],
  );

  useEffect(() => {
    if (!isAuth || activeTab !== 'counter') return;
    if (activeHistoryRole === 'CUSTOMER' && canViewCustPay) {
      void loadPaymentsHistory('CUSTOMER');
    } else if (activeHistoryRole === 'SUPPLIER' && canViewSuppPay) {
      void loadPaymentsHistory('SUPPLIER');
    }
    return () => payAbortRef.current?.abort();
  }, [isAuth, identityKey, activeTab, activeHistoryRole, canViewCustPay, canViewSuppPay, loadPaymentsHistory]);

  const refreshAllMoney = useCallback(() => {
    if (canAccounts) void loadAccounts();
    if (cash) void cash.refresh().catch(() => undefined);
    setCounterRefreshTrigger((n) => n + 1);
    if (activeTab === 'movements') void loadMovements();
    if (activeTab === 'counter') {
      if (activeHistoryRole === 'CUSTOMER' && canViewCustPay) void loadPaymentsHistory('CUSTOMER');
      if (activeHistoryRole === 'SUPPLIER' && canViewSuppPay) void loadPaymentsHistory('SUPPLIER');
    }
  }, [
    canAccounts,
    loadAccounts,
    cash,
    activeTab,
    loadMovements,
    activeHistoryRole,
    canViewCustPay,
    canViewSuppPay,
    loadPaymentsHistory,
  ]);

  // Refresh accounts & counter only when an already-connected cash session actually mutates (never on loading -> connected bootstrap)
  const prevCashKeyRef = useRef<string | null>(null);
  useEffect(() => {
    prevCashKeyRef.current = null;
  }, [identityKey]);
  useEffect(() => {
    if (!cash || cash.mode !== 'connected' || !cash.dayStatus) return;
    const nextKey = [
      identityKey,
      String(cash.dayStatus.enabled),
      cash.dayStatus.todaySession?.id ?? 'none',
      cash.dayStatus.todaySession?.status ?? 'none',
      String(cash.revision),
    ].join('|');
    if (prevCashKeyRef.current !== null && prevCashKeyRef.current !== nextKey) {
      if (canAccounts) void loadAccounts();
      setCounterRefreshTrigger((n) => n + 1);
    }
    prevCashKeyRef.current = nextKey;
  }, [cash, identityKey, canAccounts, loadAccounts]);

  const handleConfirmVoid = async () => {
    if (!voidTarget || voidBusy || !isAuth) return;
    const trimmed = voidReason.trim();
    if (!trimmed) {
      setVoidError(text('Enter a reason for voiding this payment.', 'পেমেন্ট বাতিলের কারণ লিখুন।'));
      return;
    }
    const expected = identityKey;
    setVoidBusy(true);
    setVoidError('');
    try {
      if (voidTarget.kind === 'CUSTOMER') {
        await voidCustomerPayment(snapshot.accessToken, voidTarget.payment.id, {
          expectedVersion: voidTarget.payment.version,
          reason: trimmed,
        });
      } else {
        await voidSupplierPayment(snapshot.accessToken, voidTarget.payment.id, {
          expectedVersion: voidTarget.payment.version,
          reason: trimmed,
        });
      }
      if (identityRef.current !== expected) return;
      toast.success(
        text(
          `Payment ${voidTarget.payment.number} voided.`,
          `পেমেন্ট ${voidTarget.payment.number} বাতিল করা হয়েছে।`,
        ),
      );
      setVoidTarget(null);
      setVoidReason('');
      refreshAllMoney();
    } catch (caught) {
      if (identityRef.current !== expected) return;
      setVoidError(
        caught instanceof ApiError
          ? caught.message
          : caught instanceof Error
            ? caught.message
            : text('Could not void payment.', 'পেমেন্ট বাতিল করা যায়নি।'),
      );
    } finally {
      if (identityRef.current === expected) setVoidBusy(false);
    }
  };

  if (!isAuth) return null;

  if (!canAny) {
    return (
      <section
        data-connected-finance-denied=""
        className="mx-auto max-w-xl rounded-xl border border-border bg-card p-6 shadow-card"
      >
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden="true" />
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-ink">
              {text('Finance & Counter access restricted', 'ফাইন্যান্স ও কাউন্টারের অনুমতি নেই')}
            </h1>
            <p className="text-[13px] text-ink-500">
              {text(
                'Your role does not include money account, cash session, or counter payment permissions.',
                'আপনার ভূমিকায় হিসাব, ক্যাশ সেশন বা কাউন্টার পেমেন্ট দেখার অনুমতি নেই।',
              )}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const accountsData = accountsBucket.identity === identityKey ? accountsBucket.data : null;
  const accountsLoading = accountsBucket.identity === identityKey && accountsBucket.loading;
  const accountsError = accountsBucket.identity === identityKey ? accountsBucket.error : null;
  const accounts = accountsData?.accounts ?? [];
  const defaultBusinessDate = cash?.businessDate || businessToday();

  const movements = movementsBucket.identity === identityKey ? movementsBucket.rows : [];
  const movementsLoading = movementsBucket.identity === identityKey && movementsBucket.loading;
  const movementsLoadingMore = movementsBucket.identity === identityKey && movementsBucket.loadingMore;
  const movementsError = movementsBucket.identity === identityKey ? movementsBucket.error : null;
  const movementsHasMore = movementsBucket.identity === identityKey && movementsBucket.hasMore;
  const movementsNextCursor = movementsBucket.identity === identityKey ? movementsBucket.nextCursor : null;

  const custPayments = custPayBucket.identity === identityKey ? custPayBucket.rows : [];
  const custLoading = custPayBucket.identity === identityKey && custPayBucket.loading;
  const custLoadingMore = custPayBucket.identity === identityKey && custPayBucket.loadingMore;
  const custError = custPayBucket.identity === identityKey ? custPayBucket.error : null;
  const custHasMore = custPayBucket.identity === identityKey && custPayBucket.hasMore;
  const custNextCursor = custPayBucket.identity === identityKey ? custPayBucket.nextCursor : null;

  const suppPayments = suppPayBucket.identity === identityKey ? suppPayBucket.rows : [];
  const suppLoading = suppPayBucket.identity === identityKey && suppPayBucket.loading;
  const suppLoadingMore = suppPayBucket.identity === identityKey && suppPayBucket.loadingMore;
  const suppError = suppPayBucket.identity === identityKey ? suppPayBucket.error : null;
  const suppHasMore = suppPayBucket.identity === identityKey && suppPayBucket.hasMore;
  const suppNextCursor = suppPayBucket.identity === identityKey ? suppPayBucket.nextCursor : null;

  const tabMeta: Record<ConnectedFinanceTab, { en: string; bn: string }> = {
    accounts: { en: 'Money Accounts', bn: 'হিসাবসমূহ' },
    cash: { en: 'Cash Day', bn: 'ক্যাশ সেশন' },
    counter: { en: 'Counter', bn: 'কাউন্টার' },
    movements: { en: 'Transfers', bn: 'ট্রান্সফার' },
  };

  const cashDayStatus = cash?.dayStatus ?? null;
  const activeCashSession = cashDayStatus?.blockedSession ?? cashDayStatus?.todaySession ?? null;
  const canReopenToday =
    Boolean(cash?.enabled) &&
    cashDayStatus?.todaySession?.status === 'CLOSED' &&
    Boolean(cashDayStatus.canReopenToday);

  return (
    <section data-connected-finance-workspace="" className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title={text('Finance, Cash & Counter', 'ফাইন্যান্স, ক্যাশ ও কাউন্টার')}
        description={text(
          'Live server-verified money accounts, MOD-005 cash sessions, contra transfers & counter settlements.',
          'লাইভ সার্ভার-যাচাইকৃত হিসাব, ক্যাশ সেশন, ট্রান্সফার ও কাউন্টার পেমেন্ট।',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={refreshAllMoney} className="gap-1.5">
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {text('Refresh', 'রিফ্রেশ')}
            </Button>
            {canTransfer && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-open-transfer-btn=""
                onClick={() => setTransferOpen(true)}
                className="gap-1.5"
              >
                <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                {text('Transfer money', 'টাকা ট্রান্সফার')}
              </Button>
            )}
            {canManageAccts && (
              <Button
                type="button"
                size="sm"
                data-open-add-account-btn=""
                onClick={() => {
                  setEditingAccount(null);
                  setAccountFormOpen(true);
                }}
                className="gap-1.5"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                {text('Add account', 'নতুন হিসাব')}
              </Button>
            )}
          </div>
        }
      />

      {/* Section tabs */}
      <nav
        aria-label={text('Finance sections', 'ফাইন্যান্স বিভাগ')}
        className="flex flex-wrap gap-1.5 border-b border-border pb-2"
      >
        {availableTabs.map((tabId) => {
          const active = activeTab === tabId;
          return (
            <Button
              key={tabId}
              type="button"
              size="sm"
              variant={active ? 'default' : 'outline'}
              data-finance-tab={tabId}
              aria-pressed={active}
              onClick={() => selectTab(tabId)}
            >
              {text(tabMeta[tabId].en, tabMeta[tabId].bn)}
            </Button>
          );
        })}
      </nav>

      {/* TAB 1: MONEY ACCOUNTS */}
      {activeTab === 'accounts' && canAccounts && (
        <div className="space-y-4" data-finance-panel="accounts">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {canCashAcct && (
              <div className="rounded-xl border border-border bg-card p-4 shadow-card" data-kpi-cash="">
                <p className="flex items-center gap-1.5 text-xs font-medium text-ink-500">
                  <Wallet className="size-3.5 text-teal-600" aria-hidden="true" />
                  {text('Cash total', 'মোট ক্যাশ')}
                </p>
                <p className="mt-1.5 text-lg font-semibold text-ink">
                  {accountsData ? formatMinorBdt(accountsData.totalCashMinor) : '—'}
                </p>
              </div>
            )}
            {canBankAcct && (
              <>
                <div className="rounded-xl border border-border bg-card p-4 shadow-card" data-kpi-bank="">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-ink-500">
                    <Landmark className="size-3.5 text-teal-600" aria-hidden="true" />
                    {text('Bank total', 'মোট ব্যাংক')}
                  </p>
                  <p className="mt-1.5 text-lg font-semibold text-ink">
                    {accountsData ? formatMinorBdt(accountsData.totalBankMinor) : '—'}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-4 shadow-card" data-kpi-mfs="">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-ink-500">
                    <WalletCards className="size-3.5 text-teal-600" aria-hidden="true" />
                    {text('Mobile banking (MFS)', 'মোবাইল ব্যাংকিং')}
                  </p>
                  <p className="mt-1.5 text-lg font-semibold text-ink">
                    {accountsData ? formatMinorBdt(accountsData.totalMfsMinor) : '—'}
                  </p>
                </div>
                <div className="rounded-xl border border-border bg-card p-4 shadow-card" data-kpi-loan="">
                  <p className="text-xs font-medium text-ink-500">
                    {text('Lender loan (liability)', 'ঋণ হিসাব (দায়)')}
                  </p>
                  <p className="mt-1.5 text-lg font-semibold text-ink">
                    {accountsData ? formatMinorBdt(accountsData.totalLoanMinor) : '—'}
                  </p>
                </div>
              </>
            )}
          </div>

          <div className="rounded-xl border border-border bg-card shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <p className="text-[13px] font-semibold text-ink">
                {text('Verified money accounts', 'যাচাইকৃত হিসাবের তালিকা')} ({accounts.length})
              </p>
              <label className="inline-flex items-center gap-2 text-xs text-ink-600">
                <input
                  type="checkbox"
                  data-include-inactive-toggle=""
                  checked={includeInactive}
                  onChange={(e) => setIncludeInactive(e.target.checked)}
                  className="size-4 rounded border-border accent-teal-600"
                />
                {text('Include inactive', 'বন্ধ হিসাব দেখান')}
              </label>
            </div>

            {accountsError && (
              <div role="alert" className="border-b border-border bg-danger-bg px-4 py-2.5 text-xs text-danger">
                {accountsError}
              </div>
            )}

            {accountsLoading && !accountsData ? (
              <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                {text('Loading money accounts…', 'হিসাবের তালিকা লোড হচ্ছে…')}
              </p>
            ) : accounts.length === 0 ? (
              <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                {text('No money accounts visible for your role.', 'আপনার অনুমতির জন্য কোনো হিসাব পাওয়া যায়নি।')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table data-erp-table="">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{text('Account', 'হিসাব')}</TableHead>
                      <TableHead>{text('Type', 'ধরন')}</TableHead>
                      <TableHead>{text('Details', 'বিবরণ')}</TableHead>
                      <TableHead>{text('Status', 'অবস্থা')}</TableHead>
                      <TableHead className="text-right">{text('Balance', 'জের')}</TableHead>
                      <TableHead className="text-right">{text('Actions', 'কাজ')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {accounts.map((acct) => (
                      <TableRow key={acct.id} data-money-account-row={acct.id}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">{acct.name}</span>
                            {acct.isDrawer && (
                              <StatusBadge tone="info">{text('Active drawer', 'ক্যাশ ড্রয়ার')}</StatusBadge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>{acct.type}</TableCell>
                        <TableCell>
                          <span data-table-helper="">
                            {[acct.holderName, acct.reference].filter(Boolean).join(' · ') || '—'}
                          </span>
                        </TableCell>
                        <TableCell>
                          <StatusBadge tone={acct.status === 'ACTIVE' ? 'success' : 'neutral'}>
                            {acct.status === 'ACTIVE' ? text('Active', 'চালু') : text('Inactive', 'বন্ধ')}
                          </StatusBadge>
                        </TableCell>
                        <TableCell className="text-right font-semibold text-ink">
                          {formatMinorBdt(acct.balanceMinor)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-view-statement-btn={acct.id}
                              onClick={() =>
                                setStatementSelection({
                                  account: acct,
                                  tenantId: snapshot.tenantId,
                                  userId: snapshot.userId,
                                  epoch: snapshot.epoch,
                                })
                              }
                              className="gap-1"
                            >
                              <BookOpen className="size-3.5" aria-hidden="true" />
                              {text('Statement', 'বিবরণী')}
                            </Button>
                            {canManageAccts && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-edit-account-btn={acct.id}
                                onClick={() => {
                                  setEditingAccount(acct);
                                  setAccountFormOpen(true);
                                }}
                                className="gap-1"
                              >
                                <Pencil className="size-3.5" aria-hidden="true" />
                                {text('Edit', 'সম্পাদনা')}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: CASH DAY (MOD-005 ON/OFF) */}
      {activeTab === 'cash' && canCashDay && (
        <div className="space-y-4" data-finance-panel="cash">
          <div className="rounded-xl border border-border bg-card p-5 shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-ink">
                    {text('Daily Cash Session', 'দৈনিক ক্যাশ সেশন')}
                  </h2>
                  <StatusBadge tone={cash?.enabled ? (cash.sessionOpen ? 'success' : 'warning') : 'neutral'}>
                    {!cash?.enabled
                      ? text('Cash Session OFF', 'ক্যাশ সেশন বন্ধ (OFF)')
                      : cash.sessionOpen
                        ? text('Open', 'চালু')
                        : cashDayStatus?.todaySession?.status === 'CLOSED'
                          ? text('Closed today', 'আজ বন্ধ')
                          : text('Not started', 'শুরু হয়নি')}
                  </StatusBadge>
                </div>
                <p className="text-xs text-ink-500">
                  {text('Business date', 'ব্যবসার তারিখ')}: <strong>{cash?.businessDate || '—'}</strong> ·{' '}
                  {text('Drawer ledger balance', 'ড্রয়ারের জের')}:{' '}
                  <strong>{formatMinorBdt(cashDayStatus?.drawerBalanceMinor ?? 0)}</strong>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {cash?.enabled && cash.sessionOpen && (
                  <Button
                    type="button"
                    size="sm"
                    data-cash-open-close-btn=""
                    disabled={!canCloseCash}
                    onClick={() => cash.setOpen(true)}
                    className="gap-1.5"
                  >
                    <Lock className="size-3.5" aria-hidden="true" />
                    {text('Count & Close Session', 'ক্যাশ গুনুন ও বন্ধ করুন')}
                  </Button>
                )}
                {cash?.enabled && !cash.sessionOpen && canReopenToday && (
                  <Button
                    type="button"
                    size="sm"
                    data-cash-reopen-btn=""
                    onClick={() => cash.setOpen(true)}
                    className="gap-1.5"
                  >
                    <Unlock className="size-3.5" aria-hidden="true" />
                    {text('Reopen Today', 'আজকের দিন পুনরায় খুলুন')}
                  </Button>
                )}
                {cash?.enabled && !cash.sessionOpen && !canReopenToday && (
                  <Button
                    type="button"
                    size="sm"
                    data-cash-start-btn=""
                    disabled={!canStartCash || Boolean(cash.startBlocked)}
                    onClick={() => cash.setOpen(true)}
                    className="gap-1.5"
                  >
                    <Unlock className="size-3.5" aria-hidden="true" />
                    {text('Start Cash Session', 'ক্যাশ সেশন শুরু করুন')}
                  </Button>
                )}
              </div>
            </div>

            {cash?.enabled && cash.sessionOpen && (
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <div className="rounded-lg border border-border bg-ink-50 p-3">
                  <p className="text-[11px] font-medium text-ink-500">{text('Opening cash', 'শুরুর ক্যাশ')}</p>
                  <p className="mt-0.5 text-base font-semibold text-ink">
                    {formatMinorBdt(activeCashSession?.openingAmountMinor ?? Math.round(cash.openingCash * 100))}
                  </p>
                </div>
                <div className="rounded-lg border border-border bg-ink-50 p-3">
                  <p className="text-[11px] font-medium text-ink-500">{text('Expected closing', 'থাকার কথা')}</p>
                  <p className="mt-0.5 text-base font-semibold text-ink" data-cash-expected="">
                    {formatMinorBdt(activeCashSession?.expectedClosingMinor ?? Math.round(cash.expectedCash * 100))}
                  </p>
                </div>
                <div className="rounded-lg border border-border bg-ink-50 p-3">
                  <p className="text-[11px] font-medium text-ink-500">{text('Session date', 'সেশনের তারিখ')}</p>
                  <p className="mt-0.5 text-base font-semibold text-ink">{cash.sessionDate ?? '—'}</p>
                </div>
              </div>
            )}

            {!cash?.enabled && (
              <p className="mt-3 text-xs text-ink-500">
                {text(
                  'Cash sessions are currently turned OFF in Business Settings. Cash transactions post directly to your Cash account without opening a daily session.',
                  'ব্যবসার সেটিংসে ক্যাশ সেশন বন্ধ আছে। দৈনিক সেশন না খুলেই ক্যাশ লেনদেন করা যাবে।',
                )}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-border bg-card shadow-card">
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p className="text-[13px] font-semibold text-ink">
                {text('Daily cash history', 'দৈনিক ক্যাশের ইতিহাস')}
              </p>
            </div>
            {(cash?.history.length ?? 0) === 0 ? (
              <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                {text('No daily cash sessions recorded yet.', 'এখনো কোনো ক্যাশ সেশন রেকর্ড হয়নি।')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <Table data-erp-table="">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{text('Date', 'তারিখ')}</TableHead>
                      <TableHead>{text('Status', 'অবস্থা')}</TableHead>
                      <TableHead className="text-right">{text('Opening', 'শুরু')}</TableHead>
                      <TableHead className="text-right">{text('Expected', 'থাকার কথা')}</TableHead>
                      <TableHead className="text-right">{text('Counted', 'গোনা টাকা')}</TableHead>
                      <TableHead className="text-right">{text('Variance', 'পার্থক্য')}</TableHead>
                      <TableHead>{text('Note', 'মন্তব্য')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(cash?.history ?? []).map((row) => (
                      <TableRow key={row.id} data-cash-history-row={row.id}>
                        <TableCell className="font-medium text-ink">{row.date}</TableCell>
                        <TableCell>
                          <StatusBadge tone={row.status === 'Open' ? 'success' : 'neutral'}>
                            {row.status === 'Open' ? text('Open', 'চালু') : text('Closed', 'বন্ধ')}
                          </StatusBadge>
                        </TableCell>
                        <TableCell className="text-right">{formatMinorBdt(Math.round(row.openingCash * 100))}</TableCell>
                        <TableCell className="text-right">{formatMinorBdt(Math.round(row.expectedCash * 100))}</TableCell>
                        <TableCell className="text-right">
                          {row.countedCash === undefined ? '—' : formatMinorBdt(Math.round(row.countedCash * 100))}
                        </TableCell>
                        <TableCell className="text-right">
                          {row.variance === undefined ? '—' : formatMinorBdt(Math.round(row.variance * 100))}
                        </TableCell>
                        <TableCell>
                          <span data-table-helper="">{row.note || '—'}</span>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: COUNTER (Receipts, Supplier Payments & Recent Voidable History) */}
      {activeTab === 'counter' && canCounterTab && (
        <div className="space-y-5" data-finance-panel="counter">
          <div className="rounded-xl border border-border bg-card shadow-card">
            <ConnectedCounterReadWorkspace
              onPaymentPosted={refreshAllMoney}
              refreshTrigger={counterRefreshTrigger}
            />
          </div>

          {(canViewCustPay || canViewSuppPay) && (
            <div className="rounded-xl border border-border bg-card shadow-card" data-counter-history-panel="">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {canViewCustPay && (
                    <Button
                      type="button"
                      size="sm"
                      variant={activeHistoryRole === 'CUSTOMER' ? 'default' : 'outline'}
                      data-history-role-btn="CUSTOMER"
                      onClick={() => setHistoryRole('CUSTOMER')}
                    >
                      {text('Customer receipts', 'ক্রেতার জমার ইতিহাস')}
                    </Button>
                  )}
                  {canViewSuppPay && (
                    <Button
                      type="button"
                      size="sm"
                      variant={activeHistoryRole === 'SUPPLIER' ? 'default' : 'outline'}
                      data-history-role-btn="SUPPLIER"
                      onClick={() => setHistoryRole('SUPPLIER')}
                    >
                      {text('Supplier payments', 'সরবরাহকারী পেমেন্টের ইতিহাস')}
                    </Button>
                  )}
                </div>

                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                  <Input
                    data-payment-history-search=""
                    value={paymentSearch}
                    onChange={(e) => setPaymentSearch(e.target.value)}
                    placeholder={text('Search receipt / party…', 'রশিদ বা পার্টি খুঁজুন…')}
                    className="pl-8"
                  />
                </div>
              </div>

              {activeHistoryRole === 'CUSTOMER' && canViewCustPay ? (
                <>
                  {custError && (
                    <p role="alert" className="border-b border-border bg-danger-bg px-4 py-2 text-xs text-danger">
                      {custError}
                    </p>
                  )}
                  {custLoading && custPayments.length === 0 ? (
                    <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                      {text('Loading customer receipts…', 'ক্রেতার রশিদ লোড হচ্ছে…')}
                    </p>
                  ) : custPayments.length === 0 ? (
                    <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                      {text('No customer receipts found.', 'কোনো ক্রেতার রশিদ পাওয়া যায়নি।')}
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table data-erp-table="">
                        <TableHeader>
                          <TableRow>
                            <TableHead>{text('Date', 'তারিখ')}</TableHead>
                            <TableHead>{text('Receipt #', 'রশিদ নং')}</TableHead>
                            <TableHead>{text('Customer', 'ক্রেতা')}</TableHead>
                            <TableHead>{text('Account', 'হিসাব')}</TableHead>
                            <TableHead>{text('Status', 'অবস্থা')}</TableHead>
                            <TableHead className="text-right">{text('Amount', 'টাকা')}</TableHead>
                            <TableHead className="text-right">{text('Actions', 'কাজ')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {custPayments.map((p) => (
                            <TableRow key={p.id} data-customer-payment-row={p.id}>
                              <TableCell>{p.businessDate}</TableCell>
                              <TableCell className="font-medium text-ink">{p.number}</TableCell>
                              <TableCell>{p.customerName}</TableCell>
                              <TableCell>
                                <span data-table-helper="">{p.accountName}</span>
                              </TableCell>
                              <TableCell>
                                <StatusBadge tone={p.status === 'POSTED' ? 'success' : 'neutral'}>
                                  {p.status}
                                </StatusBadge>
                              </TableCell>
                              <TableCell className="text-right font-semibold text-ink">
                                {formatMinorBdt(p.amountMinor)}
                              </TableCell>
                              <TableCell className="text-right">
                                {p.status === 'POSTED' && canCustPay ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-void-customer-payment-btn={p.id}
                                    onClick={() => {
                                      setVoidTarget({ kind: 'CUSTOMER', payment: p });
                                      setVoidReason('');
                                      setVoidError('');
                                    }}
                                    className="gap-1 text-danger"
                                  >
                                    <Ban className="size-3.5" aria-hidden="true" />
                                    {text('Void', 'বাতিল')}
                                  </Button>
                                ) : (
                                  <span data-table-helper="">{p.voidReason ?? '—'}</span>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                  {custHasMore && custNextCursor && (
                    <div className="border-t border-border p-3 text-center">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={custLoadingMore}
                        onClick={() => void loadPaymentsHistory('CUSTOMER', custNextCursor)}
                      >
                        {custLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load more', 'আরও দেখুন')}
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {suppError && (
                    <p role="alert" className="border-b border-border bg-danger-bg px-4 py-2 text-xs text-danger">
                      {suppError}
                    </p>
                  )}
                  {suppLoading && suppPayments.length === 0 ? (
                    <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                      {text('Loading supplier payments…', 'সরবরাহকারীর পেমেন্ট লোড হচ্ছে…')}
                    </p>
                  ) : suppPayments.length === 0 ? (
                    <p role="status" className="p-6 text-center text-[13px] text-ink-500">
                      {text('No supplier payments found.', 'কোনো সরবরাহকারীর পেমেন্ট পাওয়া যায়নি।')}
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <Table data-erp-table="">
                        <TableHeader>
                          <TableRow>
                            <TableHead>{text('Date', 'তারিখ')}</TableHead>
                            <TableHead>{text('Payment #', 'ভাউচার নং')}</TableHead>
                            <TableHead>{text('Supplier', 'সরবরাহকারী')}</TableHead>
                            <TableHead>{text('Account', 'হিসাব')}</TableHead>
                            <TableHead>{text('Status', 'অবস্থা')}</TableHead>
                            <TableHead className="text-right">{text('Amount', 'টাকা')}</TableHead>
                            <TableHead className="text-right">{text('Actions', 'কাজ')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {suppPayments.map((p) => (
                            <TableRow key={p.id} data-supplier-payment-row={p.id}>
                              <TableCell>{p.businessDate}</TableCell>
                              <TableCell className="font-medium text-ink">{p.number}</TableCell>
                              <TableCell>{p.supplierName}</TableCell>
                              <TableCell>
                                <span data-table-helper="">{p.accountName}</span>
                              </TableCell>
                              <TableCell>
                                <StatusBadge tone={p.status === 'POSTED' ? 'success' : 'neutral'}>
                                  {p.status}
                                </StatusBadge>
                              </TableCell>
                              <TableCell className="text-right font-semibold text-ink">
                                {formatMinorBdt(p.amountMinor)}
                              </TableCell>
                              <TableCell className="text-right">
                                {p.status === 'POSTED' && canSuppPay ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-void-supplier-payment-btn={p.id}
                                    onClick={() => {
                                      setVoidTarget({ kind: 'SUPPLIER', payment: p });
                                      setVoidReason('');
                                      setVoidError('');
                                    }}
                                    className="gap-1 text-danger"
                                  >
                                    <Ban className="size-3.5" aria-hidden="true" />
                                    {text('Void', 'বাতিল')}
                                  </Button>
                                ) : (
                                  <span data-table-helper="">{p.voidReason ?? '—'}</span>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                  {suppHasMore && suppNextCursor && (
                    <div className="border-t border-border p-3 text-center">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={suppLoadingMore}
                        onClick={() => void loadPaymentsHistory('SUPPLIER', suppNextCursor)}
                      >
                        {suppLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load more', 'আরও দেখুন')}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: CONTRA TRANSFERS / MOVEMENTS */}
      {activeTab === 'movements' && (canAccounts || canTransfer) && (
        <div className="rounded-xl border border-border bg-card shadow-card" data-finance-panel="movements">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
            <p className="text-[13px] font-semibold text-ink">
              {text('Contra transfer history', 'হিসাব স্থানান্তরের ইতিহাস')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-56">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-400" aria-hidden="true" />
                <Input
                  data-movement-search=""
                  value={movementSearch}
                  onChange={(e) => setMovementSearch(e.target.value)}
                  placeholder={text('Search ref / note…', 'রেফারেন্স বা মন্তব্য খুঁজুন…')}
                  className="pl-8"
                />
              </div>
              {canTransfer && (
                <Button type="button" size="sm" onClick={() => setTransferOpen(true)} className="gap-1.5">
                  <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                  {text('New transfer', 'নতুন ট্রান্সফার')}
                </Button>
              )}
            </div>
          </div>

          {movementsError && (
            <p role="alert" className="border-b border-border bg-danger-bg px-4 py-2 text-xs text-danger">
              {movementsError}
            </p>
          )}

          {movementsLoading && movements.length === 0 ? (
            <p role="status" className="p-6 text-center text-[13px] text-ink-500">
              {text('Loading transfers…', 'ট্রান্সফার তালিকা লোড হচ্ছে…')}
            </p>
          ) : movements.length === 0 ? (
            <p role="status" className="p-6 text-center text-[13px] text-ink-500">
              {text('No contra account transfers recorded yet.', 'এখনো কোনো ট্রান্সফার রেকর্ড হয়নি।')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <Table data-erp-table="">
                <TableHeader>
                  <TableRow>
                    <TableHead>{text('Date', 'তারিখ')}</TableHead>
                    <TableHead>{text('Transfer #', 'নম্বর')}</TableHead>
                    <TableHead>{text('From → To', 'উৎস → গন্তব্য')}</TableHead>
                    <TableHead>{text('Reference / Note', 'রেফারেন্স / মন্তব্য')}</TableHead>
                    <TableHead className="text-right">{text('Amount', 'টাকা')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {movements.map((mv) => (
                    <TableRow key={mv.id} data-movement-row={mv.id}>
                      <TableCell>{mv.businessDate}</TableCell>
                      <TableCell className="font-medium text-ink">{mv.number}</TableCell>
                      <TableCell>
                        {mv.fromAccountName} → {mv.toAccountName}
                      </TableCell>
                      <TableCell>
                        <span data-table-helper="">
                          {[mv.reference, mv.note].filter(Boolean).join(' · ') || '—'}
                        </span>
                      </TableCell>
                      <TableCell className="text-right font-semibold text-ink">
                        {formatMinorBdt(mv.amountMinor)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {movementsHasMore && movementsNextCursor && (
            <div className="border-t border-border p-3 text-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={movementsLoadingMore}
                onClick={() => void loadMovements(movementsNextCursor)}
              >
                {movementsLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load more', 'আরও দেখুন')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Dialogs */}
      {canManageAccts && (
        <ConnectedMoneyAccountFormDialog
          open={accountFormOpen}
          onOpenChange={setAccountFormOpen}
          accessToken={snapshot.accessToken}
          identityKey={identityKey}
          editing={editingAccount}
          defaultBusinessDate={defaultBusinessDate}
          onSaved={() => refreshAllMoney()}
        />
      )}

      {canTransfer && (
        <ConnectedMoneyTransferDialog
          open={transferOpen}
          onOpenChange={setTransferOpen}
          accessToken={snapshot.accessToken}
          identityKey={identityKey}
          accounts={accounts}
          defaultBusinessDate={defaultBusinessDate}
          onPosted={() => refreshAllMoney()}
        />
      )}

      <ConnectedMoneyAccountActionDialog
        selection={statementSelection}
        onClose={() => setStatementSelection(null)}
      />

      <Dialog
        open={voidTarget !== null}
        onOpenChange={(open) => {
          if (!open && !voidBusy) {
            setVoidTarget(null);
            setVoidReason('');
            setVoidError('');
          }
        }}
      >
        <DialogContent className="sm:max-w-md" data-void-payment-dialog="">
          <DialogHeader>
            <DialogTitle>
              {text('Void payment', 'পেমেন্ট বাতিল করুন')} · {voidTarget?.payment.number}
            </DialogTitle>
            <DialogDescription>
              {text(
                'Posts an atomic reversing double-entry journal on the original business date and restores balances.',
                'মূল তারিখে বিপরীত জার্নাল এন্ট্রি করে হিসাব ও পার্টির জের পুনরুদ্ধার করা হবে।',
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {voidTarget && (
              <p className="rounded-lg bg-ink-50 p-3 text-[13px] text-ink-700">
                {voidTarget.kind === 'CUSTOMER'
                  ? voidTarget.payment.customerName
                  : voidTarget.payment.supplierName}{' '}
                · <strong>{formatMinorBdt(voidTarget.payment.amountMinor)}</strong> ·{' '}
                {voidTarget.payment.accountName}
              </p>
            )}
            <label className="block text-[13px] font-medium text-ink">
              {text('Reason for voiding', 'বাতিলের কারণ')} *
              <Input
                data-void-reason-input=""
                className="mt-1.5"
                value={voidReason}
                maxLength={500}
                placeholder={text('e.g. Wrong amount entered', 'যেমন: ভুল অঙ্ক লেখা হয়েছে')}
                onChange={(e) => setVoidReason(e.target.value)}
              />
            </label>
            {voidError && (
              <p role="alert" data-void-error="" className="text-xs text-danger">
                {voidError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={voidBusy}
              onClick={() => {
                setVoidTarget(null);
                setVoidReason('');
                setVoidError('');
              }}
            >
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              data-void-confirm-btn=""
              disabled={voidBusy || !voidReason.trim()}
              onClick={() => void handleConfirmVoid()}
            >
              {voidBusy ? text('Voiding…', 'বাতিল হচ্ছে…') : text('Confirm void', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
