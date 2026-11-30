import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Ban,
  Eye,
  Lock,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { Switch } from '../components/Switch';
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
import { useOptionalCashSession } from '../contexts/CashSessionContext';
import { useUiCopy } from '../i18n/useUiCopy';
import { businessToday } from '../utils/dateRange';
import { useSession } from './SessionProvider.tsx';
import { ApiError } from './errors.ts';
import { generateOperationId } from './operation.ts';
import { readMoneyAccounts, type ServerMoneyAccount } from './accounts.ts';
import { canViewAnyMoneyAccount, formatMinorBdt } from './money-writes.ts';
import {
  readSalesInvoices,
  type ServerSaleAgeing,
  type ServerSalesInvoiceRow,
  type ServerSalesInvoices,
} from './sales-invoices.ts';
import { readSalesInvoiceDetail, type ServerSaleDetail } from './sales-invoice-detail.ts';
import { readReturnableSale, type ReturnableSale } from './returns.ts';
import {
  readSalesReturnHistory,
  type SalesReturnReason,
  type ServerSalesReturn,
  type ServerSalesReturnHistory,
} from './sales-return-history.ts';
import {
  canCreateSale,
  canCreateSalesReturn,
  canViewSaleCosts,
  canViewSales,
  canViewSalesReturns,
  formatMinorToTakaInput,
  formatQtyMilli,
  hasAnySalesAccess,
  parseQtyInputToMilli,
  parseTakaInputToMinor,
  postConnectedSalesReturn,
  roundHalfUpDiv,
  voidConnectedSale,
  wireMoneyAccountCode as wireAccountCode,
} from './sales-writes.ts';

type SalesTab = 'invoices' | 'returns';
const EMPTY_PERMISSIONS: readonly string[] = [];

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.message) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function ageingBadgeStatus(age: ServerSaleAgeing): 'neutral' | 'warning' | 'danger' {
  if (age === 'NOT_DUE') return 'neutral';
  if (age === 'D1_30') return 'warning';
  return 'danger';
}

const RETURN_REASON_OPTIONS: Array<{ value: SalesReturnReason; label: string }> = [
  { value: 'DAMAGED', label: 'Damaged' },
  { value: 'WRONG_ITEM', label: 'Wrong Item' },
  { value: 'CHANGED_MIND', label: 'Changed Mind' },
  { value: 'EXTRA_QUANTITY', label: 'Extra Quantity' },
  { value: 'OTHER', label: 'Other' },
];

