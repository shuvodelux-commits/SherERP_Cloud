import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArchiveRestore,
  Ban,
  CheckCircle2,
  Eye,
  FileClock,
  Plus,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Truck,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { StatusBadge } from '../components/StatusBadge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import { useOptionalCashSession } from '../contexts/CashSessionContext';
import { useSession } from './SessionProvider.tsx';
import { ApiError } from './errors.ts';
import { generateOperationId } from './operation.ts';
import {
  readPurchase,
  readPurchases,
  type ServerPurchase,
  type ServerPurchaseListRow,
  type ServerPurchaseSummary,
} from './purchases.ts';
import {
  readPurchaseDrafts,
  recyclePurchaseDraft,
  restorePurchaseDraft,
  type ServerPurchaseDraft,
} from './purchase-drafts.ts';
import {
  readPurchaseReturnHistory,
  type ServerPurchaseReturn,
  type ServerPurchaseReturnReason,
} from './purchase-return-history.ts';
import { readPurchaseSuppliers, type ServerPurchaseSupplier } from './purchase-suppliers.ts';
import { readMoneyAccounts, type ServerMoneyAccount } from './accounts.ts';
import { canViewAnyMoneyAccount } from './money-writes.ts';
import {
  addConnectedPurchaseLandedCost,
  canAddPurchaseLandedCost,
  canCreatePurchase,
  canCreatePurchaseReturn,
  canManagePurchaseDrafts,
  canViewPurchaseCosts,
  canViewPurchaseDrafts,
  canViewPurchaseReturns,
  canViewPurchases,
  canViewPurchaseSuppliers,
  canVoidPurchase,
  computePurchaseReturnLineValue,
  formatActualUnitCost,
  formatMinorToTakaInput,
  formatQtyMilli,
  hasAnyPurchasesAccess,
  parseQtyInputToMilli,
  parseTakaInputToMinor,
  postConnectedPurchaseReturn,
  readReturnablePurchase,
  voidConnectedPurchase,
  wireMoneyAccountCode,
  type PurchaseLandedCostCategory,
  type PurchaseLandedCostMethod,
  type ServerReturnablePurchase,
} from './purchase-writes.ts';

type PurchasesTab = 'bills' | 'drafts' | 'returns';

const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const LANDED_CATEGORIES: ReadonlyArray<{ value: PurchaseLandedCostCategory; en: string; bn: string }> = [
  { value: 'TRANSPORT', en: 'Transport / Freight', bn: 'পরিবহন' },
  { value: 'LABOUR', en: 'Labour / Unloading', bn: 'মজুরি' },
  { value: 'LOADING', en: 'Loading', bn: 'লোডিং' },
  { value: 'DELIVERY', en: 'Delivery', bn: 'ডেলিভারি' },
  { value: 'CUSTOMS', en: 'Customs / Duty', bn: 'কাস্টমস / শুল্ক' },
  { value: 'OTHER', en: 'Other Extra Cost', bn: 'অন্যান্য খরচ' },
];

const LANDED_METHODS: ReadonlyArray<{ value: PurchaseLandedCostMethod; en: string; bn: string }> = [
  { value: 'BY_VALUE', en: 'By Value', bn: 'মূল্য অনুযায়ী' },
  { value: 'BY_QTY', en: 'By Qty', bn: 'পরিমাণ অনুযায়ী' },
  { value: 'MANUAL', en: 'Manual', bn: 'ম্যানুয়াল' },
];

const RETURN_REASONS: ReadonlyArray<{ value: ServerPurchaseReturnReason; en: string; bn: string }> = [
  { value: 'DAMAGED', en: 'Damaged Goods', bn: 'ক্ষতিগ্রস্ত পণ্য' },
  { value: 'WRONG_ITEM', en: 'Wrong Item Received', bn: 'ভুল পণ্য' },
  { value: 'EXTRA_QUANTITY', en: 'Extra Quantity', bn: 'অতিরিক্ত পরিমাণ' },
  { value: 'CHANGED_MIND', en: 'Changed Mind', bn: 'সিদ্ধান্ত পরিবর্তন' },
  { value: 'OTHER', en: 'Other', bn: 'অন্যান্য' },
];

function todayLocalIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isValidDateStr(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function formatTaka(minor: number): string {
  const sign = minor < 0 ? '−' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${sign}৳${whole.toLocaleString('en-US')}${frac === 0 ? '' : `.${String(frac).padStart(2, '0')}`}`;
}

function resolveTabFromQuery(
  tabParam: string | null,
  canBills: boolean,
  canDrafts: boolean,
  canReturns: boolean,
): PurchasesTab {
  if ((tabParam === 'return' || tabParam === 'returns' || tabParam === 'return-history') && canReturns) {
    return 'returns';
  }
  if (tabParam === 'drafts' && canDrafts) {
    return 'drafts';
  }
  if (canBills) return 'bills';
  if (canReturns) return 'returns';
  if (canDrafts) return 'drafts';
  return 'bills';
}

/**
 * Connected Purchases, 30-Day Drafts & Purchase Returns Workspace (Phase 5D — /app/purchases).
 */
export function ConnectedPurchasesWorkspace() {
  const { snapshot } = useSession();
  const { text } = useUiCopy();
  const textRef = useRef(text);
  textRef.current = text;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const cash = useOptionalCashSession();
  const cashRefreshRef = useRef(cash?.refresh);
  cashRefreshRef.current = cash?.refresh;

  const permissions = useMemo(
    () => (snapshot.status === 'authenticated' ? snapshot.permissions : []),
    [snapshot],
  );
  const accessToken = snapshot.status === 'authenticated' ? snapshot.accessToken : '';
  const identityKey =
    snapshot.status === 'authenticated'
      ? `${snapshot.tenantId}:${snapshot.userId}:${snapshot.epoch}`
      : 'anon';

  const hasAccess = hasAnyPurchasesAccess(permissions);
  const canBills = canViewPurchases(permissions);
  const canCreate = canCreatePurchase(permissions);
  const canViewDrafts = canViewPurchaseDrafts(permissions);
  const canEditDrafts = canManagePurchaseDrafts(permissions);
  const canReturnsView = canViewPurchaseReturns(permissions);
  const canReturnCreate = canCreatePurchaseReturn(permissions);
  const canLanded = canAddPurchaseLandedCost(permissions);
  const canVoid = canVoidPurchase(permissions);
  const canSeeCosts = canViewPurchaseCosts(permissions);
  const canSeeSuppliers = canViewPurchaseSuppliers(permissions);
  const canSeeAccounts = canViewAnyMoneyAccount(permissions);

  const activeTab = resolveTabFromQuery(searchParams.get('tab'), canBills, canViewDrafts, canReturnsView);

  const setActiveTab = useCallback(
    (nextTab: PurchasesTab) => {
      const next = new URLSearchParams(searchParams);
      next.delete('purchase');
      if (nextTab === 'bills') next.delete('tab');
      else if (nextTab === 'drafts') next.set('tab', 'drafts');
      else next.set('tab', 'return');
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // Reference data
  const [suppliers, setSuppliers] = useState<ServerPurchaseSupplier[]>([]);
  const [accounts, setAccounts] = useState<ServerMoneyAccount[]>([]);

  // Bills tab state
  const [bills, setBills] = useState<ServerPurchaseListRow[]>([]);
  const [billsSummary, setBillsSummary] = useState<ServerPurchaseSummary | null>(null);
  const [billsNextCursor, setBillsNextCursor] = useState<string | null>(null);
  const [billsLoading, setBillsLoading] = useState(false);
  const [billsLoadingMore, setBillsLoadingMore] = useState(false);
  const [billsError, setBillsError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [supplierFilter, setSupplierFilter] = useState('ALL');
  const [settlementFilter, setSettlementFilter] = useState<'ALL' | 'UNPAID' | 'PAID'>('ALL');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Drafts tab state
  const [draftStateView, setDraftStateView] = useState<'active' | 'deleted'>('active');
  const [drafts, setDrafts] = useState<ServerPurchaseDraft[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [draftBusyId, setDraftBusyId] = useState<string | null>(null);
  const [draftActionNotice, setDraftActionNotice] = useState<string | null>(null);

  // Returns tab state
  const [returnsList, setReturnsList] = useState<ServerPurchaseReturn[]>([]);
  const [returnsTotalValueMinor, setReturnsTotalValueMinor] = useState(0);
  const [returnsTotalReceivedMinor, setReturnsTotalReceivedMinor] = useState(0);
  const [returnsNextCursor, setReturnsNextCursor] = useState<string | null>(null);
  const [returnsLoading, setReturnsLoading] = useState(false);
  const [returnsLoadingMore, setReturnsLoadingMore] = useState(false);
  const [returnsError, setReturnsError] = useState<string | null>(null);
  const [selectedReturnDetail, setSelectedReturnDetail] = useState<ServerPurchaseReturn | null>(null);

  // Purchase Detail Dialog state
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailPurchaseId, setDetailPurchaseId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ServerPurchase | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailNotice, setDetailNotice] = useState<string | null>(null);

  // Add Later Landed Cost Dialog state
  const [landedDialogOpen, setLandedDialogOpen] = useState(false);
  const [lcCategory, setLcCategory] = useState<PurchaseLandedCostCategory>('TRANSPORT');
  const [lcMethod, setLcMethod] = useState<PurchaseLandedCostMethod>('BY_VALUE');
  const [lcAmountText, setLcAmountText] = useState('');
  const [lcBusinessDate, setLcBusinessDate] = useState(() => todayLocalIso());
  const [lcPaidAccountCode, setLcPaidAccountCode] = useState('');
  const [lcDescription, setLcDescription] = useState('');
  const [lcManualAllocations, setLcManualAllocations] = useState<Record<string, string>>({});
  const [lcOperationId, setLcOperationId] = useState(() => generateOperationId());
  const [lcBusy, setLcBusy] = useState(false);
  const [lcError, setLcError] = useState<string | null>(null);

  // Void Purchase Dialog state
  const [voidDialogOpen, setVoidDialogOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);

  // Create Purchase Return Dialog state
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [returnable, setReturnable] = useState<ServerReturnablePurchase | null>(null);
  const [returnableLoading, setReturnableLoading] = useState(false);
  const [returnQtyMap, setReturnQtyMap] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState<ServerPurchaseReturnReason>('DAMAGED');
  const [returnDate, setReturnDate] = useState(() => todayLocalIso());
  const [returnNote, setReturnNote] = useState('');
  const [returnReceivedText, setReturnReceivedText] = useState('0');
  const [returnAccountCode, setReturnAccountCode] = useState('');
  const [returnOperationId, setReturnOperationId] = useState(() => generateOperationId());
  const [returnBusy, setReturnBusy] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);

  // Generation & Abort guards (independent per action so overlapping actions never stick busy flags)
  const metaGenRef = useRef(0);
  const billsGenRef = useRef(0);
  const draftsGenRef = useRef(0);
  const returnsGenRef = useRef(0);
  const detailGenRef = useRef(0);
  const draftActionGenRef = useRef(0);
  const landedGenRef = useRef(0);
  const voidGenRef = useRef(0);
  const returnableGenRef = useRef(0);
  const returnSubmitGenRef = useRef(0);

  const metaAbortRef = useRef<AbortController | null>(null);
  const billsAbortRef = useRef<AbortController | null>(null);
  const draftsAbortRef = useRef<AbortController | null>(null);
  const returnsAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const draftActionAbortRef = useRef<AbortController | null>(null);
  const landedAbortRef = useRef<AbortController | null>(null);
  const voidAbortRef = useRef<AbortController | null>(null);
  const returnableAbortRef = useRef<AbortController | null>(null);
  const returnSubmitAbortRef = useRef<AbortController | null>(null);

  // Full reset on tenant/user/epoch change
  useEffect(() => {
    metaAbortRef.current?.abort();
    billsAbortRef.current?.abort();
    draftsAbortRef.current?.abort();
    returnsAbortRef.current?.abort();
    detailAbortRef.current?.abort();
    draftActionAbortRef.current?.abort();
    landedAbortRef.current?.abort();
    voidAbortRef.current?.abort();
    returnableAbortRef.current?.abort();
    returnSubmitAbortRef.current?.abort();

    metaGenRef.current += 1;
    billsGenRef.current += 1;
    draftsGenRef.current += 1;
    returnsGenRef.current += 1;
    detailGenRef.current += 1;
    draftActionGenRef.current += 1;
    landedGenRef.current += 1;
    voidGenRef.current += 1;
    returnableGenRef.current += 1;
    returnSubmitGenRef.current += 1;

    setSuppliers([]);
    setAccounts([]);
    setBills([]);
    setBillsSummary(null);
    setBillsNextCursor(null);
    setBillsLoading(false);
    setBillsLoadingMore(false);
    setBillsError(null);
    setSearchInput('');
    setAppliedSearch('');
    setSupplierFilter('ALL');
    setSettlementFilter('ALL');
    setFromDate('');
    setToDate('');

    setDraftStateView('active');
    setDrafts([]);
    setDraftsLoading(false);
    setDraftsError(null);
    setDraftBusyId(null);
    setDraftActionNotice(null);

    setReturnsList([]);
    setReturnsTotalValueMinor(0);
    setReturnsTotalReceivedMinor(0);
    setReturnsNextCursor(null);
    setReturnsLoading(false);
    setReturnsLoadingMore(false);
    setReturnsError(null);
    setSelectedReturnDetail(null);

    setDetailOpen(false);
    setDetailPurchaseId(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError(null);
    setDetailNotice(null);

    setLandedDialogOpen(false);
    setLcCategory('TRANSPORT');
    setLcMethod('BY_VALUE');
    setLcAmountText('');
    setLcBusinessDate(todayLocalIso());
    setLcPaidAccountCode('');
    setLcDescription('');
    setLcManualAllocations({});
    setLcOperationId(generateOperationId());
    setLcBusy(false);
    setLcError(null);

    setVoidDialogOpen(false);
    setVoidReason('');
    setVoidBusy(false);
    setVoidError(null);

    setReturnDialogOpen(false);
    setReturnable(null);
    setReturnableLoading(false);
    setReturnQtyMap({});
    setReturnReason('DAMAGED');
    setReturnDate(todayLocalIso());
    setReturnNote('');
    setReturnReceivedText('0');
    setReturnAccountCode('');
    setReturnOperationId(generateOperationId());
    setReturnBusy(false);
    setReturnError(null);
  }, [identityKey]);

  // Load reference suppliers & money accounts
  useEffect(() => {
    if (!accessToken || !hasAccess) return;
    metaAbortRef.current?.abort();
    const controller = new AbortController();
    metaAbortRef.current = controller;
    const gen = ++metaGenRef.current;

    if (canSeeSuppliers) {
      readPurchaseSuppliers(accessToken, { limit: 200 }, controller.signal)
        .then((res) => {
          if (metaGenRef.current !== gen || controller.signal.aborted) return;
          setSuppliers(res.data);
        })
        .catch(() => {
          // Non-fatal for list view
        });
    }

    if (canSeeAccounts) {
      readMoneyAccounts(accessToken, {}, controller.signal)
        .then((res) => {
          if (metaGenRef.current !== gen || controller.signal.aborted) return;
          const eligible = res.accounts.filter((a) => a.status === 'ACTIVE' && a.type !== 'LOAN');
          setAccounts(eligible);
          setReturnAccountCode((prev) => (prev ? prev : (eligible[0] ? wireMoneyAccountCode(eligible[0]) : '')));
        })
        .catch(() => {
          // Non-fatal for list view
        });
    }

    return () => {
      controller.abort();
    };
  }, [accessToken, hasAccess, canSeeSuppliers, canSeeAccounts, identityKey]);

  // Fetch Purchase Bills list
  const loadBills = useCallback(
    async (cursor?: string) => {
      if (!accessToken || !canBills) return;
      if (fromDate && !isValidDateStr(fromDate)) {
        billsAbortRef.current?.abort();
        billsGenRef.current += 1;
        setBillsLoading(false);
        setBillsLoadingMore(false);
        setBillsError(textRef.current('Invalid "From" date.', 'সঠিক শুরুর তারিখ দিন।'));
        return;
      }
      if (toDate && !isValidDateStr(toDate)) {
        billsAbortRef.current?.abort();
        billsGenRef.current += 1;
        setBillsLoading(false);
        setBillsLoadingMore(false);
        setBillsError(textRef.current('Invalid "To" date.', 'সঠিক শেষের তারিখ দিন।'));
        return;
      }
      if (fromDate && toDate && fromDate > toDate) {
        billsAbortRef.current?.abort();
        billsGenRef.current += 1;
        setBillsLoading(false);
        setBillsLoadingMore(false);
        setBillsError(textRef.current('From date cannot be after To date.', 'শুরুর তারিখ শেষের তারিখের পরে হতে পারে না।'));
        return;
      }

      billsAbortRef.current?.abort();
      const controller = new AbortController();
      billsAbortRef.current = controller;
      const gen = ++billsGenRef.current;

      if (cursor) setBillsLoadingMore(true);
      else setBillsLoading(true);
      setBillsError(null);

      try {
        const res = await readPurchases(
          accessToken,
          {
            search: appliedSearch.trim() || undefined,
            supplierPartyId: supplierFilter !== 'ALL' ? supplierFilter : undefined,
            fromDate: fromDate || undefined,
            toDate: toDate || undefined,
            settlement: settlementFilter,
            cursor,
            limit: 25,
          },
          controller.signal,
        );
        if (billsGenRef.current !== gen || controller.signal.aborted) return;
        setBills((prev) => (cursor ? [...prev, ...res.data] : res.data));
        setBillsSummary(res.summary);
        setBillsNextCursor(res.page.nextCursor);
      } catch (err: unknown) {
        if (billsGenRef.current !== gen || controller.signal.aborted) return;
        const msg =
          err instanceof ApiError
            ? err.message
            : textRef.current('Failed to load purchase bills.', 'ক্রয় বিল তালিকা লোড করা যায়নি।');
        setBillsError(msg);
      } finally {
        if (billsGenRef.current === gen && !controller.signal.aborted) {
          setBillsLoading(false);
          setBillsLoadingMore(false);
        }
      }
    },
    [accessToken, canBills, appliedSearch, supplierFilter, settlementFilter, fromDate, toDate],
  );

  useEffect(() => {
    if (activeTab === 'bills' && canBills) {
      void loadBills();
    }
  }, [activeTab, canBills, loadBills, identityKey]);

  // Fetch Purchase Drafts (Active or Deleted 30-day bin)
  const loadDrafts = useCallback(
    async (state: 'active' | 'deleted' = draftStateView) => {
      if (!accessToken || !canViewDrafts) return;
      draftsAbortRef.current?.abort();
      const controller = new AbortController();
      draftsAbortRef.current = controller;
      const gen = ++draftsGenRef.current;

      setDraftsLoading(true);
      setDraftsError(null);
      try {
        const res = await readPurchaseDrafts(accessToken, state, controller.signal);
        if (draftsGenRef.current !== gen || controller.signal.aborted) return;
        setDrafts(res.data);
      } catch (err: unknown) {
        if (draftsGenRef.current !== gen || controller.signal.aborted) return;
        const msg =
          err instanceof ApiError
            ? err.message
            : textRef.current('Failed to load purchase drafts.', 'ক্রয় ড্রাফট লোড করা যায়নি।');
        setDraftsError(msg);
      } finally {
        if (draftsGenRef.current === gen && !controller.signal.aborted) {
          setDraftsLoading(false);
        }
      }
    },
    [accessToken, canViewDrafts, draftStateView],
  );

  useEffect(() => {
    if (activeTab === 'drafts' && canViewDrafts) {
      void loadDrafts(draftStateView);
    }
  }, [activeTab, canViewDrafts, draftStateView, loadDrafts, identityKey]);

  // Fetch Purchase Return History
  const loadReturns = useCallback(
    async (cursor?: string) => {
      if (!accessToken || !canReturnsView) return;
      returnsAbortRef.current?.abort();
      const controller = new AbortController();
      returnsAbortRef.current = controller;
      const gen = ++returnsGenRef.current;

      if (cursor) setReturnsLoadingMore(true);
      else setReturnsLoading(true);
      setReturnsError(null);

      try {
        const res = await readPurchaseReturnHistory(accessToken, { cursor, limit: 20 }, controller.signal);
        if (returnsGenRef.current !== gen || controller.signal.aborted) return;
        setReturnsList((prev) => (cursor ? [...prev, ...res.returns] : res.returns));
        setReturnsTotalValueMinor(res.totalValueMinor);
        setReturnsTotalReceivedMinor(res.totalReceivedMinor);
        setReturnsNextCursor(res.nextCursor);
      } catch (err: unknown) {
        if (returnsGenRef.current !== gen || controller.signal.aborted) return;
        const msg =
          err instanceof ApiError
            ? err.message
            : textRef.current('Failed to load purchase returns.', 'ক্রয় ফেরতের তালিকা লোড করা যায়নি।');
        setReturnsError(msg);
      } finally {
        if (returnsGenRef.current === gen && !controller.signal.aborted) {
          setReturnsLoading(false);
          setReturnsLoadingMore(false);
        }
      }
    },
    [accessToken, canReturnsView],
  );

  useEffect(() => {
    if (activeTab === 'returns' && canReturnsView) {
      void loadReturns();
    }
  }, [activeTab, canReturnsView, loadReturns, identityKey]);

  // Open Purchase Detail Dialog
  const openPurchaseDetail = useCallback(
    async (purchaseId: string, preserveNotice = false) => {
      if (!accessToken || !canBills || !ULID_RE.test(purchaseId)) return;
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const gen = ++detailGenRef.current;

      setDetailOpen(true);
      setDetailPurchaseId(purchaseId);
      if (!preserveNotice) {
        setDetail(null);
        setDetailLoading(true);
        setDetailNotice(null);
      }
      setDetailError(null);

      try {
        const res = await readPurchase(accessToken, purchaseId, controller.signal);
        if (detailGenRef.current !== gen || controller.signal.aborted) return;
        setDetail(res.data);
      } catch (err: unknown) {
        if (detailGenRef.current !== gen || controller.signal.aborted) return;
        const msg =
          err instanceof ApiError
            ? err.message
            : textRef.current('Failed to load purchase bill detail.', 'ক্রয় বিলের বিস্তারিত লোড করা যায়নি।');
        setDetailError(msg);
      } finally {
        if (detailGenRef.current === gen && !controller.signal.aborted) {
          setDetailLoading(false);
        }
      }
    },
    [accessToken, canBills],
  );

  // Support deep link ?purchase=<ulid> only when on Bills tab
  const purchaseParam = searchParams.get('purchase');
  useEffect(() => {
    if (
      activeTab === 'bills' &&
      purchaseParam &&
      ULID_RE.test(purchaseParam) &&
      canBills &&
      detailPurchaseId !== purchaseParam
    ) {
      void openPurchaseDetail(purchaseParam);
    }
  }, [activeTab, purchaseParam, canBills, detailPurchaseId, openPurchaseDetail]);

  // Close open dialogs & abort pending detail fetch when switching tabs
  const prevTabRef = useRef<PurchasesTab>(activeTab);
  useEffect(() => {
    if (prevTabRef.current !== activeTab) {
      prevTabRef.current = activeTab;
      detailAbortRef.current?.abort();
      detailGenRef.current += 1;
      setDetailOpen(false);
      setDetailPurchaseId(null);
      setDetailLoading(false);
      setLandedDialogOpen(false);
      setReturnDialogOpen(false);
      setVoidDialogOpen(false);
      setSelectedReturnDetail(null);
    }
  }, [activeTab]);

  const closePurchaseDetail = useCallback(() => {
    detailAbortRef.current?.abort();
    detailGenRef.current += 1;
    setDetailOpen(false);
    setDetailPurchaseId(null);
    setDetailLoading(false);
    if (searchParams.has('purchase')) {
      const next = new URLSearchParams(searchParams);
      next.delete('purchase');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  // Draft Recycle / Restore actions
  const handleRecycleDraft = useCallback(
    async (draft: ServerPurchaseDraft) => {
      if (!accessToken || !canEditDrafts || draftBusyId) return;
      draftActionAbortRef.current?.abort();
      const controller = new AbortController();
      draftActionAbortRef.current = controller;
      const gen = ++draftActionGenRef.current;

      setDraftBusyId(draft.id);
      setDraftsError(null);
      setDraftActionNotice(null);
      try {
        await recyclePurchaseDraft(accessToken, draft.id, { expectedVersion: draft.version }, controller.signal);
        if (draftActionGenRef.current !== gen || controller.signal.aborted) return;
        setDraftActionNotice(
          textRef.current(
            `Moved draft "${draft.label}" to 30-day recycle bin.`,
            `"${draft.label}" ড্রাফট ৩০ দিনের রিসাইকেল বিনে পাঠানো হয়েছে।`,
          ),
        );
        void loadDrafts('active');
      } catch (err: unknown) {
        if (draftActionGenRef.current !== gen || controller.signal.aborted) return;
        setDraftsError(
          err instanceof ApiError
            ? err.message
            : textRef.current('Failed to recycle draft.', 'ড্রাফট মুছে ফেলা যায়নি।'),
        );
      } finally {
        if (draftActionGenRef.current === gen && !controller.signal.aborted) {
          setDraftBusyId(null);
        }
      }
    },
    [accessToken, canEditDrafts, draftBusyId, loadDrafts],
  );

  const handleRestoreDraft = useCallback(
    async (draft: ServerPurchaseDraft) => {
      if (!accessToken || !canEditDrafts || draftBusyId) return;
      draftActionAbortRef.current?.abort();
      const controller = new AbortController();
      draftActionAbortRef.current = controller;
      const gen = ++draftActionGenRef.current;

      setDraftBusyId(draft.id);
      setDraftsError(null);
      setDraftActionNotice(null);
      try {
        await restorePurchaseDraft(accessToken, draft.id, { expectedVersion: draft.version }, controller.signal);
        if (draftActionGenRef.current !== gen || controller.signal.aborted) return;
        setDraftActionNotice(
          textRef.current(
            `Restored draft "${draft.label}" to active drafts.`,
            `"${draft.label}" ড্রাফট পুনরুদ্ধার করা হয়েছে।`,
          ),
        );
        void loadDrafts('deleted');
      } catch (err: unknown) {
        if (draftActionGenRef.current !== gen || controller.signal.aborted) return;
        setDraftsError(
          err instanceof ApiError
            ? err.message
            : textRef.current('Failed to restore draft.', 'ড্রাফট পুনরুদ্ধার করা যায়নি।'),
        );
      } finally {
        if (draftActionGenRef.current === gen && !controller.signal.aborted) {
          setDraftBusyId(null);
        }
      }
    },
    [accessToken, canEditDrafts, draftBusyId, loadDrafts],
  );

  // Account map for MOD-005 Cash Session ON checks
  const accountsByCode = useMemo(() => {
    const map = new Map<string, ServerMoneyAccount>();
    for (const acc of accounts) map.set(wireMoneyAccountCode(acc), acc);
    return map;
  }, [accounts]);

  const landedCashDrawerBlocked = useMemo(() => {
    if (!cash?.enabled || cash?.sessionOpen) return false;
    if (!lcPaidAccountCode) return false;
    const acc = accountsByCode.get(lcPaidAccountCode);
    return Boolean(acc && acc.type === 'CASH' && acc.isDrawer);
  }, [cash, lcPaidAccountCode, accountsByCode]);

  const returnReceivedMinor = parseTakaInputToMinor(returnReceivedText) ?? 0;
  const returnCashDrawerBlocked = useMemo(() => {
    if (!cash?.enabled || cash?.sessionOpen) return false;
    if (returnReceivedMinor <= 0 || !returnAccountCode) return false;
    const acc = accountsByCode.get(returnAccountCode);
    return Boolean(acc && acc.type === 'CASH' && acc.isDrawer);
  }, [cash, returnReceivedMinor, returnAccountCode, accountsByCode]);

  // Open Add-Later Landed Cost Dialog
  const openLandedCostDialog = useCallback(() => {
    if (!detail) return;
    setLcCategory('TRANSPORT');
    setLcMethod('BY_VALUE');
    setLcAmountText('');
    setLcBusinessDate(todayLocalIso());
    setLcPaidAccountCode('');
    setLcDescription('');
    setLcManualAllocations({});
    setLcOperationId(generateOperationId());
    setLcBusy(false);
    setLcError(null);
    setLandedDialogOpen(true);
  }, [detail]);

  const handleSubmitLandedCost = useCallback(async () => {
    if (!accessToken || !detail || !canLanded || lcBusy) return;
    setLcError(null);

    const amountMinor = parseTakaInputToMinor(lcAmountText);
    if (amountMinor === null || amountMinor <= 0) {
      setLcError(textRef.current('Enter a valid positive landed cost amount.', 'সঠিক অতিরিক্ত খরচের পরিমাণ দিন।'));
      return;
    }
    if (lcBusinessDate && !isValidDateStr(lcBusinessDate)) {
      setLcError(textRef.current('Enter a valid date.', 'সঠিক তারিখ দিন।'));
      return;
    }
    if (landedCashDrawerBlocked) {
      setLcError(
        textRef.current(
          'Cash Session is ON and closed. Open Cash Day before paying landed cost from cash drawer.',
          'ক্যাশ সেশন চালু কিন্তু বন্ধ। ক্যাশ ড্রয়ার থেকে খরচ দিতে আগে ক্যাশ ডে খুলুন।',
        ),
      );
      return;
    }

    let allocations: Array<{ purchaseLineId: string; amountMinor: number }> | undefined;
    if (lcMethod === 'MANUAL') {
      allocations = [];
      let sum = 0;
      for (const line of detail.lines) {
        const parsed = parseTakaInputToMinor(lcManualAllocations[line.id] ?? '0');
        if (parsed === null || parsed < 0) {
          setLcError(
            textRef.current(
              `Enter a valid allocation amount for "${line.productName}".`,
              `"${line.productName}"-এর সঠিক ম্যানুয়াল ভাগ দিন।`,
            ),
          );
          return;
        }
        allocations.push({ purchaseLineId: line.id, amountMinor: parsed });
        sum += parsed;
      }
      if (sum !== amountMinor) {
        setLcError(
          textRef.current(
            `Manual allocations (${formatTaka(sum)}) must equal ${formatTaka(amountMinor)}.`,
            `ম্যানুয়াল যোগফল (${formatTaka(sum)}) মোট খরচের (${formatTaka(amountMinor)}) সমান হতে হবে।`,
          ),
        );
        return;
      }
    }

    landedAbortRef.current?.abort();
    const controller = new AbortController();
    landedAbortRef.current = controller;
    const gen = ++landedGenRef.current;

    setLcBusy(true);
    try {
      const updated = await addConnectedPurchaseLandedCost(
        accessToken,
        detail.id,
        {
          category: lcCategory,
          method: lcMethod,
          amountMinor,
          businessDate: lcBusinessDate || undefined,
          description: lcDescription.trim() || undefined,
          paidAccountCode: lcPaidAccountCode || undefined,
          allocations,
        },
        lcOperationId,
        controller.signal,
      );
      if (landedGenRef.current !== gen || controller.signal.aborted) return;
      setDetail(updated.data);
      setLandedDialogOpen(false);
      setLcOperationId(generateOperationId());
      setDetailNotice(
        textRef.current(
          `Added landed cost (${formatTaka(amountMinor)}) to ${updated.data.number}.`,
          `${updated.data.number} বিলে অতিরিক্ত খরচ (${formatTaka(amountMinor)}) যুক্ত হয়েছে।`,
        ),
      );
      void loadBills();
      void cashRefreshRef.current?.().catch(() => undefined);
    } catch (err: unknown) {
      if (landedGenRef.current !== gen || controller.signal.aborted) return;
      setLcError(
        err instanceof ApiError
          ? err.message
          : textRef.current('Failed to add landed cost.', 'অতিরিক্ত খরচ যুক্ত করা যায়নি।'),
      );
    } finally {
      if (landedGenRef.current === gen && !controller.signal.aborted) {
        setLcBusy(false);
      }
    }
  }, [
    accessToken,
    detail,
    canLanded,
    lcBusy,
    lcAmountText,
    lcBusinessDate,
    landedCashDrawerBlocked,
    lcMethod,
    lcManualAllocations,
    lcCategory,
    lcDescription,
    lcPaidAccountCode,
    lcOperationId,
    loadBills,
  ]);

  // Open & Submit Void Purchase
  const handleVoidPurchase = useCallback(async () => {
    if (!accessToken || !detail || !canVoid || voidBusy) return;
    const trimmed = voidReason.trim();
    if (!trimmed || trimmed.length > 500) {
      setVoidError(textRef.current('Enter a reason (1–500 characters).', 'কারণ লিখুন (১–৫০০ অক্ষর)।'));
      return;
    }

    voidAbortRef.current?.abort();
    const controller = new AbortController();
    voidAbortRef.current = controller;
    const gen = ++voidGenRef.current;

    setVoidBusy(true);
    setVoidError(null);
    try {
      const updated = await voidConnectedPurchase(
        accessToken,
        detail.id,
        { expectedVersion: detail.version, reason: trimmed },
        controller.signal,
      );
      if (voidGenRef.current !== gen || controller.signal.aborted) return;
      setDetail(updated.data);
      setVoidDialogOpen(false);
      setVoidReason('');
      setDetailNotice(
        textRef.current(
          `Purchase ${updated.data.number} has been voided and stock/journal reversed.`,
          `ক্রয় বিল ${updated.data.number} বাতিল করা হয়েছে এবং স্টক ও হিসাব রিভার্স হয়েছে।`,
        ),
      );
      void loadBills();
      void cashRefreshRef.current?.().catch(() => undefined);
    } catch (err: unknown) {
      if (voidGenRef.current !== gen || controller.signal.aborted) return;
      setVoidError(
        err instanceof ApiError
          ? err.message
          : textRef.current('Failed to void purchase bill.', 'ক্রয় বিল বাতিল করা যায়নি।'),
      );
    } finally {
      if (voidGenRef.current === gen && !controller.signal.aborted) {
        setVoidBusy(false);
      }
    }
  }, [accessToken, detail, canVoid, voidBusy, voidReason, loadBills]);

  // Open Create Purchase Return Dialog & load returnable state
  const openReturnDialog = useCallback(async () => {
    if (!accessToken || !detail || !canReturnCreate) return;
    returnableAbortRef.current?.abort();
    const controller = new AbortController();
    returnableAbortRef.current = controller;
    const gen = ++returnableGenRef.current;

    setReturnDialogOpen(true);
    setReturnable(null);
    setReturnableLoading(true);
    setReturnQtyMap({});
    setReturnReason('DAMAGED');
    setReturnDate(todayLocalIso());
    setReturnNote('');
    setReturnReceivedText('0');
    setReturnOperationId(generateOperationId());
    setReturnBusy(false);
    setReturnError(null);

    try {
      const res = await readReturnablePurchase(accessToken, detail.id, controller.signal);
      if (returnableGenRef.current !== gen || controller.signal.aborted) return;
      setReturnable(res.data);
      const initMap: Record<string, string> = {};
      for (const l of res.data.lines) initMap[l.purchaseLineId] = '0';
      setReturnQtyMap(initMap);
    } catch (err: unknown) {
      if (returnableGenRef.current !== gen || controller.signal.aborted) return;
      setReturnError(
        err instanceof ApiError
          ? err.message
          : textRef.current('Failed to load returnable quantities.', 'ফেরতযোগ্য পরিমাণ লোড করা যায়নি।'),
      );
    } finally {
      if (returnableGenRef.current === gen && !controller.signal.aborted) {
        setReturnableLoading(false);
      }
    }
  }, [accessToken, detail, canReturnCreate]);

  // Live return value preview (track hasAnyInput so malformed qty keeps submit clickable to surface clear error)
  const returnPreview = useMemo(() => {
    if (!returnable) return { totalValueMinor: 0, selectedCount: 0, hasAnyInput: false };
    let totalValueMinor = 0;
    let selectedCount = 0;
    let hasAnyInput = false;
    for (const line of returnable.lines) {
      const raw = (returnQtyMap[line.purchaseLineId] ?? '').trim();
      if (raw && raw !== '0') hasAnyInput = true;
      const qtyMilli = parseQtyInputToMilli(raw || '0') ?? 0;
      if (qtyMilli > 0) {
        selectedCount += 1;
        totalValueMinor += computePurchaseReturnLineValue(line, qtyMilli);
      }
    }
    return { totalValueMinor, selectedCount, hasAnyInput };
  }, [returnable, returnQtyMap]);

  const handleSubmitPurchaseReturn = useCallback(async () => {
    if (!accessToken || !returnable || !canReturnCreate || returnBusy) return;
    setReturnError(null);

    if (returnDate && !isValidDateStr(returnDate)) {
      setReturnError(textRef.current('Enter a valid return date.', 'সঠিক ফেরতের তারিখ দিন।'));
      return;
    }

    const linesToReturn: Array<{ purchaseLineId: string; qty: number }> = [];
    for (const line of returnable.lines) {
      const raw = (returnQtyMap[line.purchaseLineId] ?? '').trim();
      if (!raw || raw === '0') continue;
      const qtyMilli = parseQtyInputToMilli(raw);
      if (qtyMilli === null || qtyMilli < 0) {
        setReturnError(
          textRef.current(
            `Enter a valid return quantity for "${line.productName}".`,
            `"${line.productName}"-এর সঠিক ফেরত পরিমাণ দিন।`,
          ),
        );
        return;
      }
      if (qtyMilli === 0) continue;
      const maxAllowed = Math.min(line.qtyReturnable, line.qtyRemainingInLot);
      if (qtyMilli > maxAllowed) {
        setReturnError(
          textRef.current(
            `Return qty for "${line.productName}" exceeds max returnable (${formatQtyMilli(maxAllowed)} ${line.unitName}).`,
            `"${line.productName}"-এর ফেরত পরিমাণ সর্বোচ্চ সীমা (${formatQtyMilli(maxAllowed)} ${line.unitName}) ছাড়িয়ে গেছে।`,
          ),
        );
        return;
      }
      linesToReturn.push({ purchaseLineId: line.purchaseLineId, qty: qtyMilli });
    }

    if (linesToReturn.length === 0) {
      setReturnError(textRef.current('Enter a return quantity for at least one line.', 'কমপক্ষে একটি পণ্যের ফেরত পরিমাণ দিন।'));
      return;
    }

    const receivedMinor = parseTakaInputToMinor(returnReceivedText);
    if (receivedMinor === null || receivedMinor < 0) {
      setReturnError(textRef.current('Enter a valid refund received amount.', 'সঠিক রিফান্ড পরিমাণ দিন।'));
      return;
    }
    if (receivedMinor > returnPreview.totalValueMinor) {
      setReturnError(
        textRef.current(
          `Refund received (${formatTaka(receivedMinor)}) cannot exceed return value (${formatTaka(returnPreview.totalValueMinor)}).`,
          `প্রাপ্ত রিফান্ড (${formatTaka(receivedMinor)}) মোট ফেরত মূল্যের (${formatTaka(returnPreview.totalValueMinor)}) বেশি হতে পারে না।`,
        ),
      );
      return;
    }
    if (receivedMinor > 0 && !returnAccountCode) {
      setReturnError(textRef.current('Select a receipt account for the refund.', 'রিফান্ড গ্রহণের অ্যাকাউন্ট নির্বাচন করুন।'));
      return;
    }
    if (returnCashDrawerBlocked) {
      setReturnError(
        textRef.current(
          'Cash Session is ON and closed. Open Cash Day before receiving a cash drawer refund.',
          'ক্যাশ সেশন চালু কিন্তু বন্ধ। ক্যাশ ড্রয়ারে রিফান্ড নিতে আগে ক্যাশ ডে খুলুন।',
        ),
      );
      return;
    }

    returnSubmitAbortRef.current?.abort();
    const controller = new AbortController();
    returnSubmitAbortRef.current = controller;
    const gen = ++returnSubmitGenRef.current;

    setReturnBusy(true);
    try {
      const created = await postConnectedPurchaseReturn(
        accessToken,
        {
          purchaseId: returnable.purchaseId,
          businessDate: returnDate || undefined,
          reason: returnReason,
          note: returnNote.trim() || undefined,
          receivedMinor,
          receiptAccountCode: receivedMinor > 0 ? returnAccountCode : null,
          lines: linesToReturn,
        },
        returnOperationId,
        controller.signal,
      );
      if (returnSubmitGenRef.current !== gen || controller.signal.aborted) return;
      setReturnDialogOpen(false);
      setReturnOperationId(generateOperationId());
      setDetailNotice(
        textRef.current(
          `Posted Purchase Return ${created.data.number} (${formatTaka(created.data.returnValueMinor)}).`,
          `ক্রয় ফেরত ${created.data.number} (${formatTaka(created.data.returnValueMinor)}) পোস্ট হয়েছে।`,
        ),
      );
      void openPurchaseDetail(returnable.purchaseId, true);
      void loadBills();
      if (canReturnsView) void loadReturns();
      void cashRefreshRef.current?.().catch(() => undefined);
    } catch (err: unknown) {
      if (returnSubmitGenRef.current !== gen || controller.signal.aborted) return;
      setReturnError(
        err instanceof ApiError
          ? err.message
          : textRef.current('Failed to post purchase return.', 'ক্রয় ফেরত পোস্ট করা যায়নি।'),
      );
    } finally {
      if (returnSubmitGenRef.current === gen && !controller.signal.aborted) {
        setReturnBusy(false);
      }
    }
  }, [
    accessToken,
    returnable,
    canReturnCreate,
    returnBusy,
    returnDate,
    returnQtyMap,
    returnReceivedText,
    returnPreview.totalValueMinor,
    returnAccountCode,
    returnCashDrawerBlocked,
    returnReason,
    returnNote,
    returnOperationId,
    openPurchaseDetail,
    loadBills,
    canReturnsView,
    loadReturns,
  ]);

  if (!hasAccess) {
    return (
      <section
        data-connected-purchases-denied=""
        className="mx-auto max-w-2xl rounded-xl border border-border bg-card p-6 text-center shadow-card"
      >
        <ReceiptText className="mx-auto mb-2 size-8 text-ink-400" aria-hidden="true" />
        <h1 className="text-base font-semibold text-ink">
          {text('Purchases access required', 'ক্রয় মডিউলের অনুমতি প্রয়োজন')}
        </h1>
        <p className="mt-1 text-[13px] text-ink-500">
          {text(
            'Your role does not include permission to view or create purchases.',
            'আপনার রোলে ক্রয় বিল দেখার বা তৈরি করার অনুমতি নেই।',
          )}
        </p>
      </section>
    );
  }

  return (
    <section
      data-connected-purchases=""
      aria-label={text('Purchases & Returns', 'ক্রয় ও ক্রয় ফেরত')}
      className="mx-auto max-w-6xl space-y-4"
    >
      <PageHeader
        title={text('Purchases & Returns', 'ক্রয় ও ক্রয় ফেরত')}
        description={text(
          'Manage supplier bills, 30-day non-posting purchase drafts, landed costs, voids, and supplier returns.',
          'সরবরাহকারী বিল, ৩০ দিনের ক্রয় ড্রাফট, অতিরিক্ত খরচ, বাতিল ও ক্রয় ফেরত পরিচালনা করুন।',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canCreate && (
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                data-purchases-new-btn=""
                onClick={() => navigate('/app/purchases/new')}
              >
                <Plus className="size-4" aria-hidden="true" />
                {text('New Purchase', 'নতুন ক্রয়')}
              </Button>
            )}
          </div>
        }
      />

      {/* Tabs (only render tablist when at least one list tab is accessible) */}
      {canBills || canViewDrafts || canReturnsView ? (
        <div role="tablist" className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
          {canBills && (
            <Button
              type="button"
              role="tab"
              aria-selected={activeTab === 'bills'}
              variant={activeTab === 'bills' ? 'default' : 'outline'}
              size="sm"
              data-purchases-tab="bills"
              onClick={() => setActiveTab('bills')}
            >
              {text('Purchase Bills', 'ক্রয় বিল')}
            </Button>
          )}
          {canViewDrafts && (
            <Button
              type="button"
              role="tab"
              aria-selected={activeTab === 'drafts'}
              variant={activeTab === 'drafts' ? 'default' : 'outline'}
              size="sm"
              className="gap-1.5"
              data-purchases-tab="drafts"
              onClick={() => setActiveTab('drafts')}
            >
              <FileClock className="size-3.5" aria-hidden="true" />
              {text('Drafts & 30d Bin', 'ড্রাফট ও রিসাইকেল বিন')}
            </Button>
          )}
          {canReturnsView && (
            <Button
              type="button"
              role="tab"
              aria-selected={activeTab === 'returns'}
              variant={activeTab === 'returns' ? 'default' : 'outline'}
              size="sm"
              className="gap-1.5"
              data-purchases-tab="returns"
              onClick={() => setActiveTab('returns')}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              {text('Purchase Returns', 'ক্রয় ফেরত')}
            </Button>
          )}
        </div>
      ) : (
        <div
          data-purchases-create-only=""
          className="rounded-xl border border-border bg-card p-6 text-center shadow-card space-y-2"
        >
          <p className="text-[13px] text-ink-600">
            {text(
              'Your role can create new purchase bills, while purchase history viewing is restricted.',
              'আপনার রোলে নতুন ক্রয় বিল তৈরি করা যাবে, তবে পুরোনো বিল তালিকা দেখার অনুমতি নেই।',
            )}
          </p>
          {canCreate && (
            <Button type="button" size="sm" onClick={() => navigate('/app/purchases/new')}>
              <Plus className="mr-1.5 size-4" aria-hidden="true" />
              {text('Create New Purchase', 'নতুন ক্রয় বিল তৈরি করুন')}
            </Button>
          )}
        </div>
      )}

      {/* ===================== TAB 1: PURCHASE BILLS ===================== */}
      {activeTab === 'bills' && canBills && (
        <div className="space-y-4">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Purchase Bills', 'মোট ক্রয় বিল')}</div>
              <div className="mt-1 text-lg font-semibold text-ink" data-purchases-kpi-count="">
                {billsSummary ? billsSummary.purchaseCount : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Period Total', 'মোট ক্রয় মূল্য')}</div>
              <div className="mt-1 text-lg font-semibold text-ink" data-purchases-kpi-total="">
                {canSeeCosts && billsSummary?.periodTotalMinor !== undefined
                  ? formatTaka(billsSummary.periodTotalMinor)
                  : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Unpaid Due', 'মোট বকেয়া')}</div>
              <div className="mt-1 text-lg font-semibold text-amber-700" data-purchases-kpi-unpaid="">
                {canSeeCosts && billsSummary?.unpaidTotalMinor !== undefined
                  ? formatTaka(billsSummary.unpaidTotalMinor)
                  : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Overdue', 'মেয়াদোত্তীর্ণ বকেয়া')}</div>
              <div className="mt-1 text-lg font-semibold text-rose-700" data-purchases-kpi-overdue="">
                {canSeeCosts && billsSummary?.overdueTotalMinor !== undefined
                  ? formatTaka(billsSummary.overdueTotalMinor)
                  : '—'}
              </div>
            </div>
          </div>

          {/* Filter Toolbar */}
          <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
            <form
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12"
              onSubmit={(e) => {
                e.preventDefault();
                setAppliedSearch(searchInput);
              }}
            >
              <div className="relative lg:col-span-3">
                <Search
                  className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-400"
                  aria-hidden="true"
                />
                <Input
                  data-purchases-search=""
                  value={searchInput}
                  maxLength={80}
                  placeholder={text('Bill #, supplier, ref…', 'বিল নং, সরবরাহকারী…')}
                  className="pl-9"
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>

              <div className="lg:col-span-2">
                <AppSelect
                  label={text('Filter by supplier', 'সরবরাহকারী ফিল্টার')}
                  value={supplierFilter}
                  options={[
                    { value: 'ALL', label: text('All Suppliers', 'সব সরবরাহকারী') },
                    ...suppliers.map((s) => ({ value: s.id, label: s.name })),
                  ]}
                  onChange={setSupplierFilter}
                />
              </div>

              <div className="lg:col-span-2">
                <AppSelect
                  label={text('Filter by settlement', 'অবস্থা ফিল্টার')}
                  value={settlementFilter}
                  options={[
                    { value: 'ALL', label: text('All Settlement', 'সব অবস্থা') },
                    { value: 'UNPAID', label: text('Unpaid / Due', 'বকেয়া') },
                    { value: 'PAID', label: text('Paid', 'পরিশোধিত') },
                  ]}
                  onChange={(v) => setSettlementFilter(v as 'ALL' | 'UNPAID' | 'PAID')}
                />
              </div>

              <div className="lg:col-span-2">
                <Input
                  type="date"
                  aria-label={text('From Date', 'শুরুর তারিখ')}
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                />
              </div>

              <div className="lg:col-span-2">
                <Input
                  type="date"
                  aria-label={text('To Date', 'শেষের তারিখ')}
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                />
              </div>

              <div className="flex items-center gap-1.5 lg:col-span-1">
                <Button type="submit" size="sm" className="w-full">
                  {text('Go', 'খুঁজুন')}
                </Button>
              </div>
            </form>
          </div>

          {billsError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
              {billsError}
            </div>
          )}

          {/* Purchase Bills Table */}
          <div className="rounded-xl border border-border bg-card shadow-card overflow-hidden">
            {billsLoading ? (
              <div className="p-8 text-center text-[13px] text-ink-500">
                {text('Loading purchase bills…', 'ক্রয় বিল লোড হচ্ছে…')}
              </div>
            ) : bills.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-ink-500">
                {text('No purchase bills match the current filters.', 'কোনো ক্রয় বিল পাওয়া যায়নি।')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle/60 text-[12px] font-medium text-ink-500">
                      <th className="px-3 py-2.5">{text('Bill #', 'বিল নং')}</th>
                      <th className="px-3 py-2.5">{text('Supplier', 'সরবরাহকারী')}</th>
                      <th className="px-3 py-2.5">{text('Date', 'তারিখ')}</th>
                      <th className="px-3 py-2.5">{text('Items', 'আইটেম')}</th>
                      {canSeeCosts && <th className="px-3 py-2.5 text-right">{text('Total', 'মোট')}</th>}
                      {canSeeCosts && <th className="px-3 py-2.5 text-right">{text('Due', 'বকেয়া')}</th>}
                      <th className="px-3 py-2.5">{text('Status', 'অবস্থা')}</th>
                      <th className="px-3 py-2.5 text-right">{text('Action', 'অ্যাকশন')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {bills.map((row) => (
                      <tr
                        key={row.id}
                        data-purchase-row={row.number}
                        className="hover:bg-surface-hover/50 transition-colors"
                      >
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-ink">{row.number}</div>
                          {row.supplierBillRef && (
                            <div data-table-helper="" className="text-[11px] text-ink-500">
                              Ref: {row.supplierBillRef}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-ink">{row.supplierName}</td>
                        <td className="px-3 py-2.5">
                          <div className="text-ink">{row.businessDate}</div>
                          {row.dueDate && (
                            <div data-table-helper="" className={`text-[11px] ${row.overdue ? 'text-rose-600' : 'text-ink-500'}`}>
                              {text('Due', 'পরিশোধ')}: {row.dueDate}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-ink-700">{row.lineCount}</td>
                        {canSeeCosts && (
                          <td className="px-3 py-2.5 text-right font-medium text-ink">
                            {row.grandTotalMinor !== undefined ? formatTaka(row.grandTotalMinor) : '—'}
                          </td>
                        )}
                        {canSeeCosts && (
                          <td className="px-3 py-2.5 text-right font-medium text-amber-700">
                            {row.dueMinor !== undefined ? formatTaka(row.dueMinor) : '—'}
                          </td>
                        )}
                        <td className="px-3 py-2.5">
                          <StatusBadge tone={row.status === 'VOIDED' ? 'danger' : row.overdue ? 'warning' : 'success'}>
                            {row.status}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="gap-1"
                            data-purchase-view={row.number}
                            onClick={() => void openPurchaseDetail(row.id)}
                          >
                            <Eye className="size-3.5" aria-hidden="true" />
                            {text('View', 'দেখুন')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {billsNextCursor && (
              <div className="border-t border-border p-3 text-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={billsLoadingMore}
                  onClick={() => void loadBills(billsNextCursor)}
                >
                  {billsLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load More', 'আরো দেখুন')}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== TAB 2: DRAFTS & 30-DAY RECYCLE BIN ===================== */}
      {activeTab === 'drafts' && canViewDrafts && (
        <div data-purchases-drafts-panel="" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={draftStateView === 'active' ? 'default' : 'outline'}
                data-drafts-filter="active"
                onClick={() => {
                  setDraftActionNotice(null);
                  setDraftStateView('active');
                }}
              >
                {text('Active Drafts', 'সক্রিয় ড্রাফট')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={draftStateView === 'deleted' ? 'default' : 'outline'}
                data-drafts-filter="deleted"
                onClick={() => {
                  setDraftActionNotice(null);
                  setDraftStateView('deleted');
                }}
              >
                {text('30-Day Recycle Bin', '৩০ দিনের রিসাইকেল বিন')}
              </Button>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void loadDrafts(draftStateView)}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {text('Refresh', 'রিফ্রেশ')}
            </Button>
          </div>

          {draftActionNotice && (
            <div
              role="status"
              data-drafts-action-notice=""
              className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-[13px] text-emerald-900"
            >
              {draftActionNotice}
            </div>
          )}

          {draftsError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
              {draftsError}
            </div>
          )}

          <div className="rounded-xl border border-border bg-card shadow-card overflow-hidden">
            {draftsLoading ? (
              <div className="p-8 text-center text-[13px] text-ink-500">
                {text('Loading purchase drafts…', 'ক্রয় ড্রাফট লোড হচ্ছে…')}
              </div>
            ) : drafts.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-ink-500">
                {draftStateView === 'active'
                  ? text('No active purchase drafts.', 'কোনো সক্রিয় ক্রয় ড্রাফট নেই।')
                  : text('Recycle bin is empty.', 'রিসাইকেল বিন খালি আছে।')}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle/60 text-[12px] font-medium text-ink-500">
                      <th className="px-3 py-2.5">{text('Label', 'ড্রাফটের নাম')}</th>
                      <th className="px-3 py-2.5">{text('Supplier', 'সরবরাহকারী')}</th>
                      <th className="px-3 py-2.5">{text('Items', 'আইটেম')}</th>
                      <th className="px-3 py-2.5 text-right">{text('Estimated Total', 'আনুমানিক মোট')}</th>
                      <th className="px-3 py-2.5">{text('Version / Date', 'ভার্সন / তারিখ')}</th>
                      {canEditDrafts && <th className="px-3 py-2.5 text-right">{text('Actions', 'অ্যাকশন')}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {drafts.map((d) => (
                      <tr key={d.id} data-purchase-draft-row={d.label}>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-ink">{d.label}</div>
                          {d.recoverableUntilEpochMs !== null && (
                            <div data-table-helper="" className="text-[11px] text-amber-700">
                              {text('Recoverable until', 'পুনরুদ্ধারের মেয়াদ')}:{' '}
                              {new Date(d.recoverableUntilEpochMs).toISOString().slice(0, 10)}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-ink-700">{d.supplierName ?? '—'}</td>
                        <td className="px-3 py-2.5 text-ink-700">{d.itemCount}</td>
                        <td className="px-3 py-2.5 text-right font-medium text-ink">
                          {formatTaka(d.grandTotalMinor)}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="text-ink">v{d.version}</div>
                          <div data-table-helper="" className="text-[11px] text-ink-500">
                            {d.businessDate}
                          </div>
                        </td>
                        {canEditDrafts && (
                          <td className="px-3 py-2.5 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {draftStateView === 'active' ? (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    data-draft-resume={d.label}
                                    onClick={() => navigate(`/app/purchases/new?draft=${d.id}`)}
                                  >
                                    {text('Resume', 'চালু করুন')}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="gap-1 text-rose-700"
                                    data-draft-recycle={d.label}
                                    disabled={draftBusyId === d.id}
                                    onClick={() => void handleRecycleDraft(d)}
                                  >
                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                    {text('Recycle', 'মুছুন')}
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  size="sm"
                                  className="gap-1"
                                  data-draft-restore={d.label}
                                  disabled={draftBusyId === d.id}
                                  onClick={() => void handleRestoreDraft(d)}
                                >
                                  <ArchiveRestore className="size-3.5" aria-hidden="true" />
                                  {text('Restore', 'পুনরুদ্ধার')}
                                </Button>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== TAB 3: PURCHASE RETURNS ===================== */}
      {activeTab === 'returns' && canReturnsView && (
        <div data-purchases-returns-panel="" className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Returns Loaded', 'ফেরত সংখ্যা')}</div>
              <div className="mt-1 text-lg font-semibold text-ink">{returnsList.length}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Total Return Value', 'মোট ফেরত মূল্য')}</div>
              <div className="mt-1 text-lg font-semibold text-ink">{formatTaka(returnsTotalValueMinor)}</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <div className="text-[11px] font-medium text-ink-500">{text('Refund Received', 'প্রাপ্ত রিফান্ড')}</div>
              <div className="mt-1 text-lg font-semibold text-teal-700">{formatTaka(returnsTotalReceivedMinor)}</div>
            </div>
          </div>

          {returnsError && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
              {returnsError}
            </div>
          )}

          <div className="rounded-xl border border-border bg-card shadow-card overflow-hidden">
            {returnsLoading ? (
              <div className="p-8 text-center text-[13px] text-ink-500">
                {text('Loading purchase returns…', 'ক্রয় ফেরতের ইতিহাস লোড হচ্ছে…')}
              </div>
            ) : returnsList.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-ink-500">
                {text(
                  'No purchase returns recorded yet. Open any posted purchase bill to create a return.',
                  'এখনো কোনো ক্রয় ফেরত নেই। ফেরত তৈরি করতে যেকোনো পোস্ট করা ক্রয় বিল খুলুন।',
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle/60 text-[12px] font-medium text-ink-500">
                      <th className="px-3 py-2.5">{text('Return #', 'ফেরত নং')}</th>
                      <th className="px-3 py-2.5">{text('Bill #', 'মূল বিল')}</th>
                      <th className="px-3 py-2.5">{text('Supplier', 'সরবরাহকারী')}</th>
                      <th className="px-3 py-2.5">{text('Reason', 'কারণ')}</th>
                      <th className="px-3 py-2.5 text-right">{text('Return Value', 'ফেরত মূল্য')}</th>
                      <th className="px-3 py-2.5 text-right">{text('Refund / Credit', 'রিফান্ড / সমন্বয়')}</th>
                      <th className="px-3 py-2.5 text-right">{text('Action', 'অ্যাকশন')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {returnsList.map((ret) => (
                      <tr key={ret.id} data-purchase-return-row={ret.number}>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-ink">{ret.number}</div>
                          <div data-table-helper="" className="text-[11px] text-ink-500">
                            {ret.businessDate}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-ink">{ret.purchaseNumber}</td>
                        <td className="px-3 py-2.5 text-ink">{ret.supplierName}</td>
                        <td className="px-3 py-2.5">
                          <StatusBadge tone="neutral">{ret.reason}</StatusBadge>
                        </td>
                        <td className="px-3 py-2.5 text-right font-medium text-ink">
                          {formatTaka(ret.returnValueMinor)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="text-teal-700 font-medium">{formatTaka(ret.receivedMinor)}</div>
                          <div data-table-helper="" className="text-[11px] text-ink-500">
                            {text('Credit', 'ক্রেডিট')}: {formatTaka(ret.creditMinor)}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedReturnDetail(ret)}
                          >
                            {text('Details', 'বিস্তারিত')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {returnsNextCursor && (
              <div className="border-t border-border p-3 text-center">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={returnsLoadingMore}
                  onClick={() => void loadReturns(returnsNextCursor)}
                >
                  {returnsLoadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load More', 'আরো দেখুন')}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===================== PURCHASE DETAIL DIALOG ===================== */}
      <Dialog
        open={detailOpen}
        onOpenChange={(open) => {
          if (!open) closePurchaseDetail();
        }}
      >
        <DialogContent className="max-w-4xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {detail ? `${detail.number} · ${detail.supplierName}` : text('Purchase Bill Detail', 'ক্রয় বিলের বিস্তারিত')}
            </DialogTitle>
          </DialogHeader>
          {detailLoading ? (
            <div className="py-8 text-center text-[13px] text-ink-500">
              {text('Loading purchase detail…', 'বিস্তারিত লোড হচ্ছে…')}
            </div>
          ) : detailError ? (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
              {detailError}
            </div>
          ) : detail ? (
            <div data-purchase-detail="" className="space-y-4 text-[13px]">
              {detailNotice && (
                <div
                  role="status"
                  data-purchase-detail-notice=""
                  className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-900"
                >
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  <span>{detailNotice}</span>
                </div>
              )}

              {/* Header & Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-subtle/50 p-3">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink">{detail.number}</span>
                    <StatusBadge tone={detail.status === 'VOIDED' ? 'danger' : 'success'}>
                      {detail.status}
                    </StatusBadge>
                    <span className="text-[11px] text-ink-500">v{detail.version}</span>
                  </div>
                  <div className="text-[12px] text-ink-600">
                    {detail.supplierName} · {detail.businessDate}
                    {detail.supplierBillRef ? ` · Ref: ${detail.supplierBillRef}` : ''}
                    {detail.dueDate ? ` · Due: ${detail.dueDate}` : ''}
                  </div>
                </div>

                {detail.status === 'POSTED' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canLanded && canSeeCosts && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1"
                        data-purchase-open-landed-cost=""
                        onClick={openLandedCostDialog}
                      >
                        <Truck className="size-3.5" aria-hidden="true" />
                        {text('Add Landed Cost', 'অতিরিক্ত খরচ যোগ')}
                      </Button>
                    )}
                    {canReturnCreate && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1"
                        data-purchase-open-return=""
                        onClick={() => void openReturnDialog()}
                      >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                        {text('Create Return', 'ক্রয় ফেরত')}
                      </Button>
                    )}
                    {canVoid && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="gap-1 text-rose-700"
                        data-purchase-open-void=""
                        onClick={() => {
                          setVoidReason('');
                          setVoidBusy(false);
                          setVoidError(null);
                          setVoidDialogOpen(true);
                        }}
                      >
                        <Ban className="size-3.5" aria-hidden="true" />
                        {text('Void Bill', 'বাতিল করুন')}
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {/* Dual-Gated Cost Summary */}
              {canSeeCosts && detail.grandTotalMinor !== undefined && (
                <div
                  data-purchase-detail-costs=""
                  className="grid grid-cols-2 gap-2 sm:grid-cols-5 rounded-lg border border-border bg-card p-3"
                >
                  <div>
                    <div className="text-[11px] text-ink-500">{text('Items', 'পণ্য')}</div>
                    <div className="font-medium text-ink">
                      {detail.itemsTotalMinor !== undefined ? formatTaka(detail.itemsTotalMinor) : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-500">{text('Discount', 'ডিসকাউন্ট')}</div>
                    <div className="font-medium text-ink">
                      {detail.discountMinor !== undefined ? formatTaka(detail.discountMinor) : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-500">{text('Landed Costs', 'অতিরিক্ত খরচ')}</div>
                    <div className="font-medium text-ink" data-purchase-detail-extra-cost="">
                      {detail.extraCostMinor !== undefined ? formatTaka(detail.extraCostMinor) : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-500">{text('Supplier Total', 'বিল মোট')}</div>
                    <div className="font-semibold text-ink">{formatTaka(detail.grandTotalMinor)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-ink-500">{text('Paid / Due', 'পরিশোধ / বকেয়া')}</div>
                    <div className="font-medium text-ink">
                      {detail.paidMinor !== undefined ? formatTaka(detail.paidMinor) : '—'} /{' '}
                      <span className="text-amber-700">
                        {detail.dueMinor !== undefined ? formatTaka(detail.dueMinor) : '—'}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Lines Table */}
              <div className="overflow-x-auto rounded-lg border border-border">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle/60 text-[12px] font-medium text-ink-500">
                      <th className="px-3 py-2">{text('Product', 'পণ্য')}</th>
                      <th className="px-3 py-2 text-right">{text('Base Qty', 'পরিমাণ')}</th>
                      <th className="px-3 py-2">{text('Expiry', 'মেয়াদ')}</th>
                      {canSeeCosts && <th className="px-3 py-2 text-right">{text('Unit Cost', 'ক্রয় দর')}</th>}
                      {canSeeCosts && <th className="px-3 py-2 text-right">{text('Landed Share', 'অতিরিক্ত')}</th>}
                      {canSeeCosts && <th className="px-3 py-2 text-right">{text('Actual Cost/Unit', 'প্রকৃত দর')}</th>}
                      {canSeeCosts && <th className="px-3 py-2 text-right">{text('Line Total', 'মোট')}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {detail.lines.map((line) => (
                      <tr key={line.id}>
                        <td className="px-3 py-2">
                          <div className="font-medium text-ink">{line.productName}</div>
                          <div data-table-helper="" className="text-[11px] text-ink-500">
                            Lot: {line.lotId.slice(-8)}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right text-ink">
                          {formatQtyMilli(line.qty)} {line.unitName}
                        </td>
                        <td className="px-3 py-2 text-ink-600">{line.expiryDate ?? '—'}</td>
                        {canSeeCosts && (
                          <td className="px-3 py-2 text-right text-ink">
                            {line.unitPriceMinor !== undefined ? formatTaka(line.unitPriceMinor) : '—'}
                          </td>
                        )}
                        {canSeeCosts && (
                          <td className="px-3 py-2 text-right text-ink-600">
                            {line.extraCostShareMinor !== undefined ? formatTaka(line.extraCostShareMinor) : '—'}
                          </td>
                        )}
                        {canSeeCosts && (
                          <td className="px-3 py-2 text-right font-medium text-teal-700">
                            {line.actualUnitCost !== undefined ? `৳${formatActualUnitCost(line.actualUnitCost)}` : '—'}
                          </td>
                        )}
                        {canSeeCosts && (
                          <td className="px-3 py-2 text-right font-medium text-ink">
                            {line.lineTotalMinor !== undefined ? formatTaka(line.lineTotalMinor) : '—'}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Landed Costs List (cost-gated) */}
              {canSeeCosts && detail.landedCosts && detail.landedCosts.length > 0 && (
                <div data-purchase-detail-landed-list="" className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-ink-700">
                    {text('Landed Costs', 'অতিরিক্ত খরচসমূহ')} ({detail.landedCosts.length})
                  </h3>
                  <div className="space-y-1.5">
                    {detail.landedCosts.map((lc) => (
                      <div
                        key={lc.id}
                        data-purchase-landed-item={lc.category}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-subtle/40 px-3 py-2 text-[12px]"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone="neutral">{lc.category}</StatusBadge>
                          <span className="text-ink-600">{lc.method}</span>
                          {lc.addedLater && (
                            <StatusBadge tone="warning">{text('Added Later', 'পরে যুক্ত')}</StatusBadge>
                          )}
                          {lc.description && <span className="text-ink-700">· {lc.description}</span>}
                        </div>
                        <div className="text-right">
                          <span className="font-semibold text-ink">{formatTaka(lc.amountMinor)}</span>
                          <span className="ml-2 text-[11px] text-ink-500">
                            ({text('Inv', 'স্টক')}: {formatTaka(lc.inventoryShareMinor)}, {text('COGS', 'বিক্রিত')}:{' '}
                            {formatTaka(lc.cogsShareMinor)})
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Payments List (cost-gated) */}
              {canSeeCosts && detail.payments && detail.payments.length > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-ink-700">
                    {text('Payments Recorded', 'পরিশোধিত পেমেন্টসমূহ')} ({detail.payments.length})
                  </h3>
                  <div className="space-y-1">
                    {detail.payments.map((pay) => (
                      <div
                        key={pay.id}
                        className="flex items-center justify-between rounded-lg border border-border bg-surface-subtle/40 px-3 py-2 text-[12px]"
                      >
                        <span>
                          {pay.number} · {pay.accountName} · {pay.businessDate}
                        </span>
                        <span className="font-medium text-ink">{formatTaka(pay.amountMinor)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {detail.notes && (
                <div className="rounded-lg border border-border bg-surface-subtle/30 p-2.5 text-[12px] text-ink-700">
                  <strong>{text('Notes:', 'নোট:')}</strong> {detail.notes}
                </div>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* ===================== ADD LATER LANDED COST DIALOG ===================== */}
      <Dialog open={landedDialogOpen} onOpenChange={setLandedDialogOpen}>
        <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{text('Add Later Landed Cost', 'পরে অতিরিক্ত খরচ যুক্ত করুন')}</DialogTitle>
            <DialogDescription>
              {text(
                'Capitalizes into remaining lot inventory and expenses proportionally to COGS for any already-sold units.',
                'অবশিষ্ট স্টকের খরচে যুক্ত হবে এবং বিক্রি হয়ে যাওয়া অংশের খরচ COGS-এ সমন্বয় হবে।',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1 text-[13px]">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-600">{text('Category', 'ধরন')}</label>
                <AppSelect
                  label={text('Landed cost category', 'খরচের ধরন')}
                  value={lcCategory}
                  options={LANDED_CATEGORIES.map((c) => ({ value: c.value, label: text(c.en, c.bn) }))}
                  onChange={(v) => {
                    setLcCategory(v as PurchaseLandedCostCategory);
                    setLcOperationId(generateOperationId());
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-600">{text('Allocation Method', 'বণ্টন')}</label>
                <AppSelect
                  label={text('Allocation method', 'বণ্টন পদ্ধতি')}
                  value={lcMethod}
                  options={LANDED_METHODS.map((m) => ({ value: m.value, label: text(m.en, m.bn) }))}
                  onChange={(v) => {
                    setLcMethod(v as PurchaseLandedCostMethod);
                    setLcOperationId(generateOperationId());
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-600">{text('Amount (৳) *', 'পরিমাণ (৳) *')}</label>
                <Input
                  data-landed-later-amount=""
                  inputMode="decimal"
                  value={lcAmountText}
                  placeholder="0"
                  onChange={(e) => {
                    setLcAmountText(e.target.value);
                    setLcError(null);
                    setLcOperationId(generateOperationId());
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-600">{text('Date', 'তারিখ')}</label>
                <Input
                  type="date"
                  value={lcBusinessDate}
                  onChange={(e) => {
                    setLcBusinessDate(e.target.value);
                    setLcOperationId(generateOperationId());
                  }}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-600">{text('Paid From', 'পরিশোধের মাধ্যম')}</label>
              <AppSelect
                label={text('Paid from account', 'পরিশোধের মাধ্যম')}
                value={lcPaidAccountCode || '__ACCRUED__'}
                options={[
                  { value: '__ACCRUED__', label: text('Accrued on Supplier Bill (AP)', 'সরবরাহকারী বিলে যোগ (বকেয়া)') },
                  ...accounts.map((a) => ({
                    value: wireMoneyAccountCode(a),
                    label: `${a.name} (${a.type})`,
                  })),
                ]}
                onChange={(v) => {
                  setLcPaidAccountCode(v === '__ACCRUED__' ? '' : v);
                  setLcOperationId(generateOperationId());
                }}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-ink-600">{text('Description', 'বিবরণ')}</label>
              <Input
                data-landed-later-desc=""
                value={lcDescription}
                maxLength={200}
                placeholder={text('e.g. Unloading labour bill', 'যেমন খালাস মজুরি')}
                onChange={(e) => {
                  setLcDescription(e.target.value);
                  setLcOperationId(generateOperationId());
                }}
              />
            </div>

            {lcMethod === 'MANUAL' && detail && (
              <div className="rounded-lg border border-border bg-surface-subtle/40 p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-ink-700">{text('Manual Line Allocations', 'ম্যানুয়াল বণ্টন')}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const total = parseTakaInputToMinor(lcAmountText);
                      if (!total || detail.lines.length === 0) return;
                      const each = Math.floor(total / detail.lines.length);
                      let rem = total - each * detail.lines.length;
                      const next: Record<string, string> = {};
                      for (const l of detail.lines) {
                        const share = each + (rem > 0 ? 1 : 0);
                        if (rem > 0) rem -= 1;
                        next[l.id] = formatMinorToTakaInput(share);
                      }
                      setLcManualAllocations(next);
                      setLcOperationId(generateOperationId());
                    }}
                  >
                    {text('Auto-split', 'সমান ভাগ')}
                  </Button>
                </div>
                {detail.lines.map((line) => (
                  <div key={line.id} className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12px] text-ink-700">{line.productName}</span>
                    <Input
                      className="w-28"
                      inputMode="decimal"
                      value={lcManualAllocations[line.id] ?? '0'}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLcManualAllocations((prev) => ({ ...prev, [line.id]: val }));
                        setLcOperationId(generateOperationId());
                      }}
                    />
                  </div>
                ))}
              </div>
            )}

            {landedCashDrawerBlocked && (
              <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[12px] text-amber-900 space-y-1.5">
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
                  <span>{text('Cash Session is ON and closed. Open Cash Day first.', 'ক্যাশ সেশন বন্ধ। আগে ক্যাশ ডে খুলুন।')}</span>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => cash?.setOpen(true)}>
                  {text('Open Cash Day', 'ক্যাশ ডে খুলুন')}
                </Button>
              </div>
            )}

            {lcError && (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[12px] text-rose-800">
                {lcError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setLandedDialogOpen(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-landed-later-submit=""
              disabled={lcBusy || landedCashDrawerBlocked}
              onClick={() => void handleSubmitLandedCost()}
            >
              {lcBusy ? text('Saving…', 'সংরক্ষণ হচ্ছে…') : text('Post Landed Cost', 'খরচ যুক্ত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== CREATE PURCHASE RETURN DIALOG ===================== */}
      <Dialog open={returnDialogOpen} onOpenChange={setReturnDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {returnable
                ? text(`Purchase Return · ${returnable.number}`, `ক্রয় ফেরত · ${returnable.number}`)
                : text('Create Purchase Return', 'ক্রয় ফেরত তৈরি করুন')}
            </DialogTitle>
          </DialogHeader>
          {returnableLoading ? (
            <div className="py-6 text-center text-[13px] text-ink-500">
              {text('Loading returnable lot quantities…', 'ফেরতযোগ্য স্টক লোড হচ্ছে…')}
            </div>
          ) : returnable ? (
            <div data-purchase-return-dialog="" className="space-y-3 text-[13px]">
              <div className="overflow-x-auto rounded-lg border border-border">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle/60 text-[12px] font-medium text-ink-500">
                      <th className="px-2.5 py-2">{text('Product', 'পণ্য')}</th>
                      <th className="px-2.5 py-2 text-right">{text('Received / Ret', 'গৃহীত / ফেরত')}</th>
                      <th className="px-2.5 py-2 text-right">{text('Max Returnable', 'সর্বোচ্চ ফেরত')}</th>
                      <th className="px-2.5 py-2 text-right">{text('Return Qty', 'ফেরত পরিমাণ')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {returnable.lines.map((line, idx) => {
                      const maxAllowed = Math.min(line.qtyReturnable, line.qtyRemainingInLot);
                      return (
                        <tr key={line.purchaseLineId}>
                          <td className="px-2.5 py-2 font-medium text-ink">{line.productName}</td>
                          <td className="px-2.5 py-2 text-right text-ink-600">
                            {formatQtyMilli(line.qtyReceived)} / {formatQtyMilli(line.qtyReturned)} {line.unitName}
                          </td>
                          <td className="px-2.5 py-2 text-right text-ink">
                            {formatQtyMilli(maxAllowed)} {line.unitName}
                          </td>
                          <td className="px-2.5 py-2 text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Input
                                data-purchase-return-qty={idx}
                                className="w-24 text-right"
                                inputMode="decimal"
                                disabled={maxAllowed <= 0}
                                value={returnQtyMap[line.purchaseLineId] ?? '0'}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setReturnQtyMap((prev) => ({ ...prev, [line.purchaseLineId]: val }));
                                  setReturnError(null);
                                  setReturnOperationId(generateOperationId());
                                }}
                              />
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={maxAllowed <= 0}
                                onClick={() => {
                                  setReturnQtyMap((prev) => ({
                                    ...prev,
                                    [line.purchaseLineId]: formatQtyMilli(maxAllowed),
                                  }));
                                  setReturnError(null);
                                  setReturnOperationId(generateOperationId());
                                }}
                              >
                                {text('Max', 'সব')}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-600">{text('Reason', 'কারণ')}</label>
                  <AppSelect
                    label={text('Return reason', 'ফেরতের কারণ')}
                    value={returnReason}
                    options={RETURN_REASONS.map((r) => ({ value: r.value, label: text(r.en, r.bn) }))}
                    onChange={(v) => {
                      setReturnReason(v as ServerPurchaseReturnReason);
                      setReturnOperationId(generateOperationId());
                    }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-600">{text('Return Date', 'তারিখ')}</label>
                  <Input
                    type="date"
                    value={returnDate}
                    onChange={(e) => {
                      setReturnDate(e.target.value);
                      setReturnOperationId(generateOperationId());
                    }}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-600">
                    {text('Immediate Refund Received (৳)', 'তাৎক্ষণিক প্রাপ্ত রিফান্ড (৳)')}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <Input
                      data-purchase-return-received=""
                      inputMode="decimal"
                      value={returnReceivedText}
                      onChange={(e) => {
                        setReturnReceivedText(e.target.value);
                        setReturnError(null);
                        setReturnOperationId(generateOperationId());
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={returnPreview.totalValueMinor === 0}
                      onClick={() => {
                        setReturnReceivedText(formatMinorToTakaInput(returnPreview.totalValueMinor));
                        setReturnOperationId(generateOperationId());
                      }}
                    >
                      {text('Full', 'পূর্ণ')}
                    </Button>
                  </div>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-600">
                    {text('Refund Receipt Account', 'রিফান্ড অ্যাকাউন্ট')}
                  </label>
                  <AppSelect
                    label={text('Refund receipt account', 'রিফান্ড অ্যাকাউন্ট')}
                    value={returnAccountCode}
                    disabled={returnReceivedMinor <= 0 || accounts.length === 0}
                    placeholder={text('Select account', 'অ্যাকাউন্ট বেছে নিন')}
                    options={accounts.map((a) => ({
                      value: wireMoneyAccountCode(a),
                      label: `${a.name} (${a.type})`,
                    }))}
                    onChange={(v) => {
                      setReturnAccountCode(v);
                      setReturnOperationId(generateOperationId());
                    }}
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-ink-600">{text('Note (optional)', 'নোট')}</label>
                <Input
                  data-purchase-return-note=""
                  value={returnNote}
                  maxLength={500}
                  placeholder={text('Optional return remark…', 'ফেরত সংক্রান্ত মন্তব্য…')}
                  onChange={(e) => {
                    setReturnNote(e.target.value);
                    setReturnOperationId(generateOperationId());
                  }}
                />
              </div>

              <div className="rounded-lg bg-surface-subtle/70 p-3 space-y-1 text-[12px]">
                <div className="flex justify-between">
                  <span className="text-ink-600">{text('Total Return Value', 'মোট ফেরত মূল্য')}</span>
                  <span className="font-semibold text-ink">{formatTaka(returnPreview.totalValueMinor)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-600">{text('Refund Received Now', 'প্রাপ্ত রিফান্ড')}</span>
                  <span className="font-medium text-teal-700">{formatTaka(returnReceivedMinor)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-600">{text('Credit to Supplier Payable', 'সরবরাহকারী বকেয়ায় সমন্বয়')}</span>
                  <span className="font-medium text-ink">
                    {formatTaka(Math.max(0, returnPreview.totalValueMinor - returnReceivedMinor))}
                  </span>
                </div>
              </div>

              {returnCashDrawerBlocked && (
                <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-[12px] text-amber-900 space-y-1.5">
                  <div className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
                    <span>{text('Cash Session is ON and closed. Open Cash Day to receive cash refund.', 'ক্যাশ সেশন বন্ধ। ক্যাশ রিফান্ড নিতে ক্যাশ ডে খুলুন।')}</span>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => cash?.setOpen(true)}>
                    {text('Open Cash Day', 'ক্যাশ ডে খুলুন')}
                  </Button>
                </div>
              )}

              {returnError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[12px] text-rose-800">
                  {returnError}
                </div>
              )}

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setReturnDialogOpen(false)}>
                  {text('Cancel', 'বাতিল')}
                </Button>
                <Button
                  type="button"
                  data-erp-workflow-action="complete"
                  data-purchase-return-submit=""
                  disabled={returnBusy || !returnPreview.hasAnyInput || returnCashDrawerBlocked}
                  onClick={() => void handleSubmitPurchaseReturn()}
                >
                  {returnBusy ? text('Posting Return…', 'ফেরত পোস্ট হচ্ছে…') : text('Confirm Purchase Return', 'ক্রয় ফেরত নিশ্চিত করুন')}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[13px] text-rose-800">
              {returnError ?? text('Could not load returnable items.', 'ফেরতযোগ্য আইটেম লোড করা যায়নি।')}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ===================== VOID PURCHASE DIALOG ===================== */}
      <Dialog open={voidDialogOpen} onOpenChange={setVoidDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Void Purchase Bill', 'ক্রয় বিল বাতিল করুন')}</DialogTitle>
            <DialogDescription>
              {text(
                'Reverses stock lots, supplier payable, and payment journals. Requires all received lot quantities to still be unconsumed.',
                'স্টক, সরবরাহকারী বকেয়া এবং পেমেন্ট রিভার্স হবে। গৃহীত স্টক অব্যবহৃত থাকতে হবে।',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1 text-[13px]">
            <div>
              <label htmlFor="purchase-void-reason" className="mb-1 block text-xs font-medium text-ink-600">
                {text('Void Reason *', 'বাতিলের কারণ *')}
              </label>
              <Input
                id="purchase-void-reason"
                data-purchase-void-reason=""
                value={voidReason}
                maxLength={500}
                placeholder={text('e.g. Duplicate supplier invoice entered', 'যেমন ডুপ্লিকেট বিল এন্ট্রি হয়েছে')}
                onChange={(e) => {
                  setVoidReason(e.target.value);
                  setVoidError(null);
                }}
              />
            </div>
            {voidError && (
              <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-[12px] text-rose-800">
                {voidError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setVoidDialogOpen(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-purchase-void-confirm=""
              disabled={voidBusy || !voidReason.trim()}
              onClick={() => void handleVoidPurchase()}
            >
              {voidBusy ? text('Voiding…', 'বাতিল হচ্ছে…') : text('Confirm Void', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ===================== RETURN DETAIL DIALOG ===================== */}
      <Dialog
        open={Boolean(selectedReturnDetail)}
        onOpenChange={(open) => {
          if (!open) setSelectedReturnDetail(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {selectedReturnDetail
                ? `${selectedReturnDetail.number} · ${selectedReturnDetail.purchaseNumber}`
                : text('Purchase Return Detail', 'ক্রয় ফেরতের বিস্তারিত')}
            </DialogTitle>
          </DialogHeader>
          {selectedReturnDetail && (
            <div className="space-y-3 text-[13px]">
              <div className="rounded-lg border border-border bg-surface-subtle/50 p-3 space-y-1">
                <div className="flex justify-between">
                  <span className="text-ink-500">{text('Supplier', 'সরবরাহকারী')}</span>
                  <span className="font-medium text-ink">{selectedReturnDetail.supplierName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-500">{text('Date & Reason', 'তারিখ ও কারণ')}</span>
                  <span className="text-ink">
                    {selectedReturnDetail.businessDate} · {selectedReturnDetail.reason}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-500">{text('Return Value', 'ফেরত মূল্য')}</span>
                  <span className="font-semibold text-ink">{formatTaka(selectedReturnDetail.returnValueMinor)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-500">{text('Refund Received', 'প্রাপ্ত রিফান্ড')}</span>
                  <span className="text-teal-700 font-medium">
                    {formatTaka(selectedReturnDetail.receivedMinor)}
                    {selectedReturnDetail.receiptAccountName ? ` (${selectedReturnDetail.receiptAccountName})` : ''}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-500">{text('Payable Credit', 'বকেয়া সমন্বয়')}</span>
                  <span className="text-ink">{formatTaka(selectedReturnDetail.creditMinor)}</span>
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-border">
                <table data-erp-table="" className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border bg-surface-subtle/60 text-[12px] font-medium text-ink-500">
                      <th className="px-3 py-2">{text('Product', 'পণ্য')}</th>
                      <th className="px-3 py-2 text-right">{text('Qty', 'পরিমাণ')}</th>
                      <th className="px-3 py-2 text-right">{text('Value', 'মূল্য')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-[13px]">
                    {selectedReturnDetail.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-2 font-medium text-ink">{l.productName}</td>
                        <td className="px-3 py-2 text-right text-ink">
                          {formatQtyMilli(l.qty)} {l.unitName}
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-ink">{formatTaka(l.valueMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedReturnDetail.note && (
                <div className="rounded-lg border border-border bg-surface-subtle/30 p-2.5 text-[12px] text-ink-700">
                  <strong>{text('Note:', 'নোট:')}</strong> {selectedReturnDetail.note}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
