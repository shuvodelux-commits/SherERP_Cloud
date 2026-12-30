import {RowActionMenu} from '../components/layout/RowActionMenu';
import {SourceDeleteAction} from '../deletion/SourceDeleteAction';
import { MotionTabList, MotionTabIndicator } from '../motion/MotionTabList';
import {matchesSearch as fuzzyMatch} from '../utils/fuzzySearch';
import {Dialog,DialogContent,DialogFooter,DialogHeader,DialogTitle,DialogDescription} from '../components/Dialog';
import {PurchaseSourceDialog} from '../components/purchases/PurchaseSourceDialog';
import {purchasePosition,sourceEditable,sourceReturnable} from '../utils/purchaseSource';
import { useEffect, useMemo, useState } from 'react';
import { FeedbackState } from '../components/FeedbackState';
import { PartyActionSheet } from '../components/parties/PartyActionSheet';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useRowFlash } from '../hooks/useRowFlash';
import {
  ArrowDownToLine,
  ChevronRight,
  FileText,
  Filter,
  RotateCcw,
  Paperclip,
  Plus,
  Search,
  Trash2,
  Undo2
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { FormSelect } from '../components/FormSelect';
import { Input } from '../components/Input';
import { PageHeader } from '../components/PageHeader';
import {useUiCopy} from '../i18n/useUiCopy';
import {purchaseLabel,purchaseReturnMethod} from '../i18n/purchaseCopy';
import { StatusBadge } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { BillDetailDialog, type BillDetail } from '../components/purchases/BillDetailDialog';
import {
  availableHydratedPurchaseReturns,
  availablePurchaseEvents,
  availablePurchases,
  subscribePurchasesPreview,
} from '../data/erpDemoStore';
import type { PrintPaperSize } from '../documents/previewSettings';
import type { Purchase } from '../types/erp';
import { taka } from '../utils/currency';
import { FloatingPanel } from '../components/layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider, ActionMenuTrigger } from '../components/layout/ActionMenu';
import { Eye, Printer, Pencil, Banknote, CornerUpLeft, History } from 'lucide-react';
import { downloadReport } from '../utils/reportOutput';
import { printReceipt } from '../components/brand/printReceipt';
import { availableProducts } from '../data/erpDemoStore';
import { useSession } from '../integration/SessionProvider.tsx';
import { ApiError } from '../integration/errors.ts';
import { readPurchase, readPurchases, type ServerPurchaseEnvelope, type ServerPurchaseList, type ServerPurchaseListRow } from '../integration/purchases.ts';
import { ConnectedPurchaseDraftsPanel } from '../components/purchases/ConnectedPurchaseDraftsPanel';
import { purchaseMoney, purchaseSettlement, purchaseVisibleState, type IdentityBoundPurchaseState } from '../integration/purchases-read-model.ts';
import { readReturnablePurchase, type ReturnablePurchaseEnvelope } from '../integration/returns.ts';
import { readPurchaseReturnHistory, type ServerPurchaseReturnHistory } from '../integration/purchase-return-history.ts';
import { deleteSherErpPurchaseReturn, deleteSherErpRecordByModule, isSherErpLiveModeActive } from '../integration/shererp-live-store.ts';
import {
  buildPurchaseBillReceiptProps,
  buildPurchaseReturnReceiptProps,
  canViewPurchaseCost,
  describePurchaseGuardError,
  type PurchaseGuardDescription,
} from '../utils/purchaseWorkflowRules';

type Tab = 'purchases' | 'return' | 'return-history';

const sampleReturnHistory = [
  { id: 'PR-000028', date: '29 Sep 2026', purchase: 'PUR-000117', supplier: 'Bismillah Steel House', items: 'MS Angle 1.5" · 45 Kg', amount: 4410, method: 'Supplier credit' },
  { id: 'PR-000027', date: '24 Sep 2026', purchase: 'PUR-000115', supplier: 'Hossain Electric', items: 'Ceiling Fan Regulator · 2 Pcs', amount: 510, method: 'Cash refund' },
  { id: 'PR-000026', date: '18 Sep 2026', purchase: 'PUR-000114', supplier: 'Bismillah Steel House', items: 'GI Wire 14 SWG · 12 Kg', amount: 1512, method: 'Supplier credit' }
];

function PayStatus({ total, paid }: { total: number; paid: number }) {
  const {text}=useUiCopy();
  if (paid >= total) return <StatusBadge tone="success" dot>{text('Paid','পরিশোধ')}</StatusBadge>;
  if (paid > 0) return <StatusBadge tone="warning" dot>{text('Partial','আংশিক')}</StatusBadge>;
  return <StatusBadge tone="danger" dot>{text('Due','বাকি')}</StatusBadge>;
}

function ReceiptThumb({ src, onClick }: { src?: string; onClick: () => void }) {
  const {language}=useUiCopy();
  if (!src) return <span className="text-xs text-helper">—</span>;
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="group relative block size-8 overflow-hidden rounded-md border border-border"
      aria-label={purchaseLabel(language,'View receipt')}>
      <img src={src} alt="" className="h-full w-full object-cover" />
      <span className="absolute inset-0 flex items-center justify-center bg-inverse/40 opacity-0 transition-opacity group-hover:opacity-100">
        <Paperclip className="size-3 text-white" />
      </span>
    </button>
  );
}

/**
 * Keep preview business stores entirely unmounted in connected mode.
 * ConnectedWorkspaceGate remains authoritative for route activation.
 */
export function Purchases() {
  const { mode } = useSession();
  return mode === 'connected' ? <ConnectedPurchasesRead /> : <PreviewPurchases />;
}

type PurchaseTab = 'purchases' | 'return' | 'return-history';
const allowedTab = (value: string | null): PurchaseTab =>
  value === 'return' || value === 'return-history' ? value : 'purchases';
const reportError = (error: unknown): 'denied' | 'error' =>
  error instanceof ApiError && (error.status === 401 || error.status === 403) ? 'denied' : 'error';

function Settlement({ row }: { row: ServerPurchaseListRow }) {
  const { text } = useUiCopy();
  const value = purchaseSettlement(row);
  if (value === 'VOIDED') return <StatusBadge tone="neutral">{text('Voided', 'বাতিল')}</StatusBadge>;
  if (value === 'HIDDEN') return <span aria-label={text('Cost hidden', 'মূল্য দেখার অনুমতি নেই')}>—</span>;
  if (value === 'PAID') return <StatusBadge tone="success" dot>{text('Paid', 'পরিশোধ')}</StatusBadge>;
  if (value === 'PARTIAL') return <StatusBadge tone="warning" dot>{text('Partial', 'আংশিক')}</StatusBadge>;
  return <StatusBadge tone="danger" dot>{text('Due', 'বাকি')}</StatusBadge>;
}

/**
 * Connected view is a separate React component from PreviewPurchases.
 * This component never accesses preview ERP stores; PreviewPurchases mounts separately.
 *
 * Important: ConnectedWorkspaceGate currently prevents /app from mounting
 * for connected users; THIS component does not override that global gate.
 * It becomes reachable only in a later approved workspace activation task.
 */