export function ConnectedSalesWorkspace() {
  const { snapshot } = useSession();
  const cash = useOptionalCashSession();
  const { text } = useUiCopy();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const isAuth = snapshot.status === 'authenticated';
  const identityKey = isAuth ? `${snapshot.tenantId}:${snapshot.userId}:${snapshot.epoch}` : '';
  const permissions = isAuth ? snapshot.permissions : EMPTY_PERMISSIONS;
  const tokenRef = useRef(isAuth ? snapshot.accessToken : '');
  tokenRef.current = isAuth ? snapshot.accessToken : '';
  const identityRef = useRef(identityKey);
  identityRef.current = identityKey;
  const textRef = useRef(text);
  textRef.current = text;

  const canSeeInvoices = canViewSales(permissions);
  const canSell = canCreateSale(permissions);
  const canReturn = canCreateSalesReturn(permissions);
  const canSeeReturns = canViewSalesReturns(permissions);
  const canSeeCosts = canViewSaleCosts(permissions);
  const canSeeMoney = canViewAnyMoneyAccount(permissions);
  const canAny = hasAnySalesAccess(permissions);

  const availableTabs = useMemo<SalesTab[]>(() => {
    const list: SalesTab[] = [];
    if (canSeeInvoices) list.push('invoices');
    if (canSeeReturns) list.push('returns');
    return list;
  }, [canSeeInvoices, canSeeReturns]);

  const rawTab = searchParams.get('tab');
  const requestedTab = (rawTab === 'return' ? 'returns' : rawTab) as SalesTab | null;
  const activeTab: SalesTab =
    requestedTab && availableTabs.includes(requestedTab)
      ? requestedTab
      : (availableTabs[0] ?? 'invoices');

  const setActiveTab = (tab: SalesTab) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  // Invoices list state
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [unpaidOnly, setUnpaidOnly] = useState(false);
  const [originFilter, setOriginFilter] = useState<'ALL' | 'ONLINE' | 'OFFLINE'>('ALL');
  const [invoices, setInvoices] = useState<ServerSalesInvoiceRow[]>([]);
  const [totals, setTotals] = useState<ServerSalesInvoices['totals']>({
    salesMinor: 0,
    receivedMinor: 0,
    dueMinor: 0,
    invoiceCount: 0,
  });
  const [invoicesNextCursor, setInvoicesNextCursor] = useState<string | null>(null);
  const [invoicesLoading, setInvoicesLoading] = useState(false);

  // Returns history state
  const [returnsList, setReturnsList] = useState<ServerSalesReturn[]>([]);
  const [returnsMeta, setReturnsMeta] = useState<
    Pick<ServerSalesReturnHistory, 'nextCursor' | 'totalValueMinor' | 'totalRefundMinor'>
  >({
    nextCursor: null,
    totalValueMinor: 0,
    totalRefundMinor: 0,
  });
  const [returnsLoading, setReturnsLoading] = useState(false);

  // Money accounts (for return refund account selector)
  const [accounts, setAccounts] = useState<ServerMoneyAccount[]>([]);
  const activeMoneyAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'ACTIVE' && a.type !== 'LOAN'),
    [accounts],
  );

  // Invoice detail dialog state
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<ServerSaleDetail | null>(null);

  // Void dialog state
  const [voidDialogOpen, setVoidDialogOpen] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);

  // Return dialog state
  const [returnDialogOpen, setReturnDialogOpen] = useState(false);
  const [returnableLoading, setReturnableLoading] = useState(false);
  const [returnable, setReturnable] = useState<ReturnableSale | null>(null);
  const [returnQtyMap, setReturnQtyMap] = useState<Record<string, string>>({});
  const [returnReason, setReturnReason] = useState<SalesReturnReason>('DAMAGED');
  const [returnNote, setReturnNote] = useState('');
  const [returnDate, setReturnDate] = useState(() => businessToday());
  const [refundText, setRefundText] = useState('');
  const [refundAccountCode, setRefundAccountCode] = useState('');
  const [returnBusy, setReturnBusy] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);
  const returnOpIdRef = useRef<string>(generateOperationId());
  const resetReturnOpId = useCallback(() => {
    returnOpIdRef.current = generateOperationId();
  }, []);
  const invoicesGenRef = useRef(0);
  const returnsGenRef = useRef(0);
  const detailGenRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const returnableGenRef = useRef(0);
  const returnableAbortRef = useRef<AbortController | null>(null);

  // Reset ALL tenant-scoped state, loading/busy flags & abort in-flight dialogs on tenant/user switch
  useEffect(() => {
    invoicesGenRef.current += 1;
    returnsGenRef.current += 1;
    detailGenRef.current += 1;
    returnableGenRef.current += 1;
    detailAbortRef.current?.abort();
    returnableAbortRef.current?.abort();
    setInvoices([]);
    setInvoicesLoading(false);
    setTotals({ salesMinor: 0, receivedMinor: 0, dueMinor: 0, invoiceCount: 0 });
    setInvoicesNextCursor(null);
    setReturnsList([]);
    setReturnsLoading(false);
    setReturnsMeta({ nextCursor: null, totalValueMinor: 0, totalRefundMinor: 0 });
    setAccounts([]);
    setDetail(null);
    setDetailLoading(false);
    setDetailOpen(false);
    setReturnable(null);
    setReturnableLoading(false);
    setReturnQtyMap({});
    setReturnError(null);
    setReturnBusy(false);
    setReturnDialogOpen(false);
    setVoidBusy(false);
    setVoidDialogOpen(false);
    setVoidReason('');
    resetReturnOpId();
  }, [identityKey, resetReturnOpId]);

  const loadInvoices = useCallback(
    async (cursor?: string, signal?: AbortSignal) => {
      if (!isAuth || !canSeeInvoices) return;
      const expectedId = identityRef.current;
      const gen = ++invoicesGenRef.current;
      setInvoicesLoading(true);
      try {
        const res = await readSalesInvoices(
          tokenRef.current,
          {
            ...(search.trim() ? { search: search.trim() } : {}),
            ...(fromDate ? { fromDate } : {}),
            ...(toDate ? { toDate } : {}),
            ...(unpaidOnly ? { unpaidOnly: true } : {}),
            ...(originFilter !== 'ALL' ? { origin: originFilter } : {}),
            ...(cursor ? { cursor } : {}),
            limit: 20,
          },
          signal,
        );
        if (identityRef.current !== expectedId || invoicesGenRef.current !== gen || signal?.aborted) return;
        setInvoices((prev) => (cursor ? [...prev, ...res.items] : res.items));
        setTotals(res.totals);
        setInvoicesNextCursor(res.nextCursor);
      } catch (err) {
        if (signal?.aborted || identityRef.current !== expectedId || invoicesGenRef.current !== gen) return;
        toast.error(errorMessage(err, textRef.current('Failed to load sales invoices', 'বিক্রি ইনভয়েস লোড করা যায়নি')));
      } finally {
        if (identityRef.current === expectedId && invoicesGenRef.current === gen) {
          setInvoicesLoading(false);
        }
      }
    },
    [isAuth, canSeeInvoices, search, fromDate, toDate, unpaidOnly, originFilter],
  );

  const loadReturns = useCallback(
    async (cursor?: string, signal?: AbortSignal) => {
      if (!isAuth || !canSeeReturns) return;
      const expectedId = identityRef.current;
      const gen = ++returnsGenRef.current;
      setReturnsLoading(true);
      try {
        const res = await readSalesReturnHistory(
          tokenRef.current,
          { ...(cursor ? { cursor } : {}), limit: 20 },
          signal,
        );
        if (identityRef.current !== expectedId || returnsGenRef.current !== gen || signal?.aborted) return;
        setReturnsList((prev) => (cursor ? [...prev, ...res.returns] : res.returns));
        setReturnsMeta({
          nextCursor: res.nextCursor,
          totalValueMinor: res.totalValueMinor,
          totalRefundMinor: res.totalRefundMinor,
        });
      } catch (err) {
        if (signal?.aborted || identityRef.current !== expectedId || returnsGenRef.current !== gen) return;
        toast.error(errorMessage(err, textRef.current('Failed to load sales returns', 'বিক্রি রিটার্ন লোড করা যায়নি')));
      } finally {
        if (identityRef.current === expectedId && returnsGenRef.current === gen) {
          setReturnsLoading(false);
        }
      }
    },
    [isAuth, canSeeReturns],
  );

  // Load money accounts once for refund selector
  useEffect(() => {
    if (!isAuth || !canSeeMoney) return;
    const controller = new AbortController();
    const expectedId = identityRef.current;
    readMoneyAccounts(tokenRef.current, {}, controller.signal)
      .then((res) => {
        if (identityRef.current === expectedId && !controller.signal.aborted) {
          setAccounts(res.accounts);
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => controller.abort();
  }, [identityKey, isAuth, canSeeMoney]);

  // Auto-default refundAccountCode if money accounts finish loading after return dialog opened (Note 3)
  useEffect(() => {
    if (returnDialogOpen && !refundAccountCode && activeMoneyAccounts.length > 0) {
      const defaultAcct = activeMoneyAccounts.find((a) => a.type === 'CASH') ?? activeMoneyAccounts[0];
      if (defaultAcct) setRefundAccountCode(wireAccountCode(defaultAcct));
    }
  }, [returnDialogOpen, refundAccountCode, activeMoneyAccounts]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      if (activeTab === 'invoices') void loadInvoices(undefined, controller.signal);
      else void loadReturns(undefined, controller.signal);
    }, 120);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [identityKey, activeTab, loadInvoices, loadReturns]);

  const openInvoiceDetail = useCallback(
    async (saleId: string) => {
      if (!canSeeInvoices) return;
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const expectedId = identityRef.current;
      const gen = ++detailGenRef.current;
      setDetailOpen(true);
      setDetailLoading(true);
      setDetail(null);
      try {
        const res = await readSalesInvoiceDetail(tokenRef.current, saleId, controller.signal);
        if (identityRef.current !== expectedId || detailGenRef.current !== gen || controller.signal.aborted) return;
        setDetail(res.data);
      } catch (err) {
        if (controller.signal.aborted || identityRef.current !== expectedId || detailGenRef.current !== gen) return;
        setDetailOpen(false);
        toast.error(errorMessage(err, textRef.current('Could not load invoice details', 'ইনভয়েস বিস্তারিত লোড করা যায়নি')));
      } finally {
        if (identityRef.current === expectedId && detailGenRef.current === gen) {
          setDetailLoading(false);
        }
      }
    },
    [canSeeInvoices],
  );

  // Deep-link support (?invoice=<ulid>)
  const deepLinkedInvoice = searchParams.get('invoice');
  useEffect(() => {
    if (deepLinkedInvoice && canSeeInvoices && /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(deepLinkedInvoice)) {
      void openInvoiceDetail(deepLinkedInvoice);
      const next = new URLSearchParams(searchParams);
      next.delete('invoice');
      setSearchParams(next, { replace: true });
    }
  }, [deepLinkedInvoice, canSeeInvoices, openInvoiceDetail, searchParams, setSearchParams]);

  const handleConfirmVoid = async () => {
    if (!detail) return;
    const trimmed = voidReason.trim();
    if (!trimmed) {
      toast.error(text('Void reason is required', 'বাতিলের কারণ লিখুন'));
      return;
    }
    const expectedId = identityRef.current;
    setVoidBusy(true);
    try {
      const updated = await voidConnectedSale(tokenRef.current, detail.id, {
        expectedVersion: detail.version,
        reason: trimmed,
      });
      if (identityRef.current !== expectedId) return;
      setDetail(updated);
      setVoidDialogOpen(false);
      setVoidReason('');
      toast.success(text(`Invoice ${updated.number} voided`, `ইনভয়েস ${updated.number} বাতিল হয়েছে`));
      void loadInvoices();
      void cash?.refresh();
    } catch (err) {
      if (identityRef.current !== expectedId) return;
      toast.error(errorMessage(err, text('Could not void invoice', 'ইনভয়েস বাতিল করা যায়নি')));
    } finally {
      if (identityRef.current === expectedId) setVoidBusy(false);
    }
  };

  const openReturnModal = async (saleId: string) => {
    returnableAbortRef.current?.abort();
    const controller = new AbortController();
    returnableAbortRef.current = controller;
    const expectedId = identityRef.current;
    const gen = ++returnableGenRef.current;
    setReturnDialogOpen(true);
    setReturnableLoading(true);
    setReturnable(null);
    setReturnError(null);
    setReturnReason('DAMAGED');
    setReturnNote('');
    setReturnDate(businessToday());
    setRefundText('');
    resetReturnOpId();
    const defaultAcct = activeMoneyAccounts.find((a) => a.type === 'CASH') ?? activeMoneyAccounts[0];
    setRefundAccountCode(defaultAcct ? wireAccountCode(defaultAcct) : '');
    try {
      const res = await readReturnableSale(tokenRef.current, saleId, controller.signal);
      if (identityRef.current !== expectedId || returnableGenRef.current !== gen || controller.signal.aborted) return;
      setReturnable(res.data);
      const initialMap: Record<string, string> = {};
      for (const l of res.data.lines) {
        initialMap[l.saleLineId] = '0';
      }
      setReturnQtyMap(initialMap);
    } catch (err) {
      if (controller.signal.aborted || identityRef.current !== expectedId || returnableGenRef.current !== gen) return;
      setReturnDialogOpen(false);
      toast.error(errorMessage(err, text('Could not load returnable items', 'রিটার্নযোগ্য পণ্য লোড করা যায়নি')));
    } finally {
      if (identityRef.current === expectedId && returnableGenRef.current === gen) {
        setReturnableLoading(false);
      }
    }
  };

  const returnSummary = useMemo(() => {
    if (!returnable) {
      return {
        selectedLines: [] as Array<{ saleLineId: string; qty: number }>,
        valueMinor: 0,
        invalidLineName: null as string | null,
      };
    }
    const selectedLines: Array<{ saleLineId: string; qty: number }> = [];
    let valueMinor = 0;
    let invalidLineName: string | null = null;
    for (const line of returnable.lines) {
      if (!line.returnable) continue;
      const raw = (returnQtyMap[line.saleLineId] ?? '0').trim();
      const parsed = raw === '' ? 0 : parseQtyInputToMilli(raw);
      if (parsed === null || parsed < 0) {
        invalidLineName ??= line.productName;
        continue;
      }
      if (parsed > 0) {
        selectedLines.push({ saleLineId: line.saleLineId, qty: parsed });
        const remainingVal = Math.max(0, line.netAmountMinor - line.valueReturnedMinor);
        const lineVal =
          parsed >= line.qtyReturnable
            ? remainingVal
            : Math.min(remainingVal, roundHalfUpDiv(BigInt(line.netAmountMinor) * BigInt(parsed), BigInt(line.qtySold)));
        valueMinor += lineVal;
      }
    }
    return { selectedLines, valueMinor, invalidLineName };
  }, [returnable, returnQtyMap]);

  const parsedRefundMinor = useMemo(() => {
    if (returnable?.isWalkIn) return returnSummary.valueMinor;
    return parseTakaInputToMinor(refundText) ?? 0;
  }, [returnable, returnSummary.valueMinor, refundText]);
  const estimatedCreditMinor = returnable?.isWalkIn
    ? 0
    : Math.max(0, returnSummary.valueMinor - parsedRefundMinor);

  const selectedRefundAccount = useMemo(
    () => activeMoneyAccounts.find((a) => wireAccountCode(a) === refundAccountCode) ?? null,
    [activeMoneyAccounts, refundAccountCode],
  );
  const returnCashBlockedBySession = Boolean(
    parsedRefundMinor > 0 &&
      selectedRefundAccount?.type === 'CASH' &&
      selectedRefundAccount.isDrawer &&
      cash &&
      cash.enabled &&
      (!cash.sessionOpen || cash.sessionDate !== returnDate),
  );

  const handleConfirmReturn = async () => {
    if (!returnable) return;
    setReturnError(null);
    if (returnSummary.invalidLineName) {
      setReturnError(
        text(
          `Enter a valid return quantity for ${returnSummary.invalidLineName}.`,
          `${returnSummary.invalidLineName}-এর জন্য সঠিক রিটার্ন পরিমাণ দিন।`,
        ),
      );
      return;
    }
    if (returnSummary.selectedLines.length === 0) {
      setReturnError(text('Enter return quantity (> 0) for at least one line.', 'কমপক্ষে একটি পণ্যের রিটার্ন পরিমাণ দিন।'));
      return;
    }
    for (const sel of returnSummary.selectedLines) {
      const src = returnable.lines.find((l) => l.saleLineId === sel.saleLineId);
      if (src && (!src.returnable || sel.qty > src.qtyReturnable)) {
        setReturnError(
          text(
            `Return qty for ${src.productName} exceeds returnable qty (${formatQtyMilli(src.qtyReturnable)}).`,
            `${src.productName}-এর রিটার্ন পরিমাণ সীমার বাইরে।`,
          ),
        );
        return;
      }
    }
    const refMinor = returnable.isWalkIn ? returnSummary.valueMinor : parseTakaInputToMinor(refundText);
    if (refMinor === null || refMinor < 0 || refMinor > returnSummary.valueMinor) {
      setReturnError(
        text('Refund amount must be between 0 and the total return value.', 'রিফান্ড পরিমাণ ০ থেকে রিটার্ন মূল্যের মধ্যে হতে হবে।'),
      );
      return;
    }
    if (returnable.isWalkIn && refMinor !== returnSummary.valueMinor) {
      setReturnError(
        text(
          'Walk-in returns must be refunded in full (credit is not allowed for walk-in customers).',
          'ওয়াক-ইন রিটার্ন পুরো রিফান্ড করতে হবে (বাকি/ক্রেডিট রাখা যাবে না)।',
        ),
      );
      return;
    }
    if (refMinor > 0 && !refundAccountCode) {
      setReturnError(text('Select a refund account.', 'রিফান্ড অ্যাকাউন্ট নির্বাচন করুন।'));
      return;
    }
    if (returnCashBlockedBySession) {
      setReturnError(
        text(
          `Cash Day session is not open for ${returnDate}. Open Cash Day or choose a Bank/MFS refund account.`,
          `${returnDate} তারিখের ক্যাশ সেশন খোলা নেই। ক্যাশ ডে চালু করুন অথবা ব্যাংক/এমএফএস বেছে নিন।`,
        ),
      );
      return;
    }

    const expectedId = identityRef.current;
    setReturnBusy(true);
    try {
      const created = await postConnectedSalesReturn(
        tokenRef.current,
        {
          saleId: returnable.saleId,
          businessDate: returnDate,
          reason: returnReason,
          note: returnNote.trim() || null,
          refundMinor: refMinor,
          refundAccountCode: refMinor > 0 ? refundAccountCode : null,
          lines: returnSummary.selectedLines,
        },
        returnOpIdRef.current,
      );
      if (identityRef.current !== expectedId) return;
      resetReturnOpId();
      setReturnDialogOpen(false);
      toast.success(text(`Sales return ${created.number} posted`, `বিক্রি রিটার্ন ${created.number} পোস্ট হয়েছে`));
      if (detail && detail.id === returnable.saleId) {
        void openInvoiceDetail(returnable.saleId);
      }
      void loadInvoices();
      void loadReturns();
      void cash?.refresh();
    } catch (err) {
      if (identityRef.current !== expectedId) return;
      const msg = errorMessage(err, text('Could not post sales return', 'রিটার্ন পোস্ট করা যায়নি'));
      setReturnError(msg);
      toast.error(msg);
    } finally {
      if (identityRef.current === expectedId) setReturnBusy(false);
    }
  };

  if (!canAny) {
    return (
      <section
        data-connected-sales-denied=""
        className="mx-auto max-w-2xl rounded-xl border border-border bg-card p-6 text-center shadow-card"
      >
        <Lock className="mx-auto size-8 text-ink-400" aria-hidden="true" />
        <h1 className="mt-3 text-base font-semibold text-ink">
          {text('Sales access requires invoice view permission', 'বিক্রি দেখার অনুমতি প্রয়োজন')}
        </h1>
        <p className="mt-1 text-[13px] text-ink-500">
          {text(
            'Ask an administrator to grant sale.invoice.view.',
            'অ্যাডমিনের কাছে sale.invoice.view অনুমতি চান।',
          )}
        </p>
      </section>
    );
  }

  return (
    <section
      data-connected-sales-workspace=""
      aria-label={text('Sales & Returns', 'বিক্রি ও রিটার্ন')}
      className="mx-auto max-w-7xl space-y-4"
    >
      <PageHeader
        title={text('Sales & Returns', 'বিক্রি ও রিটার্ন')}
        description={text(
          'Live Cloudflare Worker sales ledger, void & customer returns',
          'লাইভ বিক্রি খাতা, ইনভয়েস বাতিল ও ক্রেতা রিটার্ন',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canSell && (
              <Button type="button" size="sm" className="gap-1.5" onClick={() => navigate('/app/pos')}>
                <Plus className="size-4" aria-hidden="true" />
                {text('New Sale (POS)', 'নতুন বিক্রি (পিওএস)')}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={text('Refresh', 'রিফ্রেশ করুন')}
              onClick={() => (activeTab === 'invoices' ? void loadInvoices() : void loadReturns())}
            >
              <RefreshCw
                className={`size-4 ${(activeTab === 'invoices' ? invoicesLoading : returnsLoading) ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </Button>
          </div>
        }
      />

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2" role="tablist">
        {canSeeInvoices && (
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'invoices'}
            variant={activeTab === 'invoices' ? 'default' : 'outline'}
            size="sm"
            data-sales-tab="invoices"
            className="gap-1.5"
            onClick={() => setActiveTab('invoices')}
          >
            <Receipt className="size-4" aria-hidden="true" />
            {text('Sales Invoices', 'বিক্রি ইনভয়েস')}
          </Button>
        )}
        {canSeeReturns && (
          <Button
            type="button"
            role="tab"
            aria-selected={activeTab === 'returns'}
            variant={activeTab === 'returns' ? 'default' : 'outline'}
            size="sm"
            data-sales-tab="returns"
            className="gap-1.5"
            onClick={() => setActiveTab('returns')}
          >
            <RotateCcw className="size-4" aria-hidden="true" />
            {text('Sales Returns', 'বিক্রি রিটার্ন')}
          </Button>
        )}
      </div>

      {activeTab === 'invoices' && canSeeInvoices && (
        <div className="space-y-4">
          {/* KPI Strip */}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-sales-kpi-strip="">
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Total Sales', 'মোট বিক্রি')}</p>
              <p className="mt-1 text-lg font-semibold text-ink">{formatMinorBdt(totals.salesMinor)}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Received', 'প্রাপ্ত টাকা')}</p>
              <p className="mt-1 text-lg font-semibold text-teal-700">{formatMinorBdt(totals.receivedMinor)}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Outstanding Due', 'মোট বাকি')}</p>
              <p className="mt-1 text-lg font-semibold text-amber-700">{formatMinorBdt(totals.dueMinor)}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Posted Invoices', 'মোট ইনভয়েস')}</p>
              <p className="mt-1 text-lg font-semibold text-ink">{totals.invoiceCount}</p>
            </div>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border bg-card p-3.5 shadow-card">
            <div className="relative min-w-[200px] flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <Input
                aria-label={text('Search invoices', 'ইনভয়েস খুঁজুন')}
                placeholder={text('Search invoice #, customer or phone…', 'ইনভয়েস #, ক্রেতা বা ফোন খুঁজুন…')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="w-36">
              <Input
                type="date"
                aria-label={text('From date', 'শুরুর তারিখ')}
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </div>
            <div className="w-36">
              <Input
                type="date"
                aria-label={text('To date', 'শেষ তারিখ')}
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
            <div className="w-32">
              <AppSelect
                label={text('Origin', 'উৎস')}
                value={originFilter}
                options={[
                  { value: 'ALL', label: text('All Origins', 'সব উৎস') },
                  { value: 'ONLINE', label: 'ONLINE' },
                  { value: 'OFFLINE', label: 'OFFLINE' },
                ]}
                onChange={(v) => setOriginFilter(v as 'ALL' | 'ONLINE' | 'OFFLINE')}
              />
            </div>
            <label className="flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-medium text-ink-600">
              <Switch checked={unpaidOnly} onCheckedChange={setUnpaidOnly} />
              <span>{text('Unpaid only', 'শুধু বাকি')}</span>
            </label>
          </div>

          {/* Invoices Table */}
          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-card">
            <Table data-erp-table="" data-sales-invoices-table="">
              <TableHeader>
                <TableRow>
                  <TableHead>{text('Invoice #', 'ইনভয়েস #')}</TableHead>
                  <TableHead>{text('Date', 'তারিখ')}</TableHead>
                  <TableHead>{text('Customer', 'ক্রেতা')}</TableHead>
                  <TableHead className="text-right">{text('Total', 'মোট')}</TableHead>
                  <TableHead className="text-right">{text('Paid', 'পরিশোধিত')}</TableHead>
                  <TableHead className="text-right">{text('Due', 'বাকি')}</TableHead>
                  <TableHead>{text('Status', 'অবস্থা')}</TableHead>
                  <TableHead className="text-right">{text('Action', 'অ্যাকশন')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-8 text-center text-ink-500">
                      {invoicesLoading
                        ? text('Loading invoices…', 'ইনভয়েস লোড হচ্ছে…')
                        : text('No sales invoices found.', 'কোনো বিক্রি ইনভয়েস পাওয়া যায়নি।')}
                    </TableCell>
                  </TableRow>
                ) : (
                  invoices.map((inv) => (
                    <TableRow key={inv.id} data-sales-invoice-row={inv.id}>
                      <TableCell>
                        <div className="font-medium text-ink">{inv.number}</div>
                        <div data-table-helper="" className="text-ink-500">{inv.originMode}</div>
                      </TableCell>
                      <TableCell>
                        <div>{inv.businessDate}</div>
                        {inv.dueDate && (
                          <div data-table-helper="" className="text-ink-500">
                            {text('Due:', 'বাকি:')} {inv.dueDate}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="font-medium text-ink">{inv.customerName}</div>
                        {inv.customerPhone && (
                          <div data-table-helper="" className="text-ink-500">{inv.customerPhone}</div>
                        )}
                      </TableCell>
                      <TableCell className="text-right font-medium text-ink">
                        {formatMinorBdt(inv.grandTotalMinor)}
                      </TableCell>
                      <TableCell className="text-right text-ink-600">{formatMinorBdt(inv.paidMinor)}</TableCell>
                      <TableCell className="text-right font-medium text-ink">
                        {formatMinorBdt(inv.dueMinor)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          <StatusBadge tone={inv.status === 'POSTED' ? 'success' : 'neutral'}>
                            {inv.status}
                          </StatusBadge>
                          {inv.status === 'POSTED' && inv.dueMinor > 0 && inv.ageing !== 'NOT_DUE' && (
                            <StatusBadge tone={ageingBadgeStatus(inv.ageing)}>{inv.ageing}</StatusBadge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="gap-1"
                          data-sales-open-detail={inv.id}
                          onClick={() => void openInvoiceDetail(inv.id)}
                        >
                          <Eye className="size-3.5" aria-hidden="true" />
                          {text('View', 'দেখুন')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {invoicesNextCursor && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={invoicesLoading}
                onClick={() => void loadInvoices(invoicesNextCursor)}
              >
                {text('Load more invoices', 'আরো ইনভয়েস দেখুন')}
              </Button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'returns' && canSeeReturns && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3" data-sales-returns-kpi="">
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Total Return Value', 'মোট রিটার্ন মূল্য')}</p>
              <p className="mt-1 text-lg font-semibold text-ink">{formatMinorBdt(returnsMeta.totalValueMinor)}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Total Refunded', 'মোট রিফান্ড')}</p>
              <p className="mt-1 text-lg font-semibold text-teal-700">{formatMinorBdt(returnsMeta.totalRefundMinor)}</p>
            </div>
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-card">
              <p className="text-xs text-ink-500">{text('Loaded Returns', 'রিটার্ন সংখ্যা')}</p>
              <p className="mt-1 text-lg font-semibold text-ink">{returnsList.length}</p>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-card">
            <Table data-erp-table="" data-sales-returns-table="">
              <TableHeader>
                <TableRow>
                  <TableHead>{text('Return #', 'রিটার্ন #')}</TableHead>
                  <TableHead>{text('Invoice #', 'ইনভয়েস #')}</TableHead>
                  <TableHead>{text('Date', 'তারিখ')}</TableHead>
                  <TableHead>{text('Customer', 'ক্রেতা')}</TableHead>
                  <TableHead>{text('Reason', 'কারণ')}</TableHead>
                  <TableHead className="text-right">{text('Value', 'মূল্য')}</TableHead>
                  <TableHead className="text-right">{text('Refund', 'রিফান্ড')}</TableHead>
                  <TableHead className="text-right">{text('Credit', 'ক্রেডিট')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {returnsList.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="py-8 text-center text-ink-500">
                      {returnsLoading
                        ? text('Loading returns…', 'রিটার্ন লোড হচ্ছে…')
                        : text('No sales returns recorded yet.', 'এখনও কোনো বিক্রি রিটার্ন নেই।')}
                    </TableCell>
                  </TableRow>
                ) : (
                  returnsList.map((ret) => (
                    <TableRow key={ret.id} data-sales-return-row={ret.id}>
                      <TableCell className="font-medium text-ink">{ret.number}</TableCell>
                      <TableCell>{ret.saleNumber}</TableCell>
                      <TableCell>{ret.businessDate}</TableCell>
                      <TableCell>
                        <div className="font-medium text-ink">{ret.customerName}</div>
                        {ret.refundAccountName && (
                          <div data-table-helper="" className="text-ink-500">{ret.refundAccountName}</div>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge tone="neutral">{ret.reason}</StatusBadge>
                      </TableCell>
                      <TableCell className="text-right font-medium text-ink">
                        {formatMinorBdt(ret.returnValueMinor)}
                      </TableCell>
                      <TableCell className="text-right text-ink-600">{formatMinorBdt(ret.refundMinor)}</TableCell>
                      <TableCell className="text-right text-teal-700">{formatMinorBdt(ret.creditMinor)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {returnsMeta.nextCursor && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={returnsLoading}
                onClick={() => void loadReturns(returnsMeta.nextCursor ?? undefined)}
              >
                {text('Load more returns', 'আরো রিটার্ন দেখুন')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Invoice Detail Dialog */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto" data-sales-detail-dialog="">
          <DialogHeader>
            <DialogTitle>
              {detail ? `${detail.number} · ${detail.customerName}` : text('Invoice Details', 'ইনভয়েস বিস্তারিত')}
            </DialogTitle>
            <DialogDescription>
              {detail
                ? `${detail.businessDate} · ${detail.status} · v${detail.version}`
                : text('Loading server invoice…', 'ইনভয়েস লোড হচ্ছে…')}
            </DialogDescription>
          </DialogHeader>

          {detailLoading || !detail ? (
            <p className="py-8 text-center text-[13px] text-ink-500">{text('Loading…', 'লোড হচ্ছে…')}</p>
          ) : (
            <div className="space-y-4">
              <div className="grid gap-3 rounded-lg border border-border bg-muted/30 p-3 text-[13px] sm:grid-cols-3">
                <div>
                  <span className="text-xs text-ink-500">{text('Grand Total', 'সর্বমোট')}</span>
                  <p className="font-semibold text-ink">{formatMinorBdt(detail.grandTotalMinor)}</p>
                </div>
                <div>
                  <span className="text-xs text-ink-500">{text('Paid', 'পরিশোধিত')}</span>
                  <p className="font-semibold text-teal-700">{formatMinorBdt(detail.paidMinor)}</p>
                </div>
                <div>
                  <span className="text-xs text-ink-500">{text('Due', 'বাকি')}</span>
                  <p className="font-semibold text-amber-700">{formatMinorBdt(detail.dueMinor)}</p>
                </div>
                {canSeeCosts && detail.cogsMinor !== undefined && detail.profitMinor !== undefined && (
                  <>
                    <div data-sales-detail-cogs="">
                      <span className="text-xs text-ink-500">{text('COGS', 'ক্রয় খরচ (COGS)')}</span>
                      <p className="font-medium text-ink">{formatMinorBdt(detail.cogsMinor)}</p>
                    </div>
                    <div data-sales-detail-profit="">
                      <span className="text-xs text-ink-500">{text('Gross Profit', 'মোট লাভ')}</span>
                      <p className="font-medium text-teal-700">{formatMinorBdt(detail.profitMinor)}</p>
                    </div>
                  </>
                )}
              </div>

              <div className="overflow-x-auto">
                <Table data-erp-table="">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{text('Item', 'পণ্য')}</TableHead>
                      <TableHead className="text-right">{text('Qty', 'পরিমাণ')}</TableHead>
                      <TableHead className="text-right">{text('Unit Price', 'দর')}</TableHead>
                      <TableHead className="text-right">{text('Net', 'নিট')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {detail.lines.map((line) => (
                      <TableRow key={line.id}>
                        <TableCell>
                          <div className="font-medium text-ink">{line.displayName ?? line.productName}</div>
                          <div data-table-helper="" className="text-ink-500">{line.unitName}</div>
                        </TableCell>
                        <TableCell className="text-right">{formatQtyMilli(line.qty)}</TableCell>
                        <TableCell className="text-right">{formatMinorBdt(line.unitPriceMinor)}</TableCell>
                        <TableCell className="text-right font-medium text-ink">
                          {formatMinorBdt(line.netAmountMinor)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {detail.payments.length > 0 && (
                <div className="space-y-1 text-[12px]">
                  <p className="font-medium text-ink-600">{text('Initial Payments', 'প্রাথমিক পেমেন্ট')}</p>
                  {detail.payments.map((p) => (
                    <div key={p.id} className="flex justify-between rounded border border-border/60 px-2.5 py-1.5">
                      <span>{p.accountName} ({p.accountType})</span>
                      <span className="font-medium text-ink">{formatMinorBdt(p.amountMinor)}</span>
                    </div>
                  ))}
                </div>
              )}

              {detail.receipts.length > 0 && (
                <div className="space-y-1 text-[12px]">
                  <p className="font-medium text-ink-600">{text('Counter Receipts', 'কাউন্টার রসিদ')}</p>
                  {detail.receipts.map((r) => (
                    <div key={r.id} className="flex justify-between rounded border border-border/60 px-2.5 py-1.5">
                      <span>{r.number} · {r.businessDate} · {r.accountName}</span>
                      <span className="font-medium text-ink">{formatMinorBdt(r.amountMinor)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <DialogFooter className="flex flex-wrap justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              {detail && detail.status === 'POSTED' && canReturn && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  data-sales-open-return=""
                  onClick={() => void openReturnModal(detail.id)}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  {text('Create Return', 'রিটার্ন তৈরি করুন')}
                </Button>
              )}
              {detail && detail.status === 'POSTED' && canSell && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-rose-700"
                  data-sales-open-void=""
                  onClick={() => {
                    setVoidReason('');
                    setVoidDialogOpen(true);
                  }}
                >
                  <Ban className="size-3.5" aria-hidden="true" />
                  {text('Void Invoice', 'ইনভয়েস বাতিল')}
                </Button>
              )}
            </div>
            <Button type="button" variant="outline" onClick={() => setDetailOpen(false)}>
              {text('Close', 'বন্ধ করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Void Confirmation Dialog */}
      <Dialog open={voidDialogOpen} onOpenChange={setVoidDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{text('Void Sales Invoice', 'বিক্রি ইনভয়েস বাতিল করুন')}</DialogTitle>
            <DialogDescription>
              {detail
                ? text(
                    `This posts an immutable reversing journal and restores stock for ${detail.number}.`,
                    `${detail.number}-এর জন্য বিপরীত জার্নাল পোস্ট হবে এবং স্টক ফেরত আসবে।`,
                  )
                : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <label htmlFor="sales-void-reason" className="text-xs font-medium text-ink-600">
              {text('Reason (required)', 'কারণ (আবশ্যক)')}
            </label>
            <Input
              id="sales-void-reason"
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              maxLength={250}
              placeholder={text('e.g. Wrong customer billed', 'যেমন: ভুল ক্রেতার নামে বিল হয়েছে')}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setVoidDialogOpen(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-sales-confirm-void=""
              disabled={voidBusy || !voidReason.trim()}
              onClick={() => void handleConfirmVoid()}
            >
              {voidBusy ? text('Voiding…', 'বাতিল হচ্ছে…') : text('Confirm Void', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sales Return Dialog */}
      <Dialog open={returnDialogOpen} onOpenChange={setReturnDialogOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto" data-sales-return-dialog="">
          <DialogHeader>
            <DialogTitle>
              {returnable
                ? text(`Return Items · ${returnable.number}`, `পণ্য রিটার্ন · ${returnable.number}`)
                : text('Create Sales Return', 'বিক্রি রিটার্ন তৈরি')}
            </DialogTitle>
            <DialogDescription>
              {returnable
                ? `${returnable.customerName} · ${text('Invoice Due:', 'বিল বাকি:')} ${formatMinorBdt(returnable.dueMinor)}`
                : text('Loading returnable items…', 'রিটার্নযোগ্য পণ্য লোড হচ্ছে…')}
            </DialogDescription>
          </DialogHeader>

          {returnableLoading || !returnable ? (
            <p className="py-8 text-center text-[13px] text-ink-500">{text('Loading…', 'লোড হচ্ছে…')}</p>
          ) : (
            <div className="space-y-4">
              {returnCashBlockedBySession && (
                <div
                  role="alert"
                  data-return-cash-session-warning=""
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/90 px-3 py-2 text-[12px] text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                    <span>
                      {text(
                        `Cash Day session is not open for ${returnDate}. Open Cash Day or choose a Bank/MFS refund account.`,
                        `${returnDate} তারিখের ক্যাশ সেশন খোলা নেই। ক্যাশ ডে চালু করুন অথবা ব্যাংক/এমএফএস বেছে নিন।`,
                      )}
                    </span>
                  </div>
                  {cash?.setOpen && (
                    <Button type="button" size="sm" variant="outline" onClick={() => cash.setOpen(true)}>
                      {text('Open Cash Day', 'ক্যাশ ডে খুলুন')}
                    </Button>
                  )}
                </div>
              )}

              {(returnable.refundLimit.perReturnMinor !== null || returnable.refundLimit.perDayMinor !== null) && (
                <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12px] text-ink-600">
                  {text('Cash refund limit:', 'নগদ রিফান্ড সীমা:')}{' '}
                  {returnable.refundLimit.perReturnMinor !== null &&
                    `${text('Per return', 'প্রতি রিটার্ন')} ${formatMinorBdt(returnable.refundLimit.perReturnMinor)} · `}
                  {returnable.refundLimit.perDayMinor !== null &&
                    `${text('Daily', 'দৈনিক')} ${formatMinorBdt(returnable.refundLimit.perDayMinor)} (${text('used', 'ব্যবহৃত')} ${formatMinorBdt(returnable.refundLimit.usedTodayMinor)})`}
                </div>
              )}

              <div className="overflow-x-auto">
                <Table data-erp-table="">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{text('Product', 'পণ্য')}</TableHead>
                      <TableHead className="text-right">{text('Returnable', 'রিটার্নযোগ্য')}</TableHead>
                      <TableHead className="w-28">{text('Return Qty', 'রিটার্ন পরিমাণ')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {returnable.lines.map((line) => (
                      <TableRow key={line.saleLineId}>
                        <TableCell>
                          <div className="font-medium text-ink">{line.productName}</div>
                          <div data-table-helper="" className="text-ink-500">
                            {formatQtyMilli(line.qtySold)} {line.unitName} · {formatMinorBdt(line.unitPriceMinor)}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <span>{formatQtyMilli(line.qtyReturnable)}</span>
                            {line.returnable && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  resetReturnOpId();
                                  setReturnQtyMap((prev) => ({
                                    ...prev,
                                    [line.saleLineId]: formatQtyMilli(line.qtyReturnable),
                                  }));
                                }}
                              >
                                {text('Max', 'সব')}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Input
                            aria-label={`${line.productName} return qty`}
                            value={returnQtyMap[line.saleLineId] ?? '0'}
                            disabled={!line.returnable}
                            inputMode="decimal"
                            data-return-line-qty={line.saleLineId}
                            onChange={(e) => {
                              resetReturnOpId();
                              setReturnQtyMap((prev) => ({ ...prev, [line.saleLineId]: e.target.value }));
                            }}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-ink-600">{text('Reason', 'কারণ')}</label>
                  <AppSelect
                    label={text('Return reason', 'রিটার্নের কারণ')}
                    value={returnReason}
                    options={RETURN_REASON_OPTIONS}
                    onChange={(v) => {
                      resetReturnOpId();
                      setReturnReason(v as SalesReturnReason);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="return-business-date" className="text-xs font-medium text-ink-600">
                    {text('Business Date', 'তারিখ')}
                  </label>
                  <Input
                    id="return-business-date"
                    type="date"
                    value={returnDate}
                    onChange={(e) => {
                      resetReturnOpId();
                      setReturnDate(e.target.value);
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="return-refund-amount" className="text-xs font-medium text-ink-600">
                    {text('Cash / Bank Refund (৳)', 'নগদ / ব্যাংক রিফান্ড (৳)')}
                  </label>
                  {returnable.isWalkIn ? (
                    <Input
                      id="return-refund-amount"
                      value={formatMinorToTakaInput(returnSummary.valueMinor)}
                      readOnly
                      aria-readonly="true"
                      className="bg-muted/40"
                    />
                  ) : (
                    <div className="flex gap-1.5">
                      <Input
                        id="return-refund-amount"
                        value={refundText}
                        onChange={(e) => {
                          resetReturnOpId();
                          setRefundText(e.target.value);
                        }}
                        inputMode="decimal"
                        placeholder="0"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={returnSummary.valueMinor <= 0}
                        onClick={() => {
                          resetReturnOpId();
                          setRefundText(formatMinorToTakaInput(returnSummary.valueMinor));
                        }}
                      >
                        {text('Full', 'পুরো')}
                      </Button>
                    </div>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-ink-600">
                    {text('Refund Account', 'রিফান্ড অ্যাকাউন্ট')}
                  </label>
                  <AppSelect
                    label={text('Refund account', 'রিফান্ড অ্যাকাউন্ট')}
                    value={refundAccountCode}
                    options={activeMoneyAccounts.map((a) => ({
                      value: wireAccountCode(a),
                      label: `${a.name} (${a.type})`,
                    }))}
                    onChange={(val) => {
                      resetReturnOpId();
                      setRefundAccountCode(val);
                    }}
                    disabled={activeMoneyAccounts.length === 0 || parsedRefundMinor <= 0}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="return-note" className="text-xs font-medium text-ink-600">
                  {text('Note (optional)', 'নোট (ঐচ্ছিক)')}
                </label>
                <Input
                  id="return-note"
                  value={returnNote}
                  maxLength={500}
                  onChange={(e) => {
                    resetReturnOpId();
                    setReturnNote(e.target.value);
                  }}
                  placeholder={text('Return details…', 'রিটার্নের বিবরণ…')}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[13px]">
                <span>
                  {text('Return Value:', 'রিটার্ন মূল্য:')}{' '}
                  <strong>{formatMinorBdt(returnSummary.valueMinor)}</strong>
                </span>
                <span>
                  {text('Refund:', 'রিফান্ড:')} <strong>{formatMinorBdt(parsedRefundMinor)}</strong>
                </span>
                {returnable.isWalkIn ? (
                  <span className="text-xs text-ink-500">
                    {text('Walk-in return: full refund required', 'ওয়াক-ইন রিটার্ন: পুরো রিফান্ড প্রযোজ্য')}
                  </span>
                ) : (
                  <span className="text-teal-700">
                    {text('Credit (Due → Advance):', 'ক্রেডিট (বাকি → অগ্রিম):')}{' '}
                    <strong>{formatMinorBdt(estimatedCreditMinor)}</strong>
                  </span>
                )}
              </div>

              {returnError && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
                  {returnError}
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setReturnDialogOpen(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-erp-workflow-action="complete"
              data-sales-confirm-return=""
              disabled={returnBusy || returnSummary.selectedLines.length === 0 || returnCashBlockedBySession}
              onClick={() => void handleConfirmReturn()}
            >
              {returnBusy ? text('Posting Return…', 'রিটার্ন পোস্ট হচ্ছে…') : text('Confirm Return', 'রিটার্ন নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