function ConnectedPurchasesRead() {
  const { text } = useUiCopy();
  const { mode, snapshot } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = allowedTab(searchParams.get('tab'));
  const chooseTab = (next: PurchaseTab) => {
    setSearchParams(previous => {
      const params = new URLSearchParams(previous);
      if (next === 'purchases') params.delete('tab');
      else params.set('tab', next);
      return params;
    }, { replace: true });
  };
  const [search, setSearch] = useState(() => (searchParams.get('q') ?? '').slice(0, 80));
  const [settlement, setSettlement] = useState<'ALL' | 'PAID' | 'UNPAID'>('ALL');
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ identity: string; id: string } | null>(null);
  const [retryVersion, setRetryVersion] = useState(0);
  const [list, setList] = useState<IdentityBoundPurchaseState<ServerPurchaseList> | null>(null);
  const [detail, setDetail] = useState<IdentityBoundPurchaseState<ServerPurchaseEnvelope> | null>(null);
  const [returnSelection, setReturnSelection] = useState<{ identity: string; id: string } | null>(null);
  const [returnable, setReturnable] = useState<IdentityBoundPurchaseState<ReturnablePurchaseEnvelope> | null>(null);
  const [returnRetry, setReturnRetry] = useState(0);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [history, setHistory] = useState<IdentityBoundPurchaseState<ServerPurchaseReturnHistory> | null>(null);

  const authenticated = mode === 'connected' && snapshot.status === 'authenticated';
  const token = authenticated ? snapshot.accessToken : null;
  const allowed = authenticated && snapshot.permissions.includes('purchase.bill.view');
  const canReviewReturns = allowed && snapshot.permissions.includes('purchase.return.create');
  const canViewHistory = allowed && snapshot.permissions.includes('purchase.return.view');
  const identity = authenticated
    ? [snapshot.tenantId, snapshot.userId, snapshot.epoch, snapshot.accessToken].join(':')
    : [mode, snapshot.status, snapshot.epoch].join(':');
  const selectedId = selected?.identity === identity ? selected.id : null;
  const returnId = returnSelection?.identity === identity ? returnSelection.id : null;
  const returnKey = [identity, 'returnable', returnId ?? 'none', returnRetry].join(':');
  const historyKey = [identity, 'return-history', historyCursor ?? 'first', historyRevision].join(':');
  const listKey = [identity, 'list', search.trim(), settlement, cursor ?? 'first', retryVersion].join(':');
  const detailKey = [identity, 'detail', selectedId ?? 'none'].join(':');
  const visibleList = purchaseVisibleState(list, listKey);
  const visibleDetail = purchaseVisibleState(detail, detailKey);
  const visibleReturnable = purchaseVisibleState(returnable, returnKey);
  const visibleHistory = purchaseVisibleState(history, historyKey);

  useEffect(() => {
    if (!authenticated || token === null) return;
    if (!allowed) {
      setList({ key: listKey, status: 'denied', data: null });
      return;
    }
    const controller = new AbortController();
    setList({ key: listKey, status: 'loading', data: null });
    void readPurchases(token, {
      ...(search.trim() ? { search: search.trim() } : {}),
      settlement,
      ...(cursor ? { cursor } : {}),
      limit: 25,
    }, controller.signal).then(data => {
      if (!controller.signal.aborted) setList({ key: listKey, status: 'ready', data });
    }).catch(error => {
      if (!controller.signal.aborted) setList({ key: listKey, status: reportError(error), data: null });
    });
    return () => controller.abort();
  }, [authenticated, token, allowed, listKey, search, settlement, cursor]);

  useEffect(() => {
    if (!authenticated || !allowed || token === null || selectedId === null) return;
    const controller = new AbortController();
    setDetail({ key: detailKey, status: 'loading', data: null });
    void readPurchase(token, selectedId, controller.signal).then(data => {
      if (!controller.signal.aborted) setDetail({ key: detailKey, status: 'ready', data });
    }).catch(error => {
      if (!controller.signal.aborted) setDetail({ key: detailKey, status: reportError(error), data: null });
    });
    return () => controller.abort();
  }, [authenticated, allowed, token, detailKey, selectedId]);

  // Keep a returnability read tied to the verified tenant/user/session and bill.
  // No preview store or mutation is involved; opening a different bill invalidates
  // the previous result synchronously through returnKey even before abort cleanup.
  useEffect(() => {
    if (!authenticated || !canReviewReturns || token === null || returnId === null || tab !== 'return') return;
    const controller = new AbortController();
    setReturnable({ key: returnKey, status: 'loading', data: null });
    void readReturnablePurchase(token, returnId, controller.signal).then(data => {
      if (!controller.signal.aborted) setReturnable({ key: returnKey, status: 'ready', data });
    }).catch(error => {
      if (!controller.signal.aborted) setReturnable({ key: returnKey, status: reportError(error), data: null });
    });
    return () => controller.abort();
  }, [authenticated, canReviewReturns, token, returnId, returnKey, tab]);

  // This tab is an independently authorized GET, not a return-create action.
  // In-flight answers are tenant/session/cursor-keyed and discarded on switch.
  useEffect(() => {
    if (!authenticated || !canViewHistory || token === null || tab !== 'return-history') return;
    const controller = new AbortController();
    setHistory({ key: historyKey, status: 'loading', data: null });
    void readPurchaseReturnHistory(token, { cursor: historyCursor, limit: 20 }, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setHistory({ key: historyKey, status: 'ready', data });
      }).catch(error => {
        if (!controller.signal.aborted) setHistory({
          key: historyKey, status: reportError(error), data: null,
        });
      });
    return () => controller.abort();
  }, [authenticated, canViewHistory, token, tab, historyKey, historyCursor]);

  const reviewReturn = (id: string) => {
    setReturnSelection({ identity, id });
    setReturnRetry(0);
    setSelected(null);
    chooseTab('return');
  };

  const updateSearch = (value: string) => { setSearch(value.slice(0, 80)); setCursor(null); };
  const updateSettlement = (value: string) => {
    if (value !== 'ALL' && value !== 'PAID' && value !== 'UNPAID') return;
    setSettlement(value);
    setCursor(null);
  };
  const reset = () => { setSearch(''); setSettlement('ALL'); setCursor(null); };
  const rows = authenticated && allowed && visibleList.status === 'ready'
    ? visibleList.data?.data ?? [] : [];
  const summary = authenticated && allowed && visibleList.status === 'ready'
    ? visibleList.data?.summary : null;
  const currentDetail = authenticated && allowed && selectedId &&
    visibleDetail.status === 'ready' ? visibleDetail.data?.data : null;
  const historyRows = authenticated && canViewHistory && visibleHistory.status === 'ready'
    ? visibleHistory.data?.returns ?? [] : [];
  const blocked = !authenticated || !allowed;
  const errorText = !authenticated
    ? text('Your connected session must be verified to read purchases.', 'ক্রয় দেখতে যাচাইকৃত সেশন লাগবে।')
    : !allowed || visibleList.status === 'denied'
      ? text('You do not have permission to view purchase bills.', 'ক্রয় বিল দেখার অনুমতি নেই।')
      : text('Could not verify purchases from the server. No preview data was loaded.', 'সার্ভার থেকে ক্রয় যাচাই করা যায়নি। কোনো নমুনা তথ্য দেখানো হয়নি।');

  const tabs: [PurchaseTab, string][] = [
    ['purchases', text('Purchases', 'ক্রয়')],
    ['return', text('Purchase return', 'ক্রয় ফেরত')],
    ['return-history', text('Return history', 'ফেরতের ইতিহাস')],
  ];

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title="Purchases" titleBn="ক্রয়"
        description="Purchase stock, manage supplier bills, update purchases and handle purchase returns."
        descriptionBn="পণ্য কেনা, সরবরাহকারীর বিল ও ফেরত দেখুন।"
        actions={<>
          <ConnectedPurchaseDraftsPanel />
          <Button variant="outline" size="sm" disabled title={text('Supplier ledger integration is pending.', 'সরবরাহকারীর খাতা এখনও সংযুক্ত নয়।')}>
            {text('Supplier ledger', 'সরবরাহকারীর খাতা')}
          </Button>
          <Button size="sm" disabled title={text('Server purchase confirmation is not connected.', 'সার্ভারের ক্রয় নিশ্চিতকরণ এখনও সংযুক্ত নয়।')}>
            <Plus className="size-4" /> {text('New purchase', 'নতুন ক্রয়')}
          </Button>
        </>}
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          [text('Purchase total', 'ক্রয়ের মোট'), purchaseMoney(summary?.periodTotalMinor)],
          [text('Due to suppliers', 'সরবরাহকারীর দেনা'), purchaseMoney(summary?.unpaidTotalMinor)],
          [text('Overdue', 'মেয়াদোত্তীর্ণ দেনা'), purchaseMoney(summary?.overdueTotalMinor)],
          [text('Purchase invoices', 'ক্রয় বিল'), summary?.purchaseCount?.toString() ?? '—'],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-[12.5px] text-ink-500">{label}</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">{value}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card shadow-card">
        <div role="tablist" aria-label={text('Purchase sections', 'ক্রয় বিভাগ')} className="flex flex-wrap gap-1 border-b border-border px-3">
          {tabs.map(([value, label]) => (
            <button key={value} type="button" role="tab" aria-selected={tab === value}
              className={'px-2.5 py-2.5 text-[13px] font-medium ' +
                (tab === value ? 'border-b-2 border-teal-600 text-ink' : 'text-ink-500 hover:text-ink')}
              onClick={() => chooseTab(value)}>{label}</button>
          ))}
        </div>
        {tab === 'return' ? (
          <div data-purchase-returnable-review="" className="space-y-3 p-4">
            <p className="text-xs text-ink-500">
              {text('Read-only source review. Supplier refunds, credits and stock returns are not connected for posting.',
                'শুধু মূল বিলের ফেরতযোগ্য তথ্য দেখা যাবে। সরবরাহকারীর টাকা, জমা ও স্টক ফেরত এখনও পোস্ট করা যাবে না।')}
            </p>
            {!authenticated || !allowed ? (
              <p role="alert" className="text-sm text-danger">{errorText}</p>
            ) : !canReviewReturns ? (
              <p role="alert" className="text-sm text-danger">
                {text('You need purchase return permission to review returnable quantities.',
                  'ফেরতযোগ্য পরিমাণ দেখতে ক্রয় ফেরতের অনুমতি প্রয়োজন।')}
              </p>
            ) : returnId === null ? (
              <p role="status" className="text-sm text-ink-500">
                {text('Open Purchases and choose Review returnable quantities on a posted bill.',
                  'ক্রয় তালিকা থেকে পোস্ট করা বিলের ফেরতযোগ্য পরিমাণ যাচাই করুন।')}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-ink">
                    {text('Original purchase return review', 'মূল ক্রয়ের ফেরত যাচাই')}
                  </p>
                  <Button type="button" variant="outline" size="sm"
                    onClick={() => setReturnRetry(revision => revision + 1)}>
                    <RotateCcw aria-hidden className="size-3.5" />
                    {text('Refresh source', 'মূল বিল আবার যাচাই')}
                  </Button>
                </div>
                {visibleReturnable.status === 'loading' && (
                  <p role="status" className="text-sm text-ink-500">
                    {text('Checking the original bill and available stock…',
                      'মূল বিল ও অবশিষ্ট স্টক যাচাই করা হচ্ছে…')}
                  </p>
                )}
                {(visibleReturnable.status === 'denied' || visibleReturnable.status === 'error') && (
                  <p role="alert" className="text-sm text-danger">
                    {visibleReturnable.status === 'denied'
                      ? text('Returnability is not authorized for this session.',
                        'এই সেশনে ফেরতযোগ্য তথ্য দেখার অনুমতি নেই।')
                      : text('Could not verify returnable quantities. No preview values were loaded.',
                        'ফেরতযোগ্য পরিমাণ যাচাই করা যায়নি। কোনো নমুনা তথ্য দেখানো হয়নি।')}
                  </p>
                )}
                {visibleReturnable.status === 'ready' && visibleReturnable.data && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-ink-500">
                      <span className="font-medium text-ink">{visibleReturnable.data.data.number} · {visibleReturnable.data.data.supplierName}</span>
                      <span>{visibleReturnable.data.data.businessDate}</span>
                      <span>{text('Bill outstanding', 'বিলের বকেয়া')}: {purchaseMoney(visibleReturnable.data.data.outstandingMinor)}</span>
                    </div>
                    <Table data-purchase-returnable-table=""
                      scrollRegionLabel={text('Returnable purchase source lines', 'ক্রয় ফেরতযোগ্য পণ্যের তালিকা')}>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="h-9 text-xs">{text('Product', 'পণ্য')}</TableHead>
                          <TableHead className="h-9 text-right text-xs">{text('Received', 'কেনা হয়েছে')}</TableHead>
                          <TableHead className="h-9 text-right text-xs">{text('Already returned', 'আগে ফেরত')}</TableHead>
                          <TableHead className="h-9 text-right text-xs">{text('Unreturned', 'ফেরত বাকি')}</TableHead>
                          <TableHead className="h-9 text-right text-xs">{text('In stock', 'বর্তমান স্টক')}</TableHead>
                          <TableHead className="h-9 text-right text-xs">{text('Reviewable now', 'এখন যাচাইযোগ্য')}</TableHead>
                          <TableHead className="h-9 text-right text-xs">{text('Credit already posted', 'আগের জমা')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {visibleReturnable.data.data.lines.map(line => (
                          <TableRow key={line.purchaseLineId} className="text-[13px]">
                            <TableCell className="py-2">
                              <span className="font-medium text-ink">{line.productName}</span>
                            </TableCell>
                            <TableCell className="py-2 text-right">{line.qtyReceived / 1000} {line.unitName}</TableCell>
                            <TableCell className="py-2 text-right">{line.qtyReturned / 1000} {line.unitName}</TableCell>
                            <TableCell className="py-2 text-right">{line.qtyReturnable / 1000} {line.unitName}</TableCell>
                            <TableCell className="py-2 text-right">{line.qtyRemainingInLot / 1000} {line.unitName}</TableCell>
                            <TableCell className="py-2 text-right font-medium">
                              {Math.min(line.qtyReturnable, line.qtyRemainingInLot) / 1000} {line.unitName}
                            </TableCell>
                            <TableCell className="py-2 text-right">{purchaseMoney(line.valueReturnedMinor)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    <p className="text-xs text-ink-500">
                      {text('Quantities use the current base-unit label; historical compound units and final supplier settlement are not yet connected.',
                        'পরিমাণ বর্তমান মূল এককে দেখানো হয়েছে; আগের যৌগিক একক ও সরবরাহকারীর চূড়ান্ত নিষ্পত্তি এখনও সংযুক্ত নয়।')}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        ) : tab === 'return-history' ? (
          <div data-purchase-return-history="" className="space-y-3 p-4">
            <p className="text-xs text-ink-500">
              {text('Read-only server return records. No supplier refund, credit, void or inventory movement can be posted here.',
                'এখানে সার্ভারের ফেরতের ইতিহাস শুধু দেখা যাবে। টাকা, জমা, বাতিল বা স্টক পরিবর্তন করা যাবে না।')}
            </p>
            {!authenticated || !allowed ? (
              <p role="alert" className="text-sm text-danger">{errorText}</p>
            ) : !canViewHistory ? (
              <p role="alert" className="text-sm text-danger">
                {text('You do not have permission to view supplier return history.',
                  'সরবরাহকারীর ফেরতের ইতিহাস দেখার অনুমতি নেই।')}
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">
                    {text('Supplier return history', 'সরবরাহকারীর ফেরতের ইতিহাস')}
                  </h3>
                  <Button type="button" variant="outline" size="sm"
                    onClick={() => setHistoryRevision(value => value + 1)}>
                    <RotateCcw aria-hidden className="size-3.5" />
                    {text('Refresh history', 'ইতিহাস আবার দেখুন')}
                  </Button>
                </div>
                {visibleHistory.status === 'loading' && (
                  <p role="status" className="text-sm text-ink-500">
                    {text('Loading verified supplier returns…',
                      'যাচাইকৃত সরবরাহকারী ফেরতের তালিকা আনা হচ্ছে…')}
                  </p>
                )}
                {(visibleHistory.status === 'denied' || visibleHistory.status === 'error') && (
                  <p role="alert" className="text-sm text-danger">
                    {visibleHistory.status === 'denied'
                      ? text('You are not authorized to read this supplier return history.',
                        'সরবরাহকারীর এই ফেরতের ইতিহাস দেখার অনুমতি নেই।')
                      : text('Could not verify supplier returns. No preview entries were loaded.',
                        'সরবরাহকারীর ফেরত যাচাই করা যায়নি। কোনো নমুনা তথ্য দেখানো হয়নি।')}
                  </p>
                )}
                {visibleHistory.status === 'ready' && visibleHistory.data && (
                  <>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-500">
                      <span>{text('Return value', 'ফেরতের মূল্য')}: <strong className="text-ink">
                        {purchaseMoney(visibleHistory.data.totalValueMinor)}
                      </strong></span>
                      <span>{text('Actual money received', 'বাস্তবে টাকা পাওয়া')}: <strong className="text-ink">
                        {purchaseMoney(visibleHistory.data.totalReceivedMinor)}
                      </strong></span>
                    </div>
                    {historyRows.length === 0 ? (
                      <p role="status" className="rounded-md border border-border p-4 text-sm text-ink-500">
                        {text('No verified supplier returns on this page.', 'এই পৃষ্ঠায় কোনো যাচাইকৃত সরবরাহকারীর ফেরত নেই।')}
                      </p>
                    ) : (
                      <Table data-purchase-return-history-table=""
                        scrollRegionLabel={text('Supplier returns history table', 'সরবরাহকারী ফেরতের তালিকা')}>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="h-9 text-xs">{text('Return / source', 'ফেরত / মূল বিল')}</TableHead>
                            <TableHead className="h-9 text-xs">{text('Supplier', 'সরবরাহকারী')}</TableHead>
                            <TableHead className="h-9 text-right text-xs">{text('Return value', 'ফেরতের মূল্য')}</TableHead>
                            <TableHead className="h-9 text-right text-xs">{text('Money received', 'টাকা পাওয়া')}</TableHead>
                            <TableHead className="h-9 text-right text-xs">{text('Supplier credit', 'সরবরাহকারীর জমা')}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {historyRows.map(item => (
                            <TableRow key={item.id} className="text-[13px]">
                              <TableCell className="py-2">
                                <span className="block font-medium text-ink">{item.number}</span>
                                <span className="block text-[11px] text-ink-500">
                                  {item.purchaseNumber} · {item.businessDate}
                                </span>
                                {item.lines.map(line => (
                                  <span key={line.id} className="block text-[11px] text-ink-500">
                                    {line.productName} · {line.qty / 1000} {line.unitName}
                                  </span>
                                ))}
                              </TableCell>
                              <TableCell className="py-2">{item.supplierName}</TableCell>
                              <TableCell className="py-2 text-right">{purchaseMoney(item.returnValueMinor)}</TableCell>
                              <TableCell className="py-2 text-right">{purchaseMoney(item.receivedMinor)}</TableCell>
                              <TableCell className="py-2 text-right">{purchaseMoney(item.creditMinor)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <Button type="button" size="sm" variant="outline"
                        disabled={historyCursor === null} onClick={() => setHistoryCursor(null)}>
                        {text('First page', 'প্রথম পৃষ্ঠা')}
                      </Button>
                      <Button type="button" size="sm" variant="outline"
                        disabled={!visibleHistory.data.nextCursor}
                        onClick={() => setHistoryCursor(visibleHistory.data?.nextCursor ?? null)}>
                        {text('Next', 'পরবর্তী')}
                      </Button>
                    </div>
                    <p className="text-xs text-ink-500">
                      {text('Amounts are server-recorded. Dates and quantities use source base units; this list does not establish whether a return was later voided.',
                        'অঙ্ক সার্ভারের রেকর্ড থেকে এসেছে। পরিমাণ মূল এককে; কোনো ফেরত পরে বাতিল হয়েছে কি না, এই তালিকা তা নিশ্চিত করে না।')}
                    </p>
                  </>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            <div data-purchases-filterbar="" className="grid grid-cols-[minmax(0,1fr)_160px_36px] items-center gap-2 border-b border-border p-3 max-[450px]:grid-cols-[minmax(0,1fr)_120px_36px]">
              <div className="relative min-w-0">
                <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
                <Input className="pl-8" aria-label={text('Search purchases', 'ক্রয় খুঁজুন')}
                  placeholder={text('Purchase ID or supplier', 'ক্রয় নম্বর বা সরবরাহকারী')}
                  value={search} onChange={e => updateSearch(e.target.value)} />
              </div>
              <FormSelect aria-label={text('Purchase settlement', 'ক্রয়ের পরিশোধ অবস্থা')}
                value={settlement} onChange={e => updateSettlement(e.target.value)}
                options={[
                  { value: 'ALL', label: text('All status', 'সব অবস্থা') },
                  { value: 'PAID', label: text('Paid', 'পরিশোধ') },
                  { value: 'UNPAID', label: text('Due / partial', 'বাকি / আংশিক') },
                ]} />
              <Button type="button" variant="outline" size="icon" aria-label={text('Reset filters', 'ফিল্টার মুছুন')}
                className="size-9" onClick={reset}><RotateCcw className="size-4" /></Button>
            </div>
            {(blocked || visibleList.status === 'denied' || visibleList.status === 'error') && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-4 text-sm text-danger">
                <span>{errorText}</span>
                {!blocked && visibleList.status === 'error' &&
                  <Button variant="outline" size="sm" onClick={() => setRetryVersion(version => version + 1)}>
                    {text('Retry', 'আবার চেষ্টা করুন')}
                  </Button>}
              </div>
            )}
            {!blocked && visibleList.status === 'loading' && <p role="status" className="p-4 text-sm text-ink-500">
              {text('Loading verified purchases…', 'যাচাইকৃত ক্রয় আনা হচ্ছে…')}
            </p>}
            {!blocked && visibleList.status === 'ready' && (
              <>
                <Table data-purchases-table="" className="table-fixed md:table-auto" scrollRegionLabel={text('Purchases table', 'ক্রয়ের তালিকা')}>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-9 pl-3 pr-1 text-xs md:px-4">{text('Purchase', 'ক্রয়')}</TableHead>
                      <TableHead className="hidden h-9 text-xs md:table-cell">{text('Supplier', 'সরবরাহকারী')}</TableHead>
                      <TableHead className="hidden h-9 text-xs lg:table-cell">{text('Items', 'পণ্য')}</TableHead>
                      <TableHead className="h-9 text-right text-xs">{text('Total', 'মোট')}</TableHead>
                      <TableHead className="hidden h-9 text-right text-xs md:table-cell">{text('Paid', 'পরিশোধ')}</TableHead>
                      <TableHead className="hidden h-9 text-right text-xs md:table-cell">{text('Due', 'বাকি')}</TableHead>
                      <TableHead className="hidden h-9 text-xs lg:table-cell">{text('Status', 'অবস্থা')}</TableHead>
                      <TableHead className="h-9 text-right text-xs">{text('Action', 'কাজ')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map(row => (
                      <TableRow key={row.id} className="text-[13px]">
                        <TableCell className="py-2 pl-3 pr-1 md:px-4">
                          <span className="block font-medium text-ink">{row.number}</span>
                          <span data-table-helper="" className="block text-[11px] text-ink-400">{row.businessDate}</span>
                          <span className="block text-xs text-teal-700 md:hidden">{row.supplierName}</span>
                        </TableCell>
                        <TableCell className="hidden py-2 md:table-cell">{row.supplierName}</TableCell>
                        <TableCell className="hidden py-2 lg:table-cell">{row.lineCount}</TableCell>
                        <TableCell className="py-2 text-right font-medium">{purchaseMoney(row.grandTotalMinor)}</TableCell>
                        <TableCell className="hidden py-2 text-right md:table-cell">{purchaseMoney(row.paidMinor)}</TableCell>
                        <TableCell className="hidden py-2 text-right md:table-cell">{purchaseMoney(row.dueMinor)}</TableCell>
                        <TableCell className="hidden py-2 lg:table-cell"><Settlement row={row} /></TableCell>
                        <TableCell className="py-2 pr-3 text-right">
                          <Button type="button" variant="ghost" size="sm"
                            aria-label={text('View bill', 'বিল দেখুন') + ' ' + row.number}
                            onClick={() => setSelected({ identity, id: row.id })}>
                            <Eye aria-hidden className="size-4" />
                            <span className="sr-only">{text('View bill', 'বিল দেখুন')}</span>
                          </Button>
                          {canReviewReturns && row.status === 'POSTED' && (
                            <Button type="button" variant="ghost" size="sm"
                              aria-label={text('Review returnable quantities', 'ফেরতযোগ্য পরিমাণ যাচাই') + ' ' + row.number}
                              onClick={() => reviewReturn(row.id)}>
                              <CornerUpLeft aria-hidden className="size-4" />
                              <span className="sr-only">{text('Review returnable quantities', 'ফেরতযোগ্য পরিমাণ যাচাই')}</span>
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                    {rows.length === 0 && <TableRow><TableCell colSpan={8} className="p-5 text-center text-sm text-ink-500">
                      {text('No verified purchases match these filters.', 'এই ফিল্টারে কোনো যাচাইকৃত ক্রয় পাওয়া যায়নি।')}
                    </TableCell></TableRow>}
                  </TableBody>
                </Table>
                <div className="flex justify-end gap-2 border-t border-border p-3">
                  <Button variant="outline" size="sm" disabled={cursor === null} onClick={() => setCursor(null)}>
                    {text('First page', 'প্রথম পৃষ্ঠা')}
                  </Button>
                  <Button variant="outline" size="sm" disabled={!visibleList.data?.page.nextCursor}
                    onClick={() => setCursor(visibleList.data?.page.nextCursor ?? null)}>
                    {text('Next', 'পরবর্তী')}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </div>

      <Dialog open={selectedId !== null} onOpenChange={open => { if (!open) setSelected(null); }}>
        <DialogContent role="dialog" aria-label={text('Purchase bill details', 'ক্রয় বিলের বিবরণ')}
          className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{currentDetail?.number ?? text('Purchase bill', 'ক্রয় বিল')}</DialogTitle>
            <DialogDescription>{currentDetail
              ? [currentDetail.businessDate, currentDetail.supplierName].join(' · ')
              : text('Reading source bill…', 'মূল বিল যাচাই করা হচ্ছে…')}</DialogDescription>
          </DialogHeader>
          {selectedId && !blocked && visibleDetail.status === 'loading' &&
            <p role="status" className="text-sm text-ink-500">{text('Loading verified bill…', 'যাচাইকৃত বিল আনা হচ্ছে…')}</p>}
          {selectedId && (blocked || visibleDetail.status === 'denied' || visibleDetail.status === 'error') &&
            <p role="alert" className="text-sm text-danger">{text('Could not verify this bill. No preview bill was displayed.',
              'এই বিল যাচাই করা যায়নি। কোনো নমুনা বিল দেখানো হয়নি।')}</p>}
          {currentDetail && (
            <div className="space-y-3 text-sm">
              <p>{text('Supplier', 'সরবরাহকারী')}: <strong>{currentDetail.supplierName}</strong></p>
              {currentDetail.supplierBillRef &&
                <p>{text('Supplier reference', 'সরবরাহকারীর রেফারেন্স')}: {currentDetail.supplierBillRef}</p>}
              <div className="grid grid-cols-3 gap-2 rounded-md border border-border p-3">
                <div>{text('Total', 'মোট')}<p className="font-semibold">{purchaseMoney(currentDetail.grandTotalMinor)}</p></div>
                <div>{text('Paid', 'পরিশোধ')}<p className="font-semibold">{purchaseMoney(currentDetail.paidMinor)}</p></div>
                <div>{text('Due', 'বাকি')}<p className="font-semibold">{purchaseMoney(currentDetail.dueMinor)}</p></div>
              </div>
              <div className="divide-y divide-border rounded-md border border-border">
                {currentDetail.lines.map(line => (
                  <div key={line.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-xs">
                    <div><p className="font-medium text-ink">{line.productName}</p>
                      <p className="text-ink-500">{line.qty / 1000} {line.unitName}
                        {line.expiryDate ? ' · ' + text('Expiry', 'মেয়াদ') + ': ' + line.expiryDate : ''}</p>
                    </div>
                    <div className="text-right">{purchaseMoney(line.lineTotalMinor)}</div>
                  </div>
                ))}
              </div>
              {currentDetail.payments && currentDetail.payments.length > 0 && (
                <section className="rounded-md border border-border">
                  <h3 className="border-b border-border px-3 py-2 font-medium">{text('Payments', 'পরিশোধ')}</h3>
                  {currentDetail.payments.map(payment => (
                    <div key={payment.id} className="flex justify-between gap-2 px-3 py-2 text-xs">
                      <span>{payment.number} · {payment.accountName}</span>
                      <span>{purchaseMoney(payment.amountMinor)}</span>
                    </div>
                  ))}
                </section>
              )}
              {canReviewReturns && currentDetail.status === 'POSTED' && (
                <Button type="button" variant="outline" size="sm" onClick={() => reviewReturn(currentDetail.id)}>
                  <CornerUpLeft aria-hidden className="size-4" />
                  {text('Review returnable quantities', 'ফেরতযোগ্য পরিমাণ যাচাই')}
                </Button>
              )}
              <p className="text-xs text-ink-500">{text('This is a read-only server bill. Posting, payment and correction require separate integration.',
                'এটি সার্ভারের শুধু দেখার বিল। নতুন ক্রয়, পরিশোধ ও সংশোধন আলাদা সংযোগে হবে।')}</p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PreviewPurchases() {
  const {text,language}=useUiCopy();
  const { snapshot: sessionSnapshot } = useSession();
  const pl=(s:string)=>purchaseLabel(language,s);
  const navigate = useNavigate();
  const location = useLocation();
  const { flashRow, rowProps } = useRowFlash();
  const [searchParams,setSearchParams]=useSearchParams();
  const routeTab=searchParams.get('tab');
  const [tab,setTab]=useState<Tab>(()=>routeTab==='return'||routeTab==='return-history'?routeTab:'purchases');
  useEffect(()=>{setTab(routeTab==='return'||routeTab==='return-history'?routeTab:'purchases');},[routeTab]);
  const flashedPurchaseId = (location.state as { flashedPurchaseId?: string } | null)?.flashedPurchaseId;
  useEffect(()=>{if(flashedPurchaseId)flashRow(flashedPurchaseId);},[flashedPurchaseId,flashRow]);
  const chooseTab=(value:Tab)=>{setTab(value);setSearchParams(current=>{
   const next=new URLSearchParams(current);if(value==='purchases')next.delete('tab');else next.set('tab',value);return next;
  },{replace:true});};
  const liveMode = isSherErpLiveModeActive();
  const isMobile = useMediaQuery('(max-width: 639px)');
  const canSeeCosts = useMemo(() => {
    if (sessionSnapshot.status !== 'authenticated') return true;
    const isStaff = sessionSnapshot.features.includes('staff-rbac');
    return canViewPurchaseCost({
      isStaff,
      role: sessionSnapshot.roleName,
      permissions: sessionSnapshot.staffPermissions ?? sessionSnapshot.permissions,
    });
  }, [sessionSnapshot]);
  const [purchases,setPurchases] = useState<Purchase[]>(availablePurchases);
  const [sourceAction,setSourceAction]=useState<{purchase:Purchase;mode:'correction'|'payment'|'return'}|null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Purchase | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteGuardError, setDeleteGuardError] = useState<PurchaseGuardDescription | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteReturnTarget, setDeleteReturnTarget] = useState<{ id: string; purchase: string } | null>(null);
  const [deleteReturnReason, setDeleteReturnReason] = useState('');
  const [deletingReturn, setDeletingReturn] = useState(false);
  const [deletedReturnIds, setDeletedReturnIds] = useState<string[]>([]);
  const [mobileMenuPurchase, setMobileMenuPurchase] = useState<Purchase | null>(null);
  const [events,setEvents]=useState(availablePurchaseEvents);
  const [hydratedReturns, setHydratedReturns] = useState(availableHydratedPurchaseReturns);
  useEffect(
    () =>
      subscribePurchasesPreview(() => {
        setPurchases(availablePurchases());
        setEvents(availablePurchaseEvents());
        setHydratedReturns(availableHydratedPurchaseReturns());
      }),
    [],
  );
  const returnHistory = useMemo(() => {
    const sessionRows = events
      .filter((e) => e.kind === 'return')
      .map((e) => ({
        id: e.id,
        date: e.date,
        purchase: e.before.ref,
        supplier: e.before.supplier,
        items: (e.lines ?? [])
          .map((l) => (e.before.cartSnapshot?.[l.index]?.product.name ?? 'Product') + ' · ' + l.quantity + ' base units')
          .join(', '),
        amount: e.amount,
        method: e.settlement === 'cash' ? 'Refund ' + taka(e.refund) : 'Supplier credit',
        reason: e.reason,
        dueReduction: e.dueReduction,
        excessRefund: e.refund,
        proratedLandedCostReversal: e.proratedLandedCostReversal,
      }));
    const seen = new Set(sessionRows.map((r) => r.id));
    const serverRows = hydratedReturns.filter((r) => !seen.has(r.id));
    return [
      ...sessionRows,
      ...serverRows,
      ...(isSherErpLiveModeActive() ? [] : sampleReturnHistory),
    ].filter((item) => !deletedReturnIds.includes(item.id));
  }, [events, hydratedReturns, deletedReturnIds]);
  const [historySource,setHistorySource]=useState<Purchase|null>(null);
  const position=(p:Purchase)=>purchasePosition(p,events);
  const updated=(p:Purchase)=>{setPurchases(availablePurchases());setEvents(availablePurchaseEvents());setReturnPurchase(p);setSourceAction(null);flashRow(p.id);toast.success(liveMode?text('Purchase updated','ক্রয় হালনাগাদ হয়েছে'):text('Purchase preview saved','ক্রয়ের প্রিভিউ সংরক্ষিত'),liveMode?undefined:{description:text('Source history retained; backend posting is not connected.','আগের হিসাবের ইতিহাস আছে। আসল সার্ভারের খাতায় লেখা হয়নি।')});};
  const [detail, setDetail] = useState<BillDetail | null>(null);
  const routeQuery=searchParams.get('q') ?? '';
  const [query, setQuery] = useState(routeQuery);
  useEffect(()=>setQuery(routeQuery),[routeQuery]);
  const [returnQuery, setReturnQuery] = useState('');
  const [returnPurchase, setReturnPurchase] = useState<Purchase | null>(null);
  const [supplierFilter, setSupplierFilter] = useState('All suppliers');
  const [statusFilter, setStatusFilter] = useState('All status');
  const [advancedFiltersOpen,setAdvancedFiltersOpen] = useState(false);
  const activeAdvancedCount = Number(supplierFilter !== 'All suppliers') + Number(statusFilter !== 'All status');
  const [returnError, setReturnError] = useState('');
  const buildBillLines = (p: Purchase) => {
    const prods = availableProducts();
    return (p.inventoryLines ?? []).map((line, idx) => {
      const snap = p.cartSnapshot?.[idx];
      const prod = snap?.product ?? prods.find((pr) => pr.id === line.productId);
      const unitLabel = prod?.unit ?? 'Pcs';
      return {
        name: prod?.name ?? line.productId,
        qty: `${line.quantity} ${unitLabel}`,
        unitCost: line.unitCost ?? 0,
        landedUnitCost: line.effectiveLandedUnitCost,
        allocatedExtraCost: line.allocatedExtraCost,
        total: Math.round(line.quantity * (line.unitCost ?? 0) * 100) / 100,
      };
    });
  };
  const openBill = (p: Purchase) =>
    setDetail({
      ref: p.ref,
      date: p.date,
      party: p.supplier,
      partyId: p.supplierId,
      description: p.items,
      memoNo: p.memoNo,
      notes: p.notes,
      subtotal: p.subtotal,
      discount: p.discount,
      rounding: p.rounding,
      total: position(p).total,
      paid: position(p).paid,
      payments: p.payments,
      extraCosts: p.extraCosts,
      lines: buildBillLines(p),
      receipt: p.receipt,
      hideCosts: !canSeeCosts,
    });
  const resetFilters = () => { setQuery(''); setSupplierFilter('All suppliers'); setStatusFilter('All status'); };
  const printPurchase = (p: Purchase) => {
    const pos = position(p);
    const props = buildPurchaseBillReceiptProps({
      ref: p.ref,
      date: p.date,
      supplier: p.supplier,
      memoNo: p.memoNo,
      notes: p.notes,
      items: p.items,
      subtotal: canSeeCosts ? p.subtotal : 0,
      discount: canSeeCosts ? p.discount : 0,
      rounding: canSeeCosts ? p.rounding : 0,
      total: canSeeCosts ? pos.total : 0,
      paid: canSeeCosts ? pos.paid : 0,
      payments: canSeeCosts ? p.payments : [],
      extraCosts: canSeeCosts ? p.extraCosts : [],
      lines: canSeeCosts
        ? buildBillLines(p)
        : buildBillLines(p).map((l) => ({ name: l.name, qty: l.qty, unitCost: 0, total: 0 })),
      language,
    });
    if (!printReceipt(props)) {
      toast.error(text('Could not start print preview.', 'প্রিন্ট প্রিভিউ শুরু করা যায়নি।'));
    }
  };
  const printPurchaseReturn = (
    item: {
      id: string;
      date: string;
      purchase: string;
      supplier: string;
      items: string;
      amount: number;
      method: string;
      reason?: string;
      dueReduction?: number;
      excessRefund?: number;
      proratedLandedCostReversal?: number;
    },
    paperOverride?: PrintPaperSize,
  ) => {
    const props = buildPurchaseReturnReceiptProps({
      returnId: item.id,
      purchaseRef: item.purchase,
      date: item.date,
      supplier: item.supplier,
      items: item.items,
      amount: canSeeCosts ? item.amount : 0,
      dueReduction: canSeeCosts ? item.dueReduction : undefined,
      excessRefund: canSeeCosts ? item.excessRefund : undefined,
      proratedLandedCostReversal: canSeeCosts ? item.proratedLandedCostReversal : undefined,
      method: item.method,
      reason: item.reason,
      language,
    });
    if (!printReceipt(props, undefined, paperOverride ? { paperOverride } : {})) {
      toast.error(text('Could not start print preview.', 'প্রিন্ট প্রিভিউ শুরু করা যায়নি।'));
    }
  };
  const reviewReturn = (p: Purchase) => { setReturnPurchase(p); setReturnQuery(p.ref); setReturnError(''); chooseTab('return'); };

  const filteredPurchases = useMemo(() => purchases.filter(p => {
    const q = query.trim().toLocaleLowerCase();
    const status = position(p).paid >= position(p).total ? 'Paid' : position(p).paid > 0 ? 'Partial' : 'Due';
    return (supplierFilter === 'All suppliers' || p.supplier === supplierFilter)
      && (statusFilter === 'All status' || status === statusFilter)
      && fuzzyMatch(q,[p.ref,p.supplier,p.items,p.date]);
  }), [purchases,events,query,supplierFilter,statusFilter]);

  const purchaseTotal = purchases.reduce((sum, p) => sum + position(p).total, 0);
  const paidTotal = purchases.reduce((sum, p) => sum + position(p).paid, 0);
  const supplierDue = purchaseTotal - paidTotal;
  const returnsTotal = returnHistory.reduce((sum, item) => sum + item.amount, 0);

  const summary = [
    { label: text('Purchase total','ক্রয়ের মোট'), value: taka(purchaseTotal), sub: text(`${purchases.length} purchase invoices`,`${purchases.length}টি ক্রয় বিল`) },
    { label: text('Due to suppliers','সরবরাহকারীকে দেনা'), value: taka(supplierDue), sub: text('Supplier payable · দেনা','সরবরাহকারীর পাওনা'), tone: 'text-danger' },
    { label: text('Paid total','মোট পরিশোধ'), value: taka(paidTotal), sub: text('Cash, bank & mobile','ক্যাশ, ব্যাংক ও মোবাইল') },
    { label: liveMode ? text('Purchase returns','ক্রয় ফেরত') : text('Preview returns','প্রিভিউ ফেরত'), value: taka(returnsTotal), sub: liveMode ? text(`${returnHistory.length} return memos`,`${returnHistory.length}টি ফেরত`) : text(`${returnHistory.length} preview / sample memos`,`${returnHistory.length}টি নমুনা/প্রিভিউ ফেরত`), tone: 'text-warning' }
  ];

  const selectReturnPurchase = () => {
    const q = returnQuery.trim().toLocaleLowerCase();
    setReturnPurchase(null);
    if (!q) { setReturnError('Enter the purchase reference or supplier name.'); return; }
    const exact = purchases.find(p => p.ref.toLocaleLowerCase() === q);
    const matches = exact ? [exact] : purchases.filter(p => fuzzyMatch(q,[p.ref,p.supplier]));
    if (!matches.length) { setReturnError('No purchase found. Check the reference.'); return; }
    if (matches.length > 1) { setReturnError('Several purchases match. Enter the exact purchase reference.'); return; }
    setReturnError(''); setReturnPurchase(matches[0]);
  };

  const tabs: Array<[Tab, string, string]> = [
    ['purchases', pl('Purchases'), pl('Purchase list & management')],
    ['return', text('Purchase return','ক্রয় ফেরত'), text('Review original purchase and return data','কেনা পণ্য ফেরতের হিসাব')],
    ['return-history', text('Return history','ফেরতের ইতিহাস'), text('Sample return history','ফেরতের নমুনা ও ইতিহাস')]
  ];

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title="Purchases"
        titleBn="ক্রয়"
        description="Purchase stock, manage supplier bills, update purchases and handle purchase returns."
        descriptionBn="পণ্য কেনা, সরবরাহকারীর বিল ও ফেরত দেখুন।"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => navigate('/app/parties')}>
              <FileText className="size-4" /> {text('Supplier ledger','সরবরাহকারীর খাতা')}
            </Button>
            <Button size="sm" onClick={() => navigate('/app/purchases/new')}>
              <Plus className="size-4" /> {text('New purchase','নতুন ক্রয়')}
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {summary.map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-[12.5px] text-ink-500">{item.label}</p>
            <p className={`mt-0.5 text-lg font-semibold ${item.tone ?? 'text-ink'}`}>{item.value}</p>
            <p className="font-bn text-[11px] text-ink-400">{item.sub}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card shadow-card">
        <MotionTabList className="flex flex-nowrap gap-1 overflow-x-auto border-b border-border px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
          {tabs.map(([id, label, helper]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => chooseTab(id)}
              title={helper}
              className={`flex items-center gap-1.5 px-2.5 py-2.5 text-[13px] font-medium ${
                tab === id ? 'text-ink' : 'text-ink-500 hover:text-ink'
              }`}>
              {label}
              {id === 'purchases' && (
                <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{purchases.length}</span>
              )}
              {id === 'return-history' && (
                <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{returnHistory.length}</span>
              )}
            <MotionTabIndicator active={tab === id} /></button>
          ))}
        </MotionTabList>

        {tab === 'purchases' && (
          <>
            <div data-purchases-filterbar="" className="border-b border-border p-3">
              <div className="grid grid-cols-[minmax(0,1fr)_36px] items-center gap-2 lg:grid-cols-[minmax(0,1fr)_160px_194px]">
                <div className="relative min-w-0">
                  <Search className="pointer-events-none absolute z-10 left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
                  <Input aria-label={pl('Search purchases')} value={query} onChange={(e)=>setQuery(e.target.value)}
                    className="pl-8" placeholder={text('Search purchase ID, supplier or product','ক্রয় নম্বর, সরবরাহকারী বা পণ্য খুঁজুন')} />
                </div>
                <Button type="button" variant="outline" size="icon"
                  aria-label={text('Advanced filters','আরও ফিল্টার') + (activeAdvancedCount ? ' (' + activeAdvancedCount + ')' : '')}
                  aria-expanded={advancedFiltersOpen} aria-controls="purchase-list-advanced-filters"
                  data-active-filters={activeAdvancedCount>0?'true':'false'}
                  onClick={()=>setAdvancedFiltersOpen(open=>!open)}
                  className={'relative size-9 shrink-0 rounded-md lg:hidden ' +
                    (activeAdvancedCount?'border-teal-500 text-teal-700':'text-ink-500')}>
                  <Filter className="size-4" aria-hidden="true" />
                  {activeAdvancedCount>0 && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-teal-500" />}
                </Button>
                <div id="purchase-list-advanced-filters"
                  className={(advancedFiltersOpen?'grid ':'hidden ')+'col-span-2 grid-cols-1 gap-2 min-[360px]:grid-cols-2 lg:contents'}>
                  <FormSelect aria-label={pl('Purchase supplier filter')} className="min-w-0 w-full"
                    value={supplierFilter} onChange={e=>setSupplierFilter(e.target.value)}
                    options={[{value:'All suppliers',label:text('All suppliers','সব সরবরাহকারী')},...Array.from(new Set(purchases.map(p=>p.supplier)))]} />
                  <div className="flex min-w-0 items-center gap-2">
                    <FormSelect aria-label={pl('Purchase status filter')} className="min-w-0 flex-1"
                      value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}
                      options={['All status','Paid','Partial','Due'].map(v=>({value:v,label:text(v,v==='All status'?'সব অবস্থা':v==='Paid'?'পরিশোধ':v==='Partial'?'আংশিক':'বাকি')}))} />
                    <Button type="button" variant="outline" size="icon" onClick={resetFilters}
                      aria-label={pl('Reset filters')} title={text('Reset all filters','সব ফিল্টার মুছুন')}
                      className="size-9 shrink-0 rounded-md text-ink-500">
                      <RotateCcw className="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </div>
            </div>

            <Table data-purchases-table="" className="table-fixed md:table-auto" scrollRegionLabel={text('Purchases table','ক্রয়ের তালিকা')}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 w-[136px] pl-3 pr-1 text-xs md:w-auto md:px-4" >{text('Purchase','ক্রয়')}</TableHead>
                  <TableHead className="hidden h-9 text-xs md:table-cell" >{text('Supplier','সরবরাহকারী')}</TableHead>
                  <TableHead className="hidden h-9 text-xs xl:table-cell">{text('Items','পণ্য')}</TableHead>
                  <TableHead className="hidden h-9 text-xs xl:table-cell">{text('Memo','রসিদ')}</TableHead>
                  <TableHead className="h-9 w-[110px] px-1 text-right text-xs md:w-auto md:px-4">{text('Total','মোট')}</TableHead>
                  <TableHead className="hidden h-9 text-right text-xs xl:table-cell">{text('Paid','পরিশোধ')}</TableHead>
                  <TableHead className="hidden h-9 text-right text-xs md:table-cell">{text('Due','দেনা')}</TableHead>
                  <TableHead className="hidden h-9 text-xs md:table-cell">{text('Status','অবস্থা')}</TableHead>
                  <TableHead className="sticky right-0 z-10 h-9 w-12 bg-card pl-0 pr-3 text-right text-xs">{text('Action','কাজ')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredPurchases.map((p) => {
                  const open = () => openBill(p);
                  return (
                    <TableRow key={p.id} {...rowProps(p.id)} className="cursor-pointer text-[13px]" onClick={open}>
                      <TableCell className="w-[136px] min-w-0 py-2 pl-3 pr-1 md:w-auto md:px-4">
                        <span className="whitespace-nowrap font-medium text-ink">{p.ref}</span>
                        <span data-table-helper="" className="block text-[11px] text-ink-400">{p.date}</span>
                        <Link to={`/app/parties?id=${p.supplierId}`} onClick={(e)=>e.stopPropagation()}
                          className="mt-1 block max-w-[152px] break-words text-xs font-medium text-teal-700 hover:underline md:hidden">
                          {p.supplier}
                        </Link>
                      </TableCell>
                      <TableCell className="hidden py-2 md:table-cell">
                        <Link
                          to={`/app/parties?id=${p.supplierId}`}
                          onClick={(e) => e.stopPropagation()}
                          className="font-medium text-teal-700 hover:underline">
                          {p.supplier}
                        </Link>
                      </TableCell>
                      <TableCell className="hidden max-w-[260px] truncate py-2 text-ink-600 xl:table-cell">{p.items}</TableCell>
                      <TableCell className="hidden py-2 xl:table-cell"><ReceiptThumb src={p.receipt} onClick={open} /></TableCell>
                      <TableCell className="w-[110px] min-w-0 py-2 pl-1 pr-1 text-right font-medium md:w-auto md:px-4">
                        <span className="whitespace-nowrap">{canSeeCosts ? taka(position(p).total) : '—'}</span>
                        <span data-table-helper="" className="block text-[11px] font-normal text-ink-500 md:hidden">
                          {canSeeCosts ? `${text('Due','দেনা')} ${position(p).due > 0 ? taka(position(p).due) : '—'}` : '—'}
                        </span>
                        <span className="mt-0.5 flex justify-end md:hidden"><PayStatus total={position(p).total} paid={position(p).paid} /></span>
                      </TableCell>
                      <TableCell className="hidden py-2 text-right text-ink-600 xl:table-cell">{canSeeCosts ? taka(position(p).paid) : '—'}</TableCell>
                      <TableCell className={`hidden py-2 text-right md:table-cell ${canSeeCosts && position(p).due > 0 ? 'font-medium text-danger' : 'text-ink-400'}`}>
                        {canSeeCosts && position(p).due > 0 ? taka(position(p).due) : '—'}
                      </TableCell>
                      <TableCell className="hidden py-2 md:table-cell"><PayStatus total={position(p).total} paid={position(p).paid} /></TableCell>
                      <TableCell className="sticky right-0 z-10 w-12 bg-card py-2 pl-0 pr-3 text-right">
                        <div onClick={e=>e.stopPropagation()}>
                          {isMobile ? (
                            <ActionMenuTrigger
                              onClick={() => setMobileMenuPurchase(p)}
                              label={`${pl("Actions for")} ${p.ref}`}
                              expanded={mobileMenuPurchase?.id === p.id}
                            />
                          ) : (
                            <FloatingPanel label={`${pl("Actions for")} ${p.ref}`} width={200}
                              trigger={({open,toggle})=><ActionMenuTrigger onClick={toggle}
                                label={`${pl("Actions for")} ${p.ref}`} expanded={open} />}>
                              {close => <ActionMenuList>
                                <ActionMenuItem icon={Eye} onClick={() => {close();openBill(p);}}>{text('View bill','বিল দেখুন')}</ActionMenuItem>
                                <ActionMenuItem icon={Printer} onClick={() => {close();printPurchase(p);}}>{text('Print bill','বিল প্রিন্ট')}</ActionMenuItem>
                                <ActionMenuItem icon={Pencil} disabled={!sourceEditable(p)||events.some(e=>e.purchaseId===p.id&&e.kind!=='correction')} title={pl('Complete original snapshots and no later allocations required')} onClick={()=>{close();setSourceAction({purchase:p,mode:'correction'});}}>{text('Correct purchase','ক্রয় সংশোধন')}</ActionMenuItem>
                                <ActionMenuDivider />
                                <ActionMenuItem icon={Banknote} disabled={!sourceEditable(p)||position(p).due<=0} title={pl('Payment needs a complete source bill with supplier due')} onClick={()=>{close();setSourceAction({purchase:p,mode:'payment'});}}>{text('Pay due','বাকি দিন')}</ActionMenuItem>
                                <ActionMenuItem icon={CornerUpLeft} onClick={() => {close();reviewReturn(p);}}>{text('Review return','ফেরত যাচাই')}</ActionMenuItem>
                                <ActionMenuItem icon={History} onClick={()=>{close();setHistorySource(p);}}>{text('Source history','পরিবর্তনের ইতিহাস')}</ActionMenuItem>
                                <ActionMenuDivider />
                                <ActionMenuItem icon={Trash2} tone="destructive" onClick={()=>{close();setDeleteReason('');setDeleteGuardError(null);setDeleteTarget(p);}}>
                                  {text('Delete / cancel purchase','ক্রয় বাতিল / মুছুন')}
                                </ActionMenuItem>
                              </ActionMenuList>}
                            </FloatingPanel>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {!filteredPurchases.length && (
                  <TableRow>
                    <TableCell colSpan={9} className="p-0">
                      <FeedbackState
                        compact
                        kind={purchases.length === 0 ? 'empty' : 'no-results'}
                        title={purchases.length === 0 ? text('No purchases yet', 'এখনো কোনো ক্রয় নেই') : text('No purchases match', 'কোনো ক্রয় মেলেনি')}
                        titleBn={purchases.length === 0 ? 'নতুন ক্রয় এন্ট্রি করলে স্টক ও সরবরাহকারীর হিসাব এখানে দেখাবে।' : 'ফিল্টার বা তারিখ পরিবর্তন করে দেখুন।'}
                        action={purchases.length === 0
                          ? { label: text('New purchase', 'নতুন ক্রয়'), onClick: () => navigate('/app/purchases/new') }
                          : { label: text('Reset filters', 'ফিল্টার মুছুন'), onClick: resetFilters }}
                      />
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </>
        )}

        {tab === 'return' && (
          <div className="p-4">
            <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
              <div className="rounded-xl border border-border bg-ink-50/50 p-4">
                <div className="mb-3 flex items-start gap-2">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                    <Search className="size-4" />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{text('Find original purchase','আগের ক্রয় খুঁজুন')}</h3>
                    <p className="text-xs text-ink-500">{text('Search by Purchase ID or supplier name.','ক্রয় নম্বর বা সরবরাহকারীর নাম দিয়ে খুঁজুন।')}</p>
                  </div>
                </div>
                <div className="space-y-2">
                  <Input
                    value={returnQuery}
                    onChange={(e) => setReturnQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && selectReturnPurchase()}
                    aria-label={text("Find purchase reference","ক্রয় নম্বর খুঁজুন")}
                    placeholder={pl('PUR-000117 or supplier name')}
                  />
                  <Button className="w-full" onClick={selectReturnPurchase}>
                    <Search className="size-4" /> {pl('Find purchase')}
                  </Button>
                  {returnError && <p role="alert" className="text-xs text-danger">{pl(returnError)}</p>}
                </div>
                <div className="mt-4 border-t border-border pt-3 text-xs text-ink-500">
                  {text('Returns need original item prices, historical units and remaining returnable quantities. No refund or stock movement is posted in this source review.','পণ্য ফেরতের জন্য আগের কেনা দাম, একক ও কতটা ফেরত দেওয়া যাবে তা দেখুন। এই প্রিভিউতে আসল টাকা বা স্টক বদলাবে না।')}
                </div>
              </div>

              <div role="region" aria-label={pl('Purchase return source')} className="min-w-0 rounded-xl border border-border bg-card">
                {!returnPurchase ? (
                  <div className="flex min-h-64 flex-col items-center justify-center px-6 text-center">
                    <Undo2 className="mb-3 size-8 text-helper" />
                    <p className="text-sm font-medium text-ink">{text('No purchase selected','কোনো ক্রয় বাছা হয়নি')}</p>
                    <p className="mt-1 max-w-md text-xs text-ink-500">
                      {pl('Enter a purchase reference to review its source. Never calculate a refund from a bill summary.')}
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col gap-2 border-b border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-semibold text-ink">{returnPurchase.ref}</p>
                        <p className="text-xs text-ink-500">{returnPurchase.supplier} · {returnPurchase.date}</p>
                      </div>
                      <StatusBadge tone="teal">{pl('Source review')}</StatusBadge>
                    </div>
                    <div className="space-y-3 p-4">
                      <p className="text-sm text-ink">{returnPurchase.items}</p>
                      <dl className="grid grid-cols-3 gap-2 rounded-lg bg-ink-50 p-3 text-xs">
                        <div><dt className="text-ink-500">{pl('Bill total')}</dt><dd className="font-semibold">{taka(returnPurchase.total)}</dd></div>
                        <div><dt className="text-ink-500">{pl('Paid')}</dt><dd>{taka(returnPurchase.paid)}</dd></div>
                        <div><dt className="text-ink-500">{pl('Due')}</dt><dd>{taka(returnPurchase.total-returnPurchase.paid)}</dd></div>
                      </dl>
                      {!!returnPurchase.inventoryLines?.length && <section aria-label={pl('Purchase source item snapshots')} className="space-y-2 rounded-lg border border-border p-3 text-xs">
                        <h4 className="font-semibold text-ink">{pl('Original item snapshots')}</h4>
                        {returnPurchase.inventoryLines.map((line,i) => <div key={i} className="flex flex-wrap justify-between gap-2 border-t border-border pt-2">
                          <span>{availableProducts().find(p => p.id === line.productId)?.name ?? line.productId}</span>
                          <span>{line.quantity} {pl('base units')} · {pl('Cost')} {line.unitCost === undefined ? pl('not available') : taka(line.unitCost)} {pl('per base unit')}</span>
                        </div>)}
                      </section>}
                      {sourceReturnable(returnPurchase)?<Button onClick={()=>setSourceAction({purchase:returnPurchase,mode:'return'})}>{pl('Choose return quantities')}</Button>:                      <div role="status" className="rounded-lg border border-border bg-warning-bg p-3 text-xs text-ink-700">
                        <p className="font-semibold">{pl('Return quantities unavailable · ফেরতযোগ্য পরিমাণ নেই')}</p>
                        <p className="mt-1">{pl('Check the original bill and previous returns first. Summary-only bills and tracked-stock returns need verified original units, serials/batches and allocation data from integration.')}</p>
                        <p className="mt-1">{pl('No return, refund or supplier credit has been recorded.')}</p>
                      </div>}
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="outline" onClick={() => setReturnPurchase(null)}>{pl('Choose another purchase')}</Button>
                        <Button onClick={() => openBill(returnPurchase)}>{pl('View original bill')}</Button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'return-history' && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-3">
              <div>
                <p className="text-[13px] font-medium text-ink">{pl('Purchase return history')}</p>
                <p className="text-[11px] text-ink-500">{pl('Preview and sample history · refunds and source purchases. Not live accounting records.')}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => downloadReport('hisabiq-purchase-return-preview.csv', ['Reference','Date','Purchase','Supplier','Items','Amount','Method'], returnHistory.map(item => [item.id,item.date,item.purchase,item.supplier,item.items,item.amount,item.method]))}>
                <ArrowDownToLine className="size-4" /> {pl('Export')}
              </Button>
            </div>
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-4 text-xs">{pl('Return')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Purchase','ক্রয়')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Supplier','সরবরাহকারী')}</TableHead>
                  <TableHead className="h-9 text-xs">{pl('Returned items')}</TableHead>
                  <TableHead className="h-9 text-xs">{pl('Refund method')}</TableHead>
                  <TableHead className="h-9 pr-4 text-right text-xs">{pl('Amount')}</TableHead><TableHead>{text('Actions','কাজ')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {returnHistory.map((item) => (
                  <TableRow key={item.id} className="text-[13px]">
                    <TableCell className="py-2 pl-4">
                      <span className="font-medium text-ink">{item.id}</span>
                      <span data-table-helper="" className="block text-[11px] text-ink-400">{item.date}</span>
                    </TableCell>
                    <TableCell className="py-2 text-teal-700">{item.purchase}</TableCell>
                    <TableCell className="py-2">{item.supplier}</TableCell>
                    <TableCell className="max-w-[280px] truncate py-2 text-ink-600">{item.items}</TableCell>
                    <TableCell className="py-2">
                      <StatusBadge tone={item.method === 'Cash refund' ? 'success' : 'neutral'}>{purchaseReturnMethod(language,item.method)}</StatusBadge>
                    </TableCell>
                    <TableCell className="py-2 pr-4 text-right font-medium">{canSeeCosts ? taka(item.amount) : '—'}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-print-purchase-return={item.id}
                          onClick={() => printPurchaseReturn(item)}
                        >
                          <Printer className="size-3.5" /> {text('Print', 'প্রিন্ট')}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-print-purchase-return-80mm={item.id}
                          onClick={() => printPurchaseReturn(item, '80 mm')}
                        >
                          80mm
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-print-purchase-return-58mm={item.id}
                          onClick={() => printPurchaseReturn(item, '58 mm')}
                        >
                          58mm
                        </Button>
                        {liveMode ? (
                          <Button
                            variant="outline"
                            size="sm"
                            data-delete-purchase-return={item.id}
                            onClick={() => { setDeleteReturnReason(''); setDeleteReturnTarget({ id: item.id, purchase: item.purchase }); }}
                          >
                            <Trash2 className="size-3.5" /> {text('Delete', 'মুছুন')}
                          </Button>
                        ) : (
                          <RowActionMenu label={text('Actions for','কাজ')+' '+item.id}>{()=> <SourceDeleteAction reason="Purchase return reversal is not connected. Supplier credit/refund allocations and stock must be reviewed together."/>}</RowActionMenu>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {returnHistory.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="p-0">
                      <FeedbackState
                        compact
                        kind="empty"
                        title={text('No purchase returns yet', 'এখনো কোনো ক্রয় ফেরত নেই')}
                        titleBn="সরবরাহকারীকে পণ্য ফেরত দিলে তালিকা এখানে দেখাবে।"
                        action={{ label: text('Review return', 'ফেরত শুরু করুন'), onClick: () => chooseTab('return') }}
                      />
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </>
        )}
      </div>

      {sourceAction&&<PurchaseSourceDialog key={sourceAction.purchase.id+'-'+sourceAction.purchase.sourceRevision+'-'+sourceAction.mode} purchase={sourceAction.purchase} mode={sourceAction.mode} onClose={()=>setSourceAction(null)} onSaved={updated}/>}
      {historySource&&<Dialog open onOpenChange={value=>!value&&setHistorySource(null)}><DialogContent role="dialog" aria-modal="true" aria-label={pl('Purchase source history')} className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm text-ink">
        <DialogHeader><DialogTitle>{pl('Source history')} · {historySource.ref}</DialogTitle>{!liveMode && <DialogDescription>{pl('UI preview source changes; backend posting is not connected.')}</DialogDescription>}</DialogHeader>
        <p>{pl('Supplier credit')} {taka(position(historySource).credit)} · {pl('Returns')} {taka(position(historySource).returned)}</p>
        {events.filter(e=>e.purchaseId===historySource.id).map(e=><p key={e.id}>{e.date} · {pl(e.kind)} · {e.reason} · {taka(e.amount)} {e.kind==='return'?' · '+pl(e.settlement??''):''}</p>)}
        {!events.some(e=>e.purchaseId===historySource.id)&&<p>{liveMode ? text('No changes recorded yet.', 'এখনো কোনো পরিবর্তন রেকর্ড হয়নি।') : pl('No changes recorded in this preview.')}</p>}
        <Button onClick={()=>setHistorySource(null)}>{pl('Close history')}</Button>
      </DialogContent></Dialog>}
      <PartyActionSheet
        open={!!mobileMenuPurchase}
        onClose={() => setMobileMenuPurchase(null)}
        title={mobileMenuPurchase ? `${mobileMenuPurchase.ref} · ${canSeeCosts ? taka(position(mobileMenuPurchase).total) : '—'}` : ''}
        titleBn={text('Purchase Actions', 'ক্রয় সংক্রান্ত কাজ')}
        side="bottom"
      >
        {mobileMenuPurchase && (
          <div data-mobile-purchase-sheet="" role="group" aria-label={`${pl('Actions for')} ${mobileMenuPurchase.ref}`} className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {[
              { key: 'view', icon: Eye, label: text('View bill','বিল দেখুন'), run: () => openBill(mobileMenuPurchase) },
              { key: 'print', icon: Printer, label: text('Print bill','বিল প্রিন্ট'), run: () => printPurchase(mobileMenuPurchase) },
              { key: 'edit', icon: Pencil, label: text('Correct purchase','ক্রয় সংশোধন'), disabled: !sourceEditable(mobileMenuPurchase)||events.some(e=>e.purchaseId===mobileMenuPurchase.id&&e.kind!=='correction'), run: () => setSourceAction({purchase:mobileMenuPurchase,mode:'correction'}) },
              { key: 'pay', icon: Banknote, label: text('Pay due','বাকি দিন'), disabled: !sourceEditable(mobileMenuPurchase)||position(mobileMenuPurchase).due<=0, run: () => setSourceAction({purchase:mobileMenuPurchase,mode:'payment'}) },
              { key: 'return', icon: CornerUpLeft, label: text('Review return','ফেরত যাচাই'), run: () => reviewReturn(mobileMenuPurchase) },
              { key: 'history', icon: History, label: text('Source history','পরিবর্তনের ইতিহাস'), run: () => setHistorySource(mobileMenuPurchase) },
              { key: 'delete', icon: Trash2, label: text('Delete / cancel purchase','ক্রয় বাতিল / মুছুন'), destructive: true, run: () => { setDeleteReason(''); setDeleteGuardError(null); setDeleteTarget(mobileMenuPurchase); } },
            ].map(({ key, icon: Icon, label, destructive, disabled, run }) => (
              <button
                key={key}
                type="button"
                disabled={disabled}
                onClick={() => { setMobileMenuPurchase(null); run(); }}
                className={`flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium transition-colors ${
                  disabled
                    ? 'cursor-not-allowed text-ink-400 opacity-60'
                    : destructive
                      ? 'text-danger hover:bg-danger-bg/60'
                      : 'text-ink hover:bg-ink-50'
                }`}
              >
                <Icon className={`size-4 shrink-0 ${destructive && !disabled ? 'text-danger' : 'text-ink-500'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">{label}</span>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </PartyActionSheet>
      <Dialog open={!!deleteTarget} onOpenChange={open => { if (!open && !deleting) { setDeleteTarget(null); setDeleteGuardError(null); } }}>
        <DialogContent role="dialog" aria-label={text('Delete purchase', 'ক্রয় বাতিল')} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Delete / cancel purchase', 'ক্রয় বাতিল করুন')} · {deleteTarget?.ref}</DialogTitle>
            <DialogDescription>
              {text('Reverses stock lots, extra cost entries and supplier payable for this purchase and records an audit event. Blocked if any lot stock was sold, returned, or a cheque cleared.', 'এই ক্রয়ের স্টক লট, অতিরিক্ত খরচ ও সরবরাহকারীর দেনা উল্টে দেওয়া হবে। কোনো পণ্য বিক্রি, ফেরত বা চেক ক্লিয়ার হয়ে থাকলে মুছা যাবে না।')}
            </DialogDescription>
          </DialogHeader>
          {deleteGuardError && (
            <div role="alert" data-purchase-delete-guard-alert={deleteGuardError.code} className="space-y-1.5 rounded-lg border border-danger/30 bg-danger-bg p-3 text-xs text-danger">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone="danger" dot>{deleteGuardError.badgeEn}</StatusBadge>
                <span className="font-bn font-semibold">{deleteGuardError.badgeBn}</span>
              </div>
              <p className="text-ink-800">{deleteGuardError.en}</p>
              <p className="font-bn text-[11px] text-ink-700">{deleteGuardError.bn}</p>
            </div>
          )}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-ink-700" htmlFor="purchase-delete-reason">
              {text('Reason (optional)', 'কারণ (ঐচ্ছিক)')}
            </label>
            <Input
              id="purchase-delete-reason"
              value={deleteReason}
              onChange={e => setDeleteReason(e.target.value)}
              placeholder={text('e.g. Entered by mistake', 'যেমন: ভুল করে এন্ট্রি হয়েছে')}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => { setDeleteTarget(null); setDeleteGuardError(null); }}>{text('Cancel', 'বাতিল')}</Button>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={async () => {
                if (!deleteTarget) return;
                const target = deleteTarget;
                setDeleteGuardError(null);
                if (liveMode) {
                  setDeleting(true);
                  const res = await deleteSherErpRecordByModule({
                    moduleKey: 'purchase',
                    recordId: target.ref || target.id,
                    reason: deleteReason.trim(),
                  });
                  setDeleting(false);
                  if (!res.ok) {
                    const guard = describePurchaseGuardError(res.message || '');
                    setDeleteGuardError(guard);
                    toast.error(`${guard.badgeEn}: ${guard.en}`);
                    return;
                  }
                }
                setPurchases(items => items.filter(item => item.id !== target.id));
                setDeleteTarget(null);
                setDeleteGuardError(null);
                setDeleteReason('');
                toast.success(text(`Deleted ${target.ref}`, `${target.ref} বাতিল হয়েছে`));
              }}
            >
              {deleting ? text('Deleting…', 'বাতিল হচ্ছে…') : text('Confirm delete', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!deleteReturnTarget} onOpenChange={open => { if (!open && !deletingReturn) setDeleteReturnTarget(null); }}>
        <DialogContent role="dialog" aria-modal="true" className="max-w-md space-y-4">
          <DialogHeader>
            <DialogTitle>{text('Delete / reverse purchase return', 'ক্রয় ফেরত বাতিল করুন')} · {deleteReturnTarget?.id}</DialogTitle>
            <DialogDescription>
              {text(
                'Reverses this purchase return, restores product stock and supplier balance, and records an audit entry.',
                'এই ক্রয় ফেরত বাতিল করা হবে, পণ্যের স্টক ও সরবরাহকারীর হিসাব সমন্বয় হবে এবং অডিট লগে সংরক্ষিত হবে।',
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="block text-xs font-medium text-ink-700" htmlFor="purchase-delete-return-reason">
              {text('Reason (optional)', 'কারণ (ঐচ্ছিক)')}
            </label>
            <Input
              id="purchase-delete-return-reason"
              value={deleteReturnReason}
              onChange={e => setDeleteReturnReason(e.target.value)}
              placeholder={text('e.g. Entered by mistake', 'যেমন: ভুল করে এন্ট্রি হয়েছে')}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={deletingReturn} onClick={() => setDeleteReturnTarget(null)}>{text('Cancel', 'বাতিল')}</Button>
            <Button
              variant="destructive"
              disabled={deletingReturn}
              onClick={async () => {
                if (!deleteReturnTarget) return;
                const target = deleteReturnTarget;
                setDeletingReturn(true);
                const res = await deleteSherErpPurchaseReturn(target.id, deleteReturnReason.trim());
                setDeletingReturn(false);
                if (!res.ok) {
                  toast.error(res.message || text('Could not delete purchase return', 'ক্রয় ফেরত বাতিল করা যায়নি'));
                  return;
                }
                setDeletedReturnIds(ids => [...ids, target.id]);
                setDeleteReturnTarget(null);
                setDeleteReturnReason('');
                toast.success(text(`Deleted purchase return ${target.id}`, `${target.id} ক্রয় ফেরত বাতিল হয়েছে`));
              }}
            >
              {deletingReturn ? text('Deleting…', 'বাতিল হচ্ছে…') : text('Confirm delete', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <BillDetailDialog bill={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

