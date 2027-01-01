import {SourceDeleteAction} from '../deletion/SourceDeleteAction';
import {useRecoveryDelete} from '../recovery/useRecoveryDelete';
import {useSession} from '../integration/SessionProvider.tsx';
import {
  applySherErpStoreCreditToInvoice,
  isSherErpLiveModeActive,
  persistSherErpReturnDelete,
  persistSherErpSaleDeliveryNote,
  persistSherErpSalesReturn,
  persistSherErpSaleVoidV2,
  postSherErpInstallmentAction,
  refreshSherErpInstallments,
  refundSherErpCustomerAdvance,
  withSuppressedLiveWriteHooks,
} from '../integration/shererp-live-store.ts';
import { MoneyAccountPicker, useMoneyAccounts } from '../components/common/MoneyAccountPicker';
import { FinancePaymentSplitEditor, type FinancePaymentDraft } from '../components/finance/FinancePaymentSplitEditor';
import type { FinanceAccount } from '../data/financeAccounts';
import {
  CASH_DRAWER_ID,
  filterMoneyAccountsForMethod,
  invalidateSherErpDomains,
  type MoneyPaymentMethod,
} from '../data/moneyAccountsStore';
import {
  buildRecordReceiptPayload,
  buildReschedulePayload,
  buildReturnAdjustmentPayload,
  buildReverseReceiptPayload,
  buildSettlePayload,
} from '../utils/installmentLiveAdapter';
import {
  buildDeliveryPrintNotes,
  buildSalesReturnReceiptProps,
  canViewCostAndProfit,
  computeReturnSettlementPreview,
  isInvoiceFullReturn,
  matchesSalesDeliverySearch,
  shouldShowInstallmentsTab,
  type SaleDeliveryInfo,
} from '../utils/salesWorkflowRules';
import {
  listInstallmentLifecycleEvents,
  listInstallmentPreviews,
  listInstallmentReceipts,
  subscribeInstallmentStore,
  type PreviewInstallmentAgreement,
} from '../data/installmentPreviewStore';
import { projectInstallmentLifecycle } from '../installments/lifecycle';
import type { InstallmentPaymentPreviewEvent } from '../installments/collections';
import { useTenantSettings } from '../settings/TenantSettingsProvider';
import { InstallmentAgreementPreview } from '../components/pos/InstallmentAgreementPreview';
import { InstallmentReceivePaymentDialog } from '../components/pos/InstallmentReceivePaymentDialog';
import { InstallmentRescheduleDialog } from '../components/pos/InstallmentRescheduleDialog';
import { InstallmentAdjustmentDialog } from '../components/pos/InstallmentAdjustmentDialog';
import { InstallmentReceiptReversalDialog } from '../components/pos/InstallmentReceiptReversalDialog';
import {MultiUnitQuantityInput} from '../components/transactions/MultiUnitQuantityInput';
import {unitQuantitiesBase, type UnitQuantityMap} from '../utils/multiUnitTransactions';
import {unitSymbol} from '../data/productUnits';
import {useModuleColumns} from '../settings/useModuleColumns';
import {InvoicePresentationEditor} from '../settings/InvoicePresentationEditor';
import { SalesWideToolbar } from '../components/sales/SalesWideToolbar';
import { SalesMobileSummary, SalesMobileToolbar, SalesMobileMore, SalesMobileRecord, SalesMobileDisclosure } from '../components/sales/SalesMobileLayout';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { MotionTabList, MotionTabIndicator } from '../motion/MotionTabList';
import {matchesSearch as fuzzyMatch} from '../utils/fuzzySearch';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useActionFeedback } from '../hooks/useActionFeedback';
import { useRowFlash } from '../hooks/useRowFlash';
import {
  ArrowDownToLine,
  Banknote,
  BookOpen,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  CornerUpLeft,
  FileClock,
  FileText,
  Pencil,
  Plus,
  Printer,
  Search,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UserRound
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { FeedbackState } from '../components/FeedbackState';
import { PartyActionSheet } from '../components/parties/PartyActionSheet';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/Dialog';
import { FormSelect } from '../components/FormSelect';
import { Input } from '../components/Input';
import { PageHeader } from '../components/PageHeader';
import { useUiCopy } from '../i18n/useUiCopy';
import {salesLabel,salesOptions} from '../i18n/salesCopy';
import type {UiLanguage} from '../i18n/uiCopy';
import { ReceiptPreview } from '../components/brand/ReceiptPreview';
import { FloatingPanel } from '../components/layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider, ActionMenuTrigger } from '../components/layout/ActionMenu';
import { StatusBadge, type StatusTone } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { customerCredits as seedCredits, salesReturns as seedReturns } from '../data/sales';
import { products } from '../data/products';
import {availableParties} from '../data/erpDemoStore';
import {getSalesPreviewSnapshot,subscribeSalesPreview,updateSalesPreview,saveSaleTemplate} from '../data/salesPreviewStore';
import {SaleTemplateDialog} from '../components/pos/SaleTemplateDialog';
import {planOrdinaryReturn,salesReturnCustomerId} from '../utils/salesReturn';
import {getProductImportPreviewSnapshot} from '../data/productImportPreviewStore';
import type { CustomerCredit, PaymentMethod, SalePayment, SalesInvoice, SalesInvoiceStatus, SalesReturn, SaleTemplate } from '../types/erp';
import { taka } from '../utils/currency';
import { businessToday, formatDay } from '../utils/dateRange';
import {positiveSalesAmount, salesPaymentRemainder, salesPaymentTotal} from '../utils/salesPaymentAmounts';
import { invoiceReceipt, invoiceQuantity, returnDocument } from '../utils/salesDocuments';
import { appendCustomerDueReminderToReceipt } from '../utils/transactionReceiptRules';
import { lookupCustomerDueSnapshot } from '../utils/partyReceiptHelper';
import {planBundleReturn,type BundleReturnSelection} from '../bundles/bundleReturn';
import { downloadReport } from '../utils/reportOutput';
import { otherPrintPapers, resolveDefaultPrintPaper } from '../printing/printDocument';
const printInvoice = (
  invoice: SalesInvoice,
  language: UiLanguage = 'English + Bangla',
  paperOverride?: 'A4' | '80 mm' | '58 mm',
  showMultiRoleBalance = false,
) => {
  const dueSnap = lookupCustomerDueSnapshot(invoice.partyId, invoice.party);
  const previousDue = Math.max(0, Math.round((dueSnap.due - (invoice.due || 0)) * 100) / 100);
  const props = appendCustomerDueReminderToReceipt(
    invoiceReceipt(invoice, language, paperOverride),
    {
      isWalkIn: !invoice.partyId && (!invoice.party || /^walk[-\s]?in/i.test(invoice.party.trim())),
      previousDue,
      currentCustomerDue: Math.max(dueSnap.due, invoice.due || 0),
      customerCredit: dueSnap.credit,
      showMultiRoleBalance,
      multiRoleBalances: dueSnap.multiRoleBalances,
    },
  );
  void import('../components/brand/printReceipt')
    .then(({ printReceipt }) => {
      const ok = printReceipt(props, undefined, { paperOverride });
      if (!ok) toast.error(salesLabel(language, 'Could not open the print document. Try again.'));
    })
    .catch(() => { toast.error(salesLabel(language, 'Could not open the print document. Try again.')); });
};
const printReturn = (
  item: SalesReturn,
  language: UiLanguage = 'English + Bangla',
  paperOverride?: 'A4' | '80 mm' | '58 mm',
  showMultiRoleBalance = false,
) => {
  const dueSnap = lookupCustomerDueSnapshot(undefined, item.customer);
  const props = buildSalesReturnReceiptProps(item, language, {
    customerPhone: dueSnap.phone,
    dueReduced: item.settlement === 'Adjust due' ? item.amount : undefined,
    excessRefund: item.settlement === 'Cash refund' ? item.amount : undefined,
    customerDue: dueSnap.due,
    customerCredit: dueSnap.credit,
    showMultiRoleBalance,
    multiRoleBalances: dueSnap.multiRoleBalances,
  });
  void import('../components/brand/printReceipt')
    .then(({ printReceipt }) => {
      const ok = printReceipt(props, undefined, { paperOverride });
      if (!ok) toast.error(salesLabel(language, 'Could not open the print document. Try again.'));
    })
    .catch(() => { toast.error(salesLabel(language, 'Could not open the print document. Try again.')); });
};

type Tab = 'sales' | 'return' | 'returns' | 'credits' | 'drafts' | 'installments';

const paymentMethods: PaymentMethod[] = ['Cash', 'bKash', 'Nagad', 'Card', 'Bank'];

const statusTone: Record<SalesInvoiceStatus, StatusTone> = {
  Paid: 'success',
  Partial: 'warning',
  Due: 'danger',
  'Part returned': 'info',
  Returned: 'neutral'
};

type SalesColumn = 'invoice' | 'customer' | 'items' | 'total' | 'profit' | 'paid' | 'due' | 'payment' | 'status';

const salesColumns: Array<{ id: SalesColumn; label: string }> = [
  { id: 'invoice', label: 'Invoice' },
  { id: 'customer', label: 'Customer' },
  { id: 'items', label: 'Items' },
  { id: 'total', label: 'Total' },
  { id: 'profit', label: 'Profit' },
  { id: 'paid', label: 'Paid' },
  { id: 'due', label: 'Due' },
  { id: 'payment', label: 'Payment' },
  { id: 'status', label: 'Status' }
];

const defaultVisibleSalesColumns: Record<SalesColumn, boolean> = {
  invoice: true,
  customer: true,
  items: true,
  total: true,
  profit: true,
  paid: true,
  due: true,
  payment: true,
  status: true
};

const salesColumnStorageKey = 'hisabiq-sales-visible-columns';
const tabletSalesColumnStorageKey = 'hisabiq-sales-visible-columns-tablet';
const tabletVisibleSalesColumns = { ...defaultVisibleSalesColumns, items: false, payment: false };

const purchasePriceByProductId = new Map(products.map((product) => [product.id, product.purchasePrice]));

function isBundleReturnLine(line:SalesInvoice['lines'][number]) {
  return Boolean(line.bundleSnapshot)||getProductImportPreviewSnapshot().products.some(p=>p.id===line.productId&&p.kind==='Bundle');
}

function lineBaseQuantity(line: SalesInvoice['lines'][number]) {
  return line.returnableQuantity ?? (parseFloat(line.quantity) || 0);
}

function invoiceCostKnown(invoice: SalesInvoice) {
  return invoice.lines.every(line=>!line.bundleSnapshot||
    line.bundleSnapshot.components.every(child=>child.unitCost!==null&&
      child.unitCost!==undefined&&Number.isFinite(child.unitCost)&&child.unitCost>=0));
}
function invoiceCogs(invoice: SalesInvoice) {
  return invoice.lines.reduce((sum,line)=>{
    if(line.bundleSnapshot)return sum+line.bundleSnapshot.components.reduce(
      (cost,child)=>cost+child.totalBaseQty*(child.unitCost??0),0);
    const unitCost=line.unitCost??purchasePriceByProductId.get(line.productId)??0;
    return sum+lineBaseQuantity(line)*unitCost;
  },0);
}

function invoiceProfit(invoice: SalesInvoice) {
  return invoice.total-invoiceCogs(invoice);
}

function SalesColumnPicker({
  visible,
  onToggle,
  inline = false
}: {
  visible: Record<SalesColumn, boolean>;
  onToggle: (column: SalesColumn) => void;
  inline?: boolean;
}) {
  const {language}=useUiCopy();
  const sl=(english:string)=>salesLabel(language,english);
  const [expanded,setExpanded] = useState(false);
  return inline ? <div><Button variant="outline" size="sm" aria-expanded={expanded} className="w-full justify-between" onClick={()=>setExpanded(value=>!value)}>{sl('Columns')}<ChevronDown className="size-3.5"/></Button>{expanded && <div className="py-1">{salesColumns.map(column=><button key={column.id} type="button" role="menuitemcheckbox" disabled={["invoice","customer","total","paid","due"].includes(column.id)} aria-checked={visible[column.id]} onClick={()=>onToggle(column.id)} className="flex h-9 w-full items-center justify-between gap-4 px-3 py-1 text-left text-[13px] text-ink-700 hover:bg-ink-50"><span>{sl(column.label)}</span>{visible[column.id]&&<Check className="size-4 text-ink"/>}</button>)}</div>}</div> : (
    <FloatingPanel
      label={sl("Choose sales invoice columns")}
      width={210}
      trigger={({ toggle, open }) => (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={toggle}
          aria-expanded={open}
          className="h-9 min-h-9 gap-2 px-2.5">
          {sl('Columns')}
          <ChevronDown className={`size-3.5 text-ink-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </Button>
      )}>
      {() => (
        <div className="py-1">
          {salesColumns.map((column) => (
            <button
              key={column.id}
              type="button"
              disabled={["invoice","customer","total","paid","due"].includes(column.id)}
              role="menuitemcheckbox"
              aria-checked={visible[column.id]}
              onClick={() => onToggle(column.id)}
              className="flex w-full items-center justify-between gap-4 px-3 py-2 text-left text-[13px] text-ink-700 hover:bg-ink-50">
              <span>{sl(column.label)}</span>
              {visible[column.id] && <Check className="size-4 text-ink" />}
            </button>
          ))}
        </div>
      )}
    </FloatingPanel>
  );
}

function PaymentStatus({ invoice }: { invoice: SalesInvoice }) {
  const {text}=useUiCopy();
  const bn:Record<SalesInvoiceStatus,string>={Paid:'পরিশোধ',Partial:'আংশিক',Due:'বাকি',Returned:'ফেরত','Part returned':'আংশিক ফেরত'};
  const label = text(invoice.status,bn[invoice.status]??invoice.status);
  const partReturned = invoice.status === 'Part returned';
  return <span data-sales-part-returned-badge={partReturned ? '' : undefined}
    className={partReturned ? 'inline-flex min-w-0 max-w-full align-middle md:max-lg:max-w-[62px]' : 'inline-flex min-w-0 max-w-full align-middle'}
    title={partReturned ? label : undefined}>
    <StatusBadge tone={statusTone[invoice.status]} dot
      className={partReturned
        ? 'md:max-lg:h-auto md:max-lg:min-h-5 md:max-lg:w-[62px] md:max-lg:max-w-full md:max-lg:gap-0.5 md:max-lg:px-1 md:max-lg:py-0.5 md:max-lg:text-[10px] md:max-lg:leading-[11px] md:max-lg:whitespace-normal'
        : ''}>
      <span className={partReturned ? 'min-w-0 md:max-lg:whitespace-normal md:max-lg:break-normal' : ''}>{label}</span>
    </StatusBadge>
  </span>;
}

const invoiceQty = invoiceQuantity;

function InvoiceActions({
  invoice,
  onView,
  onPayment,
  onReturn,
  onVoid
}: {
  invoice: SalesInvoice;
  onView: () => void;
  onPayment: () => void;
  onReturn: () => void;
  onVoid?: () => void;
}) {
  const navigate = useNavigate();
  const {language,text}=useUiCopy();
  const { state: tenantSettings } = useTenantSettings();
  const showMultiRoleBalance = Boolean(tenantSettings.sections.invoices.showMultiRoleBalanceOnReceipts);
  const isMobile = useMediaQuery('(max-width: 639px)');
  const [sheetOpen, setSheetOpen] = useState(false);
  const liveMode = isSherErpLiveModeActive();
  const sl=(english:string)=>salesLabel(language,english);

  if (isMobile) {
    const items: Array<{ key: string; icon: React.ComponentType<{ className?: string }>; label: string; destructive?: boolean; run: () => void }> = [
      { key: 'view', icon: FileText, label: sl('View invoice'), run: onView },
      { key: 'edit', icon: Pencil, label: sl('Edit sale'), run: () => navigate(`/app/pos?mode=edit&invoice=${invoice.invoice}`) },
      { key: 'dup', icon: Copy, label: sl('Duplicate'), run: () => navigate(`/app/pos?mode=duplicate&invoice=${invoice.invoice}`) },
      ...(invoice.due > 0 ? [{ key: 'pay', icon: Banknote, label: sl('Take payment'), run: onPayment }] : []),
      { key: 'ret', icon: CornerUpLeft, label: sl('Return items'), run: onReturn },
      { key: 'war', icon: ShieldCheck, label: sl('Receive warranty'), run: () => navigate(`/app/warranty?invoice=${invoice.invoice}`) },
      ...(invoice.partyId ? [{ key: 'led', icon: UserRound, label: sl('Customer ledger'), run: () => navigate(`/app/parties?id=${invoice.partyId}`) }] : []),
      { key: 'prt', icon: Printer, label: sl('Print'), run: () => printInvoice(invoice, language, undefined, showMultiRoleBalance) },
      ...(onVoid ? [{ key: 'void', icon: Trash2, label: text('Void / delete invoice', 'বিল বাতিল / মুছুন'), destructive: true, run: onVoid }] : []),
    ];
    return (
      <>
        <ActionMenuTrigger
          label={`${sl('Actions for')} ${invoice.invoice}`}
          expanded={sheetOpen}
          onClick={(event) => { event.stopPropagation(); setSheetOpen(true); }}
          className="border border-border bg-card lg:border-transparent"
        />
        <PartyActionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={`${invoice.invoice} · ${taka(invoice.total)}`}
          titleBn={text('Invoice Actions', 'বিল সংক্রান্ত কাজ')}
          side="bottom"
        >
          <div data-mobile-sales-sheet="" role="group" aria-label={`${sl('Actions for')} ${invoice.invoice}`} className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {items.map(({ key, icon: Icon, label, destructive, run }) => (
              <button
                key={key}
                type="button"
                onClick={(event) => { event.stopPropagation(); setSheetOpen(false); run(); }}
                className={`flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium transition-colors ${
                  destructive ? 'text-danger hover:bg-danger-bg/60' : 'text-ink hover:bg-ink-50'
                }`}
              >
                <Icon className={`size-4 shrink-0 ${destructive ? 'text-danger' : 'text-ink-500'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">{label}</span>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
              </button>
            ))}
          </div>
        </PartyActionSheet>
      </>
    );
  }

  return (
    <FloatingPanel
      label={`${sl('Actions for')} ${invoice.invoice}`}
      width={210}
      trigger={({ toggle, open }) => (
        <ActionMenuTrigger
          label={`${sl('Actions for')} ${invoice.invoice}`}
          expanded={open}
          onClick={(event) => { event.stopPropagation(); toggle(); }}
          className="border border-border bg-card lg:border-transparent"
        />
      )}>
      {(close) => (
        <ActionMenuList onClick={(event) => event.stopPropagation()}>
          <ActionMenuItem icon={FileText} onClick={() => { close(); onView(); }}>{sl('View invoice')}</ActionMenuItem>
          <ActionMenuItem icon={Pencil} onClick={() => { close(); navigate(`/app/pos?mode=edit&invoice=${invoice.invoice}`); }}>{sl('Edit sale')}</ActionMenuItem>
          <ActionMenuDivider />
          <ActionMenuItem icon={Copy} onClick={() => { close(); navigate(`/app/pos?mode=duplicate&invoice=${invoice.invoice}`); }}>{sl('Duplicate')}</ActionMenuItem>
          {invoice.due > 0 && <ActionMenuItem icon={Banknote} onClick={() => { close(); onPayment(); }}>{sl('Take payment')}</ActionMenuItem>}
          <ActionMenuItem icon={CornerUpLeft} onClick={() => { close(); onReturn(); }}>{sl('Return items')}</ActionMenuItem>
          <ActionMenuItem icon={ShieldCheck} onClick={() => { close(); navigate(`/app/warranty?invoice=${invoice.invoice}`); }}>{sl('Receive warranty')}</ActionMenuItem>
          {invoice.partyId && <ActionMenuItem icon={UserRound} onClick={() => { close(); navigate(`/app/parties?id=${invoice.partyId}`); }}>{sl('Customer ledger')}</ActionMenuItem>}
          <ActionMenuDivider />
          <ActionMenuItem icon={Printer} onClick={() => { close(); printInvoice(invoice, language, undefined, showMultiRoleBalance); }}>{sl('Print')}</ActionMenuItem>
          {onVoid ? (
            <ActionMenuItem icon={Trash2} destructive onClick={() => { close(); onVoid(); }}>
              {text('Void / delete invoice', 'বিল বাতিল / মুছুন')}
            </ActionMenuItem>
          ) : !liveMode ? (
            <SourceDeleteAction reason="Sale reversal is not connected to this invoice store. Keep the invoice; use Return items for eligible quantities." reasonBn="এই বিলের মূল স্টোরে উল্টো করার নির্দেশ সংযুক্ত নয়। বিল রাখুন; যোগ্য পণ্যের জন্য ফেরত ব্যবহার করুন।"/>
          ) : null}
        </ActionMenuList>
      )}
    </FloatingPanel>
  );
}

function InvoiceDialog({
  invoice,
  onClose,
  onPayment,
  onReturn,
  onPresentation
}: {
  onPresentation:(invoice:SalesInvoice)=>void;
  invoice: SalesInvoice | null;
  onClose: () => void;
  onPayment: (invoice: SalesInvoice) => void;
  onReturn: (invoice: SalesInvoice) => void;
}) {
  const {text,word,language}=useUiCopy();
  const { state: tenantSettings } = useTenantSettings();
  const showMultiRoleBalance = Boolean(tenantSettings.sections.invoices.showMultiRoleBalanceOnReceipts);
  const defaultPrintPaper = resolveDefaultPrintPaper(
    tenantSettings.sections.invoices.design?.paper || tenantSettings.sections.invoices.paper,
  );
  const secondaryPrintPapers = otherPrintPapers(defaultPrintPaper);
  const paperBtnLabel = (paper: 'A4' | '80 mm' | '58 mm') =>
    paper === '80 mm' ? '80mm' : paper === '58 mm' ? '58mm' : 'A4';
  const navigate = useNavigate();
  return (
    <Dialog open={!!invoice} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sales-mobile-dialog max-h-[92vh] overflow-y-auto sm:max-w-4xl scrollbar-thin">
        {invoice && (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                {invoice.invoice}
                <PaymentStatus invoice={invoice} />
              </DialogTitle>
              <DialogDescription>
                {invoice.date}, {invoice.time} · {invoice.party} · {invoice.salesperson}
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div className="space-y-3">
                <div className="rounded-xl border border-border">
                  <div className="grid grid-cols-2 gap-3 border-b border-border p-3 text-[12.5px] sm:grid-cols-4">
                    <div><p className="text-ink-400">{text('Customer','ক্রেতা')}</p><p className="font-medium text-ink">{invoice.party}</p></div>
                    <div><p className="text-ink-400">{word('phone')}</p><p className="font-medium text-ink">{invoice.phone ?? '—'}</p></div>
                    <div><p className="text-ink-400">{text('Guardian','অভিভাবক')}</p><p className="font-medium text-ink">{invoice.guardianName ?? '—'}</p></div>
                    <div><p className="text-ink-400">{word('address')}</p><p className="font-medium text-ink">{invoice.address ?? '—'}</p></div>
                  </div>

                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-9 pl-3 text-xs">{text('Item','পণ্য')}</TableHead>
                        <TableHead className="h-9 text-xs">{word('qty')}</TableHead>
                        <TableHead className="h-9 text-right text-xs">{word('price')}</TableHead>
                        <TableHead className="h-9 pr-3 text-right text-xs">{text('Amount','টাকা')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {invoice.lines.map((line) => (
                        <TableRow key={line.id} className="text-[12.5px]">
                          <TableCell className="py-2 pl-3">
                            <p className="font-medium text-ink">{line.name}</p>
                            {line.serials?.length ? <p data-table-helper="" className="mt-0.5 text-[11px] text-ink-400">{text('Serial','সিরিয়াল')}: {line.serials.join(', ')}</p> : null}
                            {line.warranty ? <p data-table-helper="" className="mt-0.5 text-[11px] text-ink-400">{text('Warranty','ওয়ারেন্টি')}: {line.warranty.duration} {line.warranty.durationUnit} · {line.warranty.type}{line.warranty.terms ? ` · ${line.warranty.terms}` : ''}</p> : null}
                          </TableCell>
                          <TableCell className="py-2">{invoiceQty(line)}</TableCell>
                          <TableCell className="py-2 text-right">{taka(line.price, line.price % 1 ? 2 : 0)}/{line.unit}</TableCell>
                          <TableCell className="py-2 pr-3 text-right font-medium">{taka(line.total)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>

                  <div className="grid gap-1 border-t border-border p-3 text-[12.5px] sm:ml-auto sm:w-72">
                    <div className="flex justify-between"><span className="text-ink-500">{text('Subtotal','পণ্যের মোট')}</span><span>{taka(invoice.subtotal)}</span></div>
                    {invoice.discount > 0 && <div className="flex justify-between"><span className="text-ink-500">{word('discount')}</span><span>−{taka(invoice.discount)}</span></div>}
                    <div className="flex justify-between"><span className="text-ink-500">{text('Rounding','রাউন্ডিং')}</span><span>{invoice.rounding >= 0 ? '+' : '−'}{taka(Math.abs(invoice.rounding))}</span></div>
                    <div className="flex justify-between border-t border-border pt-1.5 text-sm font-semibold"><span>{word('total')}</span><span>{taka(invoice.total)}</span></div>
                    <div className="flex justify-between"><span className="text-ink-500">{text('Gross profit','বিক্রির মোট লাভ')}</span>{invoiceCostKnown(invoice)?<span className={invoiceProfit(invoice)<0?'font-medium text-danger':'font-medium text-success'}>
                      {invoiceProfit(invoice)<0?'−':''}{taka(Math.abs(invoiceProfit(invoice)),Math.abs(invoiceProfit(invoice))%1?2:0)}
                    </span>:<span className="font-medium text-warning">{text('Cost pending','কেনা দাম বাকি')}</span>}</div>
                    <div className="flex justify-between"><span className="text-ink-500">{word('paid')}</span><span>{taka(invoice.paid)}</span></div>
                    <div className="flex justify-between font-medium"><span className="text-ink-500">{word('due')}</span><span className={invoice.due > 0 ? 'text-danger' : 'text-success'}>{invoice.due > 0 ? taka(invoice.due) : '৳0'}</span></div>
                  </div>
                </div>

                <div className="rounded-xl border border-border p-3">
                  <p className="text-[12px] font-semibold uppercase tracking-wide text-ink-400">{word('payments')}</p>
                  {invoice.payments.length ? (
                    <div className="mt-2 divide-y divide-border">
                      {invoice.payments.map((payment) => (
                        <div key={payment.id} className="flex items-center justify-between gap-3 py-2 text-[12.5px]">
                          <div>
                            <p className="font-medium text-ink">{payment.method}</p>
                            <p className="text-[11px] text-ink-400">{payment.account ?? text('Default account','ডিফল্ট হিসাব')}</p>
                          </div>
                          <span className="font-medium">{taka(payment.amount)}</span>
                        </div>
                      ))}
                    </div>
                  ) : <p className="mt-2 text-sm text-ink-500">{text('No payment received yet.','এখনো টাকা জমা হয়নি।')}</p>}
                </div>
              </div>

              <div className="rounded-xl bg-ink-50 py-4">
                <ReceiptPreview {...invoiceReceipt(invoice,language)} />
              </div>
            </div>

            <InvoicePresentationEditor key={invoice.id} invoice={invoice} onSaved={onPresentation}/>
            <InvoiceDeliveryNoteEditor
              key={`del-${invoice.id}`}
              invoice={invoice}
              onSaved={(updated) => {
                onPresentation(updated);
                updateSalesPreview('invoices', (items) =>
                  items.map((item) => (item.id === updated.id ? updated : item)),
                );
              }}
            />
            {invoice.note && <p className="rounded-lg bg-warning-bg px-3 py-2 text-[12.5px] text-warning">{invoice.note}</p>}

            <DialogFooter className="flex-wrap">
              {invoice.partyId && (
                <Button variant="outline" onClick={() => navigate(`/app/parties?id=${invoice.partyId}`)}>
                  <BookOpen className="size-4" /> {text('Ledger','খাতা')}
                </Button>
              )}
              <Button
                variant="default"
                className="[@media(pointer:coarse)]:min-h-11"
                data-sales-print-primary=""
                data-print-paper={defaultPrintPaper}
                onClick={() => printInvoice(invoice, language, defaultPrintPaper, showMultiRoleBalance)}
              >
                <Printer className="size-4" />
                {text(
                  `Print (${paperBtnLabel(defaultPrintPaper)})`,
                  `প্রিন্ট (${paperBtnLabel(defaultPrintPaper)})`,
                )}
              </Button>
              {secondaryPrintPapers.includes('A4') && (
                <Button
                  variant="outline"
                  size="sm"
                  className="[@media(pointer:coarse)]:min-h-11"
                  data-print-paper="A4"
                  onClick={() => printInvoice(invoice, language, 'A4', showMultiRoleBalance)}
                >
                  A4
                </Button>
              )}
              {secondaryPrintPapers.includes('80 mm') && (
                <Button
                  variant="outline"
                  size="sm"
                  className="[@media(pointer:coarse)]:min-h-11"
                  data-print-paper="80 mm"
                  onClick={() => printInvoice(invoice, language, '80 mm', showMultiRoleBalance)}
                >
                  80mm
                </Button>
              )}
              {secondaryPrintPapers.includes('58 mm') && (
                <Button
                  variant="outline"
                  size="sm"
                  className="[@media(pointer:coarse)]:min-h-11"
                  data-print-paper="58 mm"
                  onClick={() => printInvoice(invoice, language, '58 mm', showMultiRoleBalance)}
                >
                  58mm
                </Button>
              )}
              <Button variant="outline" onClick={() => navigate(`/app/pos?mode=duplicate&invoice=${invoice.invoice}`)}>
                <Copy className="size-4" /> {text('Duplicate','নকল বিল')}
              </Button>
              <Button variant="outline" onClick={() => navigate(`/app/pos?mode=edit&invoice=${invoice.invoice}`)}>
                <Pencil className="size-4" /> {text('Edit','সংশোধন')}
              </Button>
              <Button variant="outline" onClick={() => onReturn(invoice)}>
                <CornerUpLeft className="size-4" /> {text('Return','ফেরত')}
              </Button>
              <Button variant="outline" onClick={() => navigate(`/app/warranty?invoice=${invoice.invoice}`)}>
                <ShieldCheck className="size-4" /> {text('Warranty','ওয়ারেন্টি')}
              </Button>
              {invoice.due > 0 && <Button onClick={() => onPayment(invoice)}><Banknote className="size-4" /> {text('Take payment','টাকা নিন')}</Button>}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InvoiceDeliveryNoteEditor({
  invoice,
  onSaved,
}: {
  invoice: SalesInvoice;
  onSaved: (updated: SalesInvoice) => void;
}) {
  const { text, language } = useUiCopy();
  const { state: settingsState } = useTenantSettings();
  const courierOn = settingsState.sections.sales.enableCourierBookingMemo === true;
  const addressNoteOn = settingsState.sections.sales.enableDeliveryAddressNote === true;
  const existingLines = buildDeliveryPrintNotes(invoice.deliveryInfo, language);
  const [open, setOpen] = useState(false);
  const [courierName, setCourierName] = useState(invoice.deliveryInfo?.courierName ?? '');
  const [bookingMemoNo, setBookingMemoNo] = useState(invoice.deliveryInfo?.bookingMemoNo ?? '');
  const [deliveryAddress, setDeliveryAddress] = useState(invoice.deliveryInfo?.deliveryAddress ?? invoice.address ?? '');
  const [invoiceNote, setInvoiceNote] = useState(invoice.deliveryInfo?.invoiceNote ?? invoice.note ?? '');
  const [saving, setSaving] = useState(false);

  if (!courierOn && !addressNoteOn && existingLines.length === 0) return null;

  return (
    <div data-testid="sales-invoice-delivery-note-card" className="space-y-2 rounded-xl border border-border bg-ink-50/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-ink">
          {text('Delivery, Courier & Invoice Note', 'ডেলিভারি, কুরিয়ার ও ইনভয়েস নোট')}
        </p>
        {(courierOn || addressNoteOn) && (
          <Button type="button" size="sm" variant="outline" data-testid="sales-edit-delivery-note-btn" onClick={() => setOpen((v) => !v)}>
            <Pencil className="size-3.5" /> {open ? text('Close', 'বন্ধ') : text('Edit note for reprint', 'রিপ্রিন্টের জন্য নোট বদলান')}
          </Button>
        )}
      </div>
      {existingLines.length > 0 && !open && (
        <div className="space-y-0.5 text-xs text-ink-600">
          {existingLines.map((line, i) => <p key={i}>{line}</p>)}
        </div>
      )}
      {open && (
        <div className="space-y-2 pt-1">
          <div className="grid gap-2 sm:grid-cols-2">
            {(courierOn || Boolean(courierName)) && (
              <Input value={courierName} onChange={(e) => setCourierName(e.target.value)} placeholder={text('Courier name', 'কুরিয়ারের নাম')} className="h-8 bg-card text-xs" />
            )}
            {(courierOn || Boolean(bookingMemoNo)) && (
              <Input value={bookingMemoNo} onChange={(e) => setBookingMemoNo(e.target.value)} placeholder={text('Booking memo no', 'বুকিং মেমো নম্বর')} className="h-8 bg-card text-xs" />
            )}
            {(addressNoteOn || Boolean(deliveryAddress)) && (
              <Input value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} placeholder={text('Delivery address', 'ডেলিভারি ঠিকানা')} className="h-8 bg-card text-xs" />
            )}
            {(addressNoteOn || Boolean(invoiceNote)) && (
              <Input value={invoiceNote} onChange={(e) => setInvoiceNote(e.target.value)} placeholder={text('Invoice note', 'ইনভয়েস নোট')} className="h-8 bg-card text-xs" />
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              disabled={saving}
              data-testid="sales-save-delivery-note-btn"
              onClick={async () => {
                let nextInfo: SaleDeliveryInfo = {
                  ...(invoice.deliveryInfo ?? {}),
                  courierName: courierName.trim() || undefined,
                  bookingMemoNo: bookingMemoNo.trim() || undefined,
                  deliveryAddress: deliveryAddress.trim() || undefined,
                  invoiceNote: invoiceNote.trim() || undefined,
                };
                if (isSherErpLiveModeActive()) {
                  setSaving(true);
                  const res = await persistSherErpSaleDeliveryNote({
                    invoiceId: invoice.invoice,
                    expectedVersion: invoice.deliveryInfo?.version,
                    courierName: nextInfo.courierName ?? '',
                    bookingMemoNo: nextInfo.bookingMemoNo ?? '',
                    deliveryAddress: nextInfo.deliveryAddress ?? '',
                    invoiceNote: nextInfo.invoiceNote ?? '',
                  });
                  setSaving(false);
                  if (!res.ok) {
                    toast.error(res.message || text('Could not update delivery note.', 'ডেলিভারি নোট আপডেট করা যায়নি।'));
                    return;
                  }
                  nextInfo = { ...nextInfo, version: res.data?.version };
                }
                onSaved({ ...invoice, deliveryInfo: nextInfo });
                setOpen(false);
                toast.success(text('Delivery/courier note updated for reprint.', 'রিপ্রিন্টের জন্য ডেলিভারি/কুরিয়ার নোট আপডেট হয়েছে।'));
              }}
            >
              {saving ? text('Saving…', 'রাখা হচ্ছে…') : text('Save note', 'নোট সংরক্ষণ')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

type PaymentDraft = { id: string; method: PaymentMethod; amount: string; account: string; accountId?: string };

function PaymentDialog({
  invoice,
  onClose,
  onSave
}: {
  invoice: SalesInvoice | null;
  onClose: () => void;
  onSave: (invoice: SalesInvoice, rows: PaymentDraft[]) => boolean;
}) {
  const {text,showHelper}=useUiCopy();
  const moneySnap = useMoneyAccounts();
  const [rows, setRows] = useState<PaymentDraft[]>([{ id: 'p1', method: 'Cash', amount: '', account: '', accountId: CASH_DRAWER_ID }]);
  const nextRowId = useRef(2);
  const {
    state: saveFeedbackState,
    reset: resetSaveFeedback,
    triggerSuccess: triggerSaveSuccess,
    triggerError: triggerSaveError,
  } = useActionFeedback();

  const total = salesPaymentTotal(rows);

  const close = () => {
    setRows([{ id: 'p1', method: 'Cash', amount: '', account: '', accountId: CASH_DRAWER_ID }]);
    resetSaveFeedback();
    onClose();
  };

  return (
    <Dialog open={!!invoice} onOpenChange={(open) => !open && close()}>
      <DialogContent className="sales-mobile-dialog sm:max-w-xl">
        {invoice && (
          <>
            <DialogHeader>
              <DialogTitle>{text('Take payment','টাকা নিন')} {showHelper&&<span className="font-bn text-sm font-normal text-ink-500">পেমেন্ট নিন</span>}</DialogTitle>
              <DialogDescription>{invoice.invoice} · {invoice.party} · {text('due','বাকি')} {taka(invoice.due)}</DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              {rows.map((row, index) => (
                <div key={row.id} className="min-w-0 rounded-lg border border-border bg-ink-50/40 p-2">
                  <div className="grid min-w-0 grid-cols-[92px_minmax(0,1fr)_36px] gap-1.5">
                    <FormSelect
                      aria-label={text(`Payment method ${index + 1}`, `পেমেন্টের মাধ্যম ${index + 1}`)}
                      value={row.method}
                      onChange={(event) => {
                        const nextMethod = event.target.value as PaymentMethod;
                        const first = nextMethod === 'Customer Credit' ? undefined : filterMoneyAccountsForMethod(moneySnap.accounts, nextMethod as MoneyPaymentMethod)[0];
                        setRows(items => items.map(item => item.id === row.id ? { ...item, method: nextMethod, account: first?.name ?? '', accountId: first?.id } : item));
                      }}
                      options={paymentMethods.map(method => ({value:method,label:text(method,method==='Cash'?'ক্যাশ':method==='Bank'?'ব্যাংক':method==='Card'?'কার্ড':method)}))}
                    />
                    <MoneyAccountPicker
                      compact
                      method={(row.method === 'Customer Credit' ? 'Cash' : row.method) as MoneyPaymentMethod}
                      value={row.accountId ?? ''}
                      onChange={(accountId, account) =>
                        setRows(items => items.map(item => item.id === row.id ? { ...item, accountId, account: account?.name ?? '' } : item))
                      }
                    />
                    <button
                      type="button"
                      disabled={rows.length === 1}
                      onClick={() => setRows(items => items.filter(item => item.id !== row.id))}
                      className="flex size-9 items-center justify-center rounded-md text-helper hover:bg-danger-bg hover:text-danger disabled:opacity-30"
                      aria-label={text(`Remove payment ${index + 1}`, `পেমেন্ট ${index + 1} সরান`)}>
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                  <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
                    <div className="relative min-w-0 flex-1">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-sm text-ink-400">৳</span>
                      <Input
                        aria-label={text(`Payment amount ${index + 1}`, `পেমেন্টের পরিমাণ ${index + 1}`)}
                        className="h-9 min-w-0 pl-7 text-right font-medium"
                        value={row.amount}
                        inputMode="decimal"
                        onChange={(event) => setRows(items => items.map(item => item.id === row.id ? { ...item, amount: event.target.value.replace(/[^\d.]/g, '') } : item))}
                        placeholder="0"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!Number.isFinite(salesPaymentRemainder(invoice.due, rows, row.id))}
                      onClick={() => {
                        const remaining = salesPaymentRemainder(invoice.due, rows, row.id);
                        if (Number.isFinite(remaining)) setRows(items => items.map(item => item.id === row.id ? { ...item, amount: String(remaining) } : item));
                      }}
                      className="h-9 shrink-0 rounded-md border border-border bg-card px-2 text-[10.5px] font-medium text-teal-700 hover:bg-teal-50 disabled:opacity-40">
                      {text('Remaining','বাকি')}
                    </button>
                  </div>
                </div>
              ))}


              <button
                type="button"
                onClick={() => setRows(items => [...items, { id: `p${nextRowId.current++}`, method: 'Cash', amount: '', account: '' }])}
                className="flex items-center gap-1.5 text-[12.5px] font-medium text-teal-700 hover:underline">
                <Plus className="size-3.5" /> {text('Add another payment source','আরও পেমেন্ট মাধ্যম')}
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-xl bg-ink-50 p-3 text-center text-[12px]">
              <div><p className="text-ink-400">{text('Invoice due','বিলের বাকি')}</p><p className="mt-0.5 font-semibold text-ink">{taka(invoice.due)}</p></div>
              <div><p className="text-ink-400">{text('This payment','এবার জমা')}</p><p className="mt-0.5 font-semibold text-ink">{taka(Number.isFinite(total) ? total : 0)}</p></div>
              <div><p className="text-ink-400">{text('Remaining','অবশিষ্ট')}</p><p className={`mt-0.5 font-semibold ${invoice.due - total > 0 ? 'text-danger' : 'text-success'}`}>{Number.isFinite(total) ? taka(Math.max(invoice.due - total, 0)) : '—'}</p></div>
            </div>

            {!Number.isFinite(total) && <p role="alert" className="text-sm text-danger">{text('Enter a valid amount (up to two decimal places).','সঠিক টাকার পরিমাণ লিখুন (দশমিকের পর সর্বোচ্চ দুই ঘর)।')}</p>}
            <DialogFooter>
              <Button variant="outline" onClick={close}>{text('Cancel','বাতিল')}</Button>
              <Button
                disabled={!Number.isFinite(total) || total <= 0 || Math.round(total * 100) > Math.round(invoice.due * 100)}
                feedbackState={saveFeedbackState}
                workingLabel={text('Saving…','সংরক্ষণ হচ্ছে…')}
                successLabel={text('Saved','সংরক্ষিত')}
                errorLabel={text('Retry','আবার চেষ্টা করুন')}
                className="min-w-[124px]"
                onClick={() => { if (onSave(invoice, rows)) { triggerSaveSuccess(); close(); } else { triggerSaveError(); } }}>
                {text('Save payment','পেমেন্ট লিখুন')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}


type CustomerPaymentDraft = {
  customer: string;
  amount: string;
  method: PaymentMethod;
  account: string;
  allocation: 'Settle oldest due' | 'Keep as customer credit';
  accountId?: string;
};

function CustomerPaymentDialog({
  open,
  customers,
  onClose,
  onSave
}: {
  open: boolean;
  customers: string[];
  onClose: () => void;
  onSave: (draft: CustomerPaymentDraft) => boolean;
}) {
  const {text,showHelper}=useUiCopy();
  const moneySnap = useMoneyAccounts();
  const [customer, setCustomer] = useState(customers[0] ?? '');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('Cash');
  const [account, setAccount] = useState('');
  const [accountId, setAccountId] = useState<string>(CASH_DRAWER_ID);
  const [allocation, setAllocation] = useState<CustomerPaymentDraft['allocation']>('Settle oldest due');
  const amountNumber = positiveSalesAmount(amount);
  const {
    state: saveFeedbackState,
    reset: resetSaveFeedback,
    triggerSuccess: triggerSaveSuccess,
    triggerError: triggerSaveError,
  } = useActionFeedback();

  const close = () => {
    setAmount('');
    setAccount('');
    setAccountId(CASH_DRAWER_ID);
    setAllocation('Settle oldest due');
    resetSaveFeedback();
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && close()}>
      <DialogContent className="sales-mobile-dialog sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{text('Customer payment','ক্রেতার টাকা জমা')} {showHelper&&<span className="font-bn text-sm font-normal text-ink-500">কাস্টমার পেমেন্ট</span>}</DialogTitle>
          <DialogDescription>{text('Receive money against customer dues or keep it as reusable customer credit.','ক্রেতার বাকি মেটাতে টাকা নিন অথবা অগ্রিম জমা রাখুন।')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-[12px] font-medium text-ink sm:col-span-2">
            {text('Customer','ক্রেতা')}
            <FormSelect className="mt-1" value={customer} onChange={(event) => setCustomer(event.target.value)} options={customers} />
          </label>
          <label className="text-[12px] font-medium text-ink">
            {text('Method','মাধ্যম')}
            <FormSelect className="mt-1" value={method} onChange={(event) => {
              const next = event.target.value as PaymentMethod;
              setMethod(next);
              const first = next === 'Customer Credit' ? undefined : filterMoneyAccountsForMethod(moneySnap.accounts, next as MoneyPaymentMethod)[0];
              setAccountId(first?.id ?? '');
              setAccount(first?.name ?? '');
            }} options={paymentMethods.map(method=>({value:method,label:text(method,method==='Cash'?'ক্যাশ':method==='Bank'?'ব্যাংক':method==='Card'?'কার্ড':method)}))} />
          </label>
          <div className="text-[12px] font-medium text-ink">
            {text('Account','হিসাব')}
            <div className="mt-1">
              <MoneyAccountPicker
                compact
                method={(method === 'Customer Credit' ? 'Cash' : method) as MoneyPaymentMethod}
                value={accountId}
                onChange={(id, acc) => {
                  setAccountId(id);
                  setAccount(acc?.name ?? '');
                }}
              />
            </div>
          </div>
          <label className="text-[12px] font-medium text-ink">
            {text('Amount','টাকা')}
            <Input className="mt-1 text-right" value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ''))} placeholder="0" />
          </label>
          <label className="text-[12px] font-medium text-ink">
            {text('Allocation','কোন বাকি মেটাবেন')}
            <FormSelect className="mt-1" value={allocation} onChange={(event) => setAllocation(event.target.value as CustomerPaymentDraft['allocation'])} options={[{value:'Settle oldest due',label:text('Settle oldest due','আগের বাকি আগে মেটান')},{value:'Keep as customer credit',label:text('Keep as customer credit','ক্রেতার অগ্রিম জমা রাখুন')}]} />
          </label>
        </div>
        <div className="rounded-lg bg-ink-50 p-3 text-[12px] text-ink-600">
          {allocation === 'Settle oldest due'
            ? text('HisabIQ applies this payment to the customer’s oldest due invoices first. Any remainder becomes customer credit.','আগের বাকি বিল আগে মেটানো হবে। বেশি টাকা থাকলে অগ্রিম জমা থাকবে।')
            : text('The full amount stays as customer credit and can be applied to an invoice or refunded later.','পুরো টাকা অগ্রিম জমা থাকবে। পরে বিল মেটাতে বা ফেরত দিতে পারবেন।')}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>{text('Cancel','বাতিল')}</Button>
          <Button
            disabled={!customer || !Number.isFinite(amountNumber) || amountNumber <= 0}
            feedbackState={saveFeedbackState}
            workingLabel={text('Saving…','সংরক্ষণ হচ্ছে…')}
            successLabel={text('Saved','সংরক্ষিত')}
            errorLabel={text('Retry','আবার চেষ্টা করুন')}
            className="min-w-[124px]"
            onClick={() => {
              if (onSave({ customer, amount, method, account, accountId, allocation })) { triggerSaveSuccess(); close(); } else { triggerSaveError(); }
            }}
          >{text('Save payment','পেমেন্ট লিখুন')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CreditActionDialog({
  action,
  invoices,
  onClose,
  onApply,
  onRefund
}: {
  action: { credit: CustomerCredit; mode: 'apply' | 'refund' } | null;
  invoices: SalesInvoice[];
  onClose: () => void;
  onApply: (credit: CustomerCredit, invoiceId: string, amount: number) => void;
  onRefund: (
    credit: CustomerCredit,
    amount: number,
    method: PaymentMethod,
    account: string,
    accountId?: string,
    payments?: Array<{ method: string; amount: number; account?: string; bankAccountId?: string }>,
  ) => void;
}) {
  const credit = action?.credit ?? null;
  const dueInvoices = credit ? invoices.filter((invoice) => invoice.party === credit.customer && invoice.due > 0) : [];
  const moneySnap = useMoneyAccounts();
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('Cash');
  const {text}=useUiCopy();
  const [account, setAccount] = useState('');
  const [accountId, setAccountId] = useState<string>(CASH_DRAWER_ID);
  const [refundSplits, setRefundSplits] = useState<FinancePaymentDraft[]>([
    { id: 'credit-refund-0', method: 'Cash', accountId: CASH_DRAWER_ID, amount: '' },
  ]);
  const selectedInvoice = dueInvoices.find((invoice) => invoice.invoice === invoiceId) ?? dueInvoices[0] ?? null;
  const maxAmount = credit ? Math.min(credit.balance, action?.mode === 'apply' ? selectedInvoice?.due ?? 0 : credit.balance) : 0;
  const amountNumber = positiveSalesAmount(amount);

  const close = () => {
    setInvoiceId('');
    setAmount('');
    setMethod('Cash');
    setAccount('');
    setAccountId(CASH_DRAWER_ID);
    setRefundSplits([{ id: 'credit-refund-0', method: 'Cash', accountId: CASH_DRAWER_ID, amount: '' }]);
    onClose();
  };

  return (
    <Dialog open={!!action} onOpenChange={(nextOpen) => !nextOpen && close()}>
      <DialogContent className="sales-mobile-dialog sm:max-w-lg">
        {credit && action && (
          <>
            <DialogHeader>
              <DialogTitle>{action.mode === 'apply' ? text('Apply customer credit','ক্রেতার অগ্রিম দিয়ে বাকি মেটান') : text('Refund customer credit','ক্রেতার অগ্রিম ফেরত দিন')}</DialogTitle>
              <DialogDescription>{credit.customer} · {text('available','জমা আছে')} {taka(credit.balance)}</DialogDescription>
            </DialogHeader>
            {action.mode === 'apply' ? (
              <div className="space-y-3">
                <label className="text-[12px] font-medium text-ink">
                  {text('Due invoice','বাকি বিল')}
                  <FormSelect
                    className="mt-1"
                    value={selectedInvoice?.invoice ?? ''}
                    onChange={(event) => { setInvoiceId(event.target.value); setAmount(''); }}
                    options={dueInvoices.map((invoice) => invoice.invoice)}
                  />
                </label>
                {selectedInvoice && (
                  <div className="rounded-lg bg-ink-50 p-3 text-[12px]">
                    <div className="flex justify-between"><span className="text-ink-500">{text('Invoice','বিল')}</span><span className="font-medium">{selectedInvoice.invoice}</span></div>
                    <div className="mt-1 flex justify-between"><span className="text-ink-500">{text('Due','বাকি')}</span><span className="font-medium text-danger">{taka(selectedInvoice.due)}</span></div>
                  </div>
                )}
                <label className="text-[12px] font-medium text-ink">
                  {text('Amount','টাকা')}
                  <Input className="mt-1 text-right" value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ''))} placeholder={maxAmount ? String(maxAmount) : '0'} />
                </label>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-[12px] font-medium text-ink sm:col-span-2">
                  {text('Refund amount','ফেরত দেওয়ার টাকা')}
                  <Input className="mt-1 text-right" value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ''))} placeholder={String(credit.balance)} />
                </label>
                <div data-testid="customer-credit-refund-split-editor" className="sm:col-span-2">
                  <FinancePaymentSplitEditor
                    accounts={moneySnap.accounts as unknown as FinanceAccount[]}
                    rows={refundSplits}
                    onChange={(nextRows) => {
                      setRefundSplits(nextRows);
                      const first = nextRows[0];
                      if (first) {
                        setMethod(first.method as PaymentMethod);
                        setAccountId(first.accountId);
                        const matched = moneySnap.accounts.find((a) => a.id === first.accountId);
                        setAccount(matched?.name ?? '');
                      }
                    }}
                    totalAmount={amountNumber}
                    enforceOutflowGuard
                  />
                </div>
              </div>
            )}
            {!selectedInvoice && action.mode === 'apply' && <p className="rounded-lg bg-warning-bg p-3 text-xs text-warning">{text('This customer has no due invoice to settle.','এই ক্রেতার কোনো বাকি বিল নেই।')}</p>}
            <DialogFooter>
              <Button variant="outline" onClick={close}>{text('Cancel','বাতিল')}</Button>
              <Button
                disabled={!Number.isFinite(amountNumber) || amountNumber <= 0 || Math.round(amountNumber * 100) > Math.round(maxAmount * 100) || (action.mode === 'apply' && !selectedInvoice)}
                onClick={() => {
                  if (!Number.isFinite(amountNumber) || amountNumber <= 0 || Math.round(amountNumber * 100) > Math.round(maxAmount * 100)) return;
                  if (action.mode === 'apply' && selectedInvoice) onApply(credit, selectedInvoice.id, amountNumber);
                  if (action.mode === 'refund') {
                    const legs = refundSplits
                      .map((r) => ({
                        method: r.method,
                        amount: r.amount.trim() === '' && refundSplits.length === 1 ? amountNumber : (Number(r.amount) || 0),
                        bankAccountId: r.method === 'Cash' ? undefined : r.accountId || undefined,
                        account: moneySnap.accounts.find((a) => a.id === r.accountId)?.name || undefined,
                      }))
                      .filter((r) => r.amount > 0);
                    onRefund(credit, amountNumber, method, account, accountId, legs.length > 0 ? legs : undefined);
                  }
                  close();
                }}>
                {action.mode === 'apply' ? text('Apply credit','জমা দিয়ে বাকি মেটান') : text('Refund credit','জমা ফেরত দিন')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Sales() {
 const recoveryDelete=useRecoveryDelete();
  const { state: settingsState } = useTenantSettings();
  const { mode: sessionMode, snapshot: sessionSnapshot } = useSession();
  const canVoidLiveSale =
    sessionMode === 'shererp' &&
    sessionSnapshot.status === 'authenticated' &&
    (!sessionSnapshot.features.includes('staff-rbac') || sessionSnapshot.permissions.includes('sale.invoice.void'));
  const canViewProfit = useMemo(() => {
    if (sessionSnapshot.status !== 'authenticated') return true;
    const isStaff = sessionSnapshot.features.includes('staff-rbac');
    return canViewCostAndProfit({
      isStaff,
      role: sessionSnapshot.roleName,
      permissions: sessionSnapshot.staffPermissions ?? sessionSnapshot.permissions,
    });
  }, [sessionSnapshot]);
  const [voidTarget, setVoidTarget] = useState<SalesInvoice | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [deleteReturnTarget, setDeleteReturnTarget] = useState<SalesReturn | null>(null);
  const [returnCautions, setReturnCautions] = useState<string[] | null>(null);
  const [deleteReturnReason, setDeleteReturnReason] = useState('');
  const liveMode = isSherErpLiveModeActive();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const isTablet = useMediaQuery('(min-width: 768px) and (max-width: 1279px)');
  const {text,language,showHelper}=useUiCopy();
  const sl=(english:string)=>salesLabel(language,english);
  const navigate = useNavigate();
  const location = useLocation();
  const { flashRow, isFlashed, rowProps } = useRowFlash();
  const flashedSaleId = (location.state as { flashedSaleId?: string } | null)?.flashedSaleId;
  useEffect(()=>{if(flashedSaleId)flashRow(flashedSaleId);},[flashedSaleId,flashRow]);
  const [searchParams,setSearchParams] = useSearchParams();
  const routeTab=searchParams.get('tab');
  const allowedTabs:Tab[]=['sales','return','returns','credits','drafts','installments'];
  const [tab,setTab]=useState<Tab>(()=>allowedTabs.includes(routeTab as Tab)?routeTab as Tab:'sales');
  useEffect(()=>{if(routeTab&&allowedTabs.includes(routeTab as Tab))setTab(routeTab as Tab);else if(!routeTab)setTab('sales');},[routeTab]);
  const chooseTab=(id:Tab)=>{setTab(id);setSearchParams(current=>{
   const next=new URLSearchParams(current);if(id==='sales')next.delete('tab');else next.set('tab',id);return next;
  },{replace:true});};
  const {invoices,returns,credits,templates,drafts}=useSyncExternalStore(subscribeSalesPreview,getSalesPreviewSnapshot,getSalesPreviewSnapshot);
  const setInvoices=(update:(items:SalesInvoice[])=>SalesInvoice[])=>updateSalesPreview('invoices',update);
  const setReturns=(update:(items:SalesReturn[])=>SalesReturn[])=>updateSalesPreview('returns',update);
  const setCredits=(update:(items:CustomerCredit[])=>CustomerCredit[])=>updateSalesPreview('credits',update);
  const [installmentTick, setInstallmentTick] = useState(0);
  useEffect(() => subscribeInstallmentStore(() => setInstallmentTick((n) => n + 1)), []);
  useEffect(() => {
    if (liveMode) {
      void refreshSherErpInstallments();
    }
  }, [liveMode, tab === 'installments']);
  const [installmentReceiveTarget, setInstallmentReceiveTarget] = useState<PreviewInstallmentAgreement | null>(null);
  const [installmentRescheduleTarget, setInstallmentRescheduleTarget] = useState<PreviewInstallmentAgreement | null>(null);
  const [installmentAdjustTarget, setInstallmentAdjustTarget] = useState<{ agreement: PreviewInstallmentAgreement; mode: 'Return' | 'Settlement' } | null>(null);
  const [installmentReverseTarget, setInstallmentReverseTarget] = useState<{ agreement: PreviewInstallmentAgreement; receipt: InstallmentPaymentPreviewEvent } | null>(null);
  const installmentAgreements = useMemo(() => listInstallmentPreviews(), [installmentTick, invoices]);
  const showInstallmentsTab = useMemo(() => {
    const summaries = installmentAgreements.map((agreement) => {
      const proj = projectInstallmentLifecycle(
        agreement,
        listInstallmentReceipts(agreement.id),
        listInstallmentLifecycleEvents(agreement.id),
        businessToday(),
      );
      return {
        status: proj.totalOutstandingPaisa > 0 ? 'Active' : 'Settled',
        outstandingPaisa: proj.totalOutstandingPaisa,
      };
    });
    return shouldShowInstallmentsTab(settingsState.sections.sales.enableInstallments, summaries);
  }, [installmentAgreements, settingsState.sections.sales.enableInstallments]);
  const [templateEditor,setTemplateEditor]=useState<{template:SaleTemplate|null}|null>(null);
  const [returnDetail, setReturnDetail] = useState<SalesReturn | null>(null);

  const routeQuery=searchParams.get('q') ?? '';
  const [query, setQuery] = useState(routeQuery);
  useEffect(()=>setQuery(routeQuery),[routeQuery]);
  const [customerFilter, setCustomerFilter] = useState('All customers');
  const [status, setStatus] = useState('All status');
  const [method, setMethod] = useState('All payments');
  const {columns:wideSalesColumns,setColumns:setWideSalesColumns}=useModuleColumns("sales",salesColumnStorageKey,defaultVisibleSalesColumns);
  const {columns:tabletSalesColumns,setColumns:setTabletSalesColumns}=useModuleColumns("sales",tabletSalesColumnStorageKey,tabletVisibleSalesColumns);
  const visibleSalesColumns = isTablet ? tabletSalesColumns : wideSalesColumns;
  const [detail, setDetail] = useState<SalesInvoice | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<SalesInvoice | null>(null);
  const [customerPaymentOpen, setCustomerPaymentOpen] = useState(false);
  const [creditAction, setCreditAction] = useState<{ credit: CustomerCredit; mode: 'apply' | 'refund' } | null>(null);
  const [returnCustomer, setReturnCustomer] = useState('Rahman Hardware');
  const [returnInvoiceIds, setReturnInvoiceIds] = useState<string[]>([]);
  const [returnQty, setReturnQty] = useState<Record<string, string>>({});
  const [returnUnitQuantities, setReturnUnitQuantities] = useState<Record<string, UnitQuantityMap>>({});
  const [returnReason, setReturnReason] = useState<Record<string, string>>({});
  const [returnDamaged, setReturnDamaged] = useState<Record<string, boolean>>({});
  const [skipDeliveryDeduction, setSkipDeliveryDeduction] = useState(false);
  const [returnSerials, setReturnSerials] = useState<Record<string, string>>({});
  const [bundleReturnChoices,setBundleReturnChoices]=useState<Record<string,Record<string,BundleReturnSelection>>>({});
  const [bundleReturnPreviewOpen,setBundleReturnPreviewOpen]=useState(false);
  const [returnSettlement, setReturnSettlement] = useState<SalesReturn['settlement']>('Adjust due');
  const moneySnap = useMoneyAccounts();
  const [returnRefundMethod, setReturnRefundMethod] = useState<Exclude<PaymentMethod, 'Customer Credit'>>('Cash');
  const [returnRefundAccount, setReturnRefundAccount] = useState('');
  const [returnRefundAccountId, setReturnRefundAccountId] = useState<string>(CASH_DRAWER_ID);
  const [returnRefundSplits, setReturnRefundSplits] = useState<FinancePaymentDraft[]>([
    { id: 'sales-return-refund-0', method: 'Cash', accountId: CASH_DRAWER_ID, amount: '' },
  ]);

  const toggleSalesColumn = (column:SalesColumn)=>{const setColumns=isTablet?setTabletSalesColumns:setWideSalesColumns;setColumns(current=>({...current,[column]:!current[column]}));};

  const customerNames = useMemo(
    () => Array.from(new Set(invoices.map((invoice) => invoice.party))),
    [invoices]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return invoices.filter((invoice) => {
      if (customerFilter !== 'All customers' && invoice.party !== customerFilter) return false;
      if (status !== 'All status' && invoice.status !== status) return false;
      if (method !== 'All payments' && !invoice.payments.some((payment) => payment.method === method) && invoice.method !== method) return false;
      if (!q) return true;
      return (
        matchesSalesDeliverySearch(invoice, q) ||
        fuzzyMatch(q,[
          invoice.invoice,
          invoice.party,
          invoice.phone ?? '',
          invoice.address ?? '',
          ...invoice.lines.map((line) => line.name)
        ])
      );
    });
  }, [customerFilter, invoices, method, query, status]);

  const salesTotal = invoices.reduce((sum, invoice) => sum + invoice.total, 0);
  const receivedTotal = invoices.reduce((sum, invoice) => sum + invoice.paid, 0);
  const dueTotal = invoices.reduce((sum, invoice) => sum + invoice.due, 0);
  const returnTotal = returns.reduce((sum, item) => sum + item.amount, 0);
  const creditTotal = credits.reduce((sum, item) => sum + item.balance, 0);

  const currentMonthEn = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'Asia/Dhaka' }).format(new Date(`${businessToday()}T12:00:00Z`));
  const currentMonthBn = new Intl.DateTimeFormat('bn-BD', { month: 'short', timeZone: 'Asia/Dhaka' }).format(new Date(`${businessToday()}T12:00:00Z`));
  const summary = [
    { label: text(`Sales · ${currentMonthEn}`, `${currentMonthBn} বিক্রি`), value: taka(salesTotal), sub: text(`${invoices.length} invoices`,`${invoices.length}টি বিল`) },
    { label: text(`Received · ${currentMonthEn}`, `${currentMonthBn} জমা`), value: taka(receivedTotal), sub: text('Cash, bank & mobile','ক্যাশ, ব্যাংক ও মোবাইল') },
    { label: text('Outstanding due','ক্রেতার কাছে পাওনা'), value: taka(dueTotal), sub: text('Customer receivable · বাকি','ক্রেতাদের বাকি'), tone: 'text-danger' },
    { label: text('Sales returns','বিক্রি ফেরত'), value: taka(returnTotal), sub: text(`${returns.length} return memos · credit ${taka(creditTotal)}`,`${returns.length}টি ফেরত · জমা ${taka(creditTotal)}`), tone: 'text-warning' }
  ];

  const customerInvoices = invoices.filter((invoice) => invoice.party === returnCustomer);
  const selectedReturnDue = customerInvoices.filter((invoice) => returnInvoiceIds.includes(invoice.id)).reduce((sum, invoice) => sum + invoice.due, 0);
  const selectedReturnInvoices = invoices.filter((invoice) => returnInvoiceIds.includes(invoice.id));
  const selectedReturnLines = selectedReturnInvoices.flatMap((invoice) => invoice.lines.map((line) => ({ invoice, line })));
  const ordinaryReturnPlans=selectedReturnLines.filter(({line})=>!isBundleReturnLine(line)).map(({invoice,line})=>
    planOrdinaryReturn(invoice,line,returnQty[line.id]??'',(returnSerials[line.id]??'').split(',').map(value=>value.trim()).filter(Boolean),returns));
  const returnLimit=(line:SalesInvoice['lines'][number])=>isBundleReturnLine(line)
    ?line.returnableQuantity??0:ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.remaining??0;
  const selectedBundlePlans=selectedReturnLines.filter(({line})=>isBundleReturnLine(line)&&Number(returnQty[line.id]??'')>0)
    .map(({invoice,line})=>planBundleReturn({
      invoice,line,sets:Number(returnQty[line.id]),choices:bundleReturnChoices[line.id]??{},
      priorReturns:returns.flatMap(r=>r.bundleReturns??[])
    }));
  const includesBundleReturn=selectedBundlePlans.length>0;
  const returnAmount = selectedReturnLines.reduce((sum,{line})=>{
    if(isBundleReturnLine(line))return sum+(selectedBundlePlans.find(p=>p.lineId===line.id)?.refundEstimate??0);
    return Math.round((sum+(ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.amount??0))*100)/100;
  },0);
  const selectedReturnDeliveryCost = selectedReturnInvoices.reduce(
    (sum, inv) => sum + (inv.deliveryInfo?.deliveryCostMode !== 'customer_direct' ? Number(inv.deliveryInfo?.deliveryCost || 0) : 0),
    0,
  );
  const selectedReturnIsFull =
    selectedReturnInvoices.length > 0 &&
    selectedReturnInvoices.every((inv) => isInvoiceFullReturn(inv, returnQty));
  const returnSettlementPreview = computeReturnSettlementPreview({
    grossReturnAmount: returnAmount,
    invoiceDue: selectedReturnDue,
    deliveryCost: selectedReturnDeliveryCost,
    deliveryCostMode: selectedReturnInvoices.find((inv) => (inv.deliveryInfo?.deliveryCost ?? 0) > 0)?.deliveryInfo?.deliveryCostMode ?? 'shop_owner',
    isFullReturn: selectedReturnIsFull,
    skipDeliveryDeduction,
  });
  const returnIssues=ordinaryReturnPlans.flatMap(plan=>plan.quantity!==0||returnQty[plan.lineId]?plan.issues:[]);

  const openReturn = (invoice: SalesInvoice) => {
    setReturnCustomer(invoice.party);
    setReturnInvoiceIds([invoice.id]);
    setReturnQty({}); setReturnUnitQuantities({});
    setReturnReason({});
    setReturnDamaged({});
    setSkipDeliveryDeduction(false);
    setReturnSerials({});
    setBundleReturnChoices({});
    setDetail(null);
    chooseTab('return');
  };

  // Handoff from POS Sale Completed Return / Void actions (reuses existing Sales flows; zero duplicate logic)
  const handledHandoffRef = useRef<string | null>(null);
  const routeInvoice = searchParams.get('invoice');
  const routeAction = searchParams.get('action');
  useEffect(() => {
    if (!routeInvoice) return;
    const key = `${routeTab ?? ''}:${routeAction ?? ''}:${routeInvoice}`;
    if (handledHandoffRef.current === key) return;
    const matched = invoices.find((inv) => inv.invoice === routeInvoice || inv.id === routeInvoice);
    if (!matched) return;
    if (routeTab === 'return') {
      handledHandoffRef.current = key;
      openReturn(matched);
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete('invoice');
        return next;
      }, { replace: true });
    } else if (routeAction === 'void' && canVoidLiveSale) {
      handledHandoffRef.current = key;
      setVoidReason('');
      setVoidTarget(matched);
      setSearchParams((current) => {
        const next = new URLSearchParams(current);
        next.delete('action');
        next.delete('invoice');
        return next;
      }, { replace: true });
    }
  }, [routeInvoice, routeAction, routeTab, invoices, canVoidLiveSale]);

  const savePayment = (invoice: SalesInvoice, rows: PaymentDraft[]) => {
    const amount = salesPaymentTotal(rows);
    const currentInvoice = getSalesPreviewSnapshot().invoices.find(item => item.id === invoice.id);
    if (!currentInvoice || !Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) > Math.round(currentInvoice.due * 100)) {
      toast.error(sl('Enter a valid payment within the remaining due'));
      return false;
    }
    const payments: SalePayment[] = rows
      .filter((row) => positiveSalesAmount(row.amount) > 0)
      .map((row, index) => ({
        id: `${invoice.id}-new-${Date.now()}-${index}`,
        method: row.method,
        amount: positiveSalesAmount(row.amount),
        ...(row.account.trim() ? { account: row.account.trim() } : {}),
        ...(row.accountId ? { accountId: row.accountId } : {}),
      }));
    setInvoices((items) => items.map((item) => {
      if (item.id !== invoice.id) return item;
      const paid = Math.min(item.total, item.paid + amount);
      const due = Math.max(item.total - paid, 0);
      return {
        ...item,
        paid,
        due,
        method: payments[0]?.method ?? item.method,
        status: due === 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Due',
        payments: [...item.payments, ...payments]
      };
    }));
    if (liveMode) void invalidateSherErpDomains(['bank', 'cash', 'sales', 'parties', 'dashboard']);
    flashRow(invoice.id);
    toast.success(sl('Payment saved'), { description: `${invoice.invoice} · ${taka(amount)}` });
    return true;
  };

  const receiveCustomerPayment = (draft: CustomerPaymentDraft) => {
    const amount = positiveSalesAmount(draft.amount);
    if (!draft.customer || !Number.isFinite(amount) || amount <= 0) {
      toast.error(sl('Enter a valid payment amount'));
      return false;
    }

    const allocations = new Map<string, number>();
    let remainder = amount;
    if (draft.allocation === 'Settle oldest due') {
      for (const invoice of invoices.filter((item) => item.party === draft.customer && item.due > 0)) {
        if (remainder <= 0) break;
        const applied = Math.min(invoice.due, remainder);
        allocations.set(invoice.id, applied);
        remainder -= applied;
      }

      setInvoices((items) => items.map((invoice) => {
        const applied = allocations.get(invoice.id) ?? 0;
        if (!applied) return invoice;
        const paid = invoice.paid + applied;
        const due = Math.max(invoice.total - paid, 0);
        return {
          ...invoice,
          paid,
          due,
          method: draft.method,
          status: due === 0 ? 'Paid' : 'Partial',
          payments: [...invoice.payments, {
            id: `${invoice.id}-customer-${Date.now()}`,
            method: draft.method,
            amount: applied,
            ...(draft.account.trim() ? { account: draft.account.trim() } : {}),
            ...(draft.accountId ? { accountId: draft.accountId } : {}),
          }]
        };
      }));
    } else {
      remainder = amount;
    }

    const firstAllocatedId = allocations.keys().next().value;
    if (firstAllocatedId) flashRow(firstAllocatedId);

    if (remainder > 0) {
      setCredits((items) => {
        const existing = items.find((credit) => credit.customer === draft.customer);
        if (existing) return items.map((credit) => credit.id === existing.id ? {
          ...credit,
          balance: credit.balance + remainder,
          source: draft.allocation === 'Keep as customer credit' ? 'Customer payment' : 'Payment remainder',
          updatedAt: formatDay(businessToday())
        } : credit);
        return [{
          id: `CR-${String(32 + items.length - seedCredits.length).padStart(6, '0')}`,
          customer: draft.customer,
          balance: remainder,
          source: draft.allocation === 'Keep as customer credit' ? 'Customer payment' : 'Payment remainder',
          updatedAt: formatDay(businessToday())
        }, ...items];
      });
    }

    if (liveMode) void invalidateSherErpDomains(['bank', 'cash', 'sales', 'parties', 'dashboard']);
    toast.success(sl('Customer payment saved'), {
      description: remainder > 0 ? `${taka(amount - remainder)} settled · ${taka(remainder)} credit` : `${taka(amount)} settled against due invoices`
    });
    return true;
  };

  const applyCustomerCredit = (credit: CustomerCredit, invoiceId: string, amount: number) => {
    setInvoices((items) => items.map((invoice) => {
      if (invoice.id !== invoiceId) return invoice;
      const paid = Math.min(invoice.total, invoice.paid + amount);
      const due = Math.max(invoice.total - paid, 0);
      return {
        ...invoice,
        paid,
        due,
        method: 'Customer Credit',
        status: due === 0 ? 'Paid' : 'Partial',
        payments: [...invoice.payments, { id: `${invoice.id}-credit-${Date.now()}`, method: 'Customer Credit', amount, account: 'Customer credit' }]
      };
    }));
    setCredits((items) => items.map((item) => item.id === credit.id ? { ...item, balance: Math.max(item.balance - amount, 0), source: `Applied to invoice`, updatedAt: formatDay(businessToday()) } : item));
    if (sessionMode === 'shererp' && credit.customerId) {
      void applySherErpStoreCreditToInvoice({
        customerId: credit.customerId,
        invoiceId,
        amount,
        payDate: new Date().toISOString().slice(0, 10),
        note: `Store credit applied to ${invoiceId}`,
      });
    }
    flashRow(invoiceId);
    toast.success(sl('Customer credit applied'), { description: `${credit.customer} · ${taka(amount)}` });
  };

  const refundCustomerCredit = (
    credit: CustomerCredit,
    amount: number,
    method: PaymentMethod,
    account: string,
    accountId?: string,
    payments?: Array<{ method: string; amount: number; account?: string; bankAccountId?: string }>,
  ) => {
    setCredits((items) => items.map((item) => item.id === credit.id ? { ...item, balance: Math.max(item.balance - amount, 0), source: `Refunded by ${method}`, updatedAt: formatDay(businessToday()) } : item));
    if (sessionMode === 'shererp' && credit.customerId) {
      void refundSherErpCustomerAdvance({
        customerId: credit.customerId,
        amount,
        method,
        account: account.trim() || undefined,
        ...(method !== 'Cash' && accountId ? { bankAccountId: accountId } : {}),
        ...(payments && payments.length > 0 ? { payments } : {}),
        date: new Date().toISOString().slice(0, 10),
        note: `Advance refund via ${payments && payments.length > 1 ? 'Multiple' : method}`,
      }).then((res) => {
        if (res.ok) void invalidateSherErpDomains(['bank', 'cash', 'sales', 'parties', 'dashboard']);
      });
    }
    toast.success(sl('Customer credit refunded'), { description: `${credit.customer} · ${taka(amount)}${account.trim() ? ` · ${account.trim()}` : ''}` });
  };

  const completeReturn = (confirmed = false) => {
    if (!returnInvoiceIds.length) {
      toast.error(sl('Select invoice items and enter return quantity'));
      return;
    }
    if(includesBundleReturn){
      // Historical component stock/serial, refund and ledger reversal require authenticated
      // backend posting. A preview must never enter the ordinary local-state return mutator.
      setBundleReturnPreviewOpen(true);
      return;
    }
    if (returnIssues.length || getSalesPreviewSnapshot().returns!==returns) {
      toast.error(sl('Check return quantities and serial numbers'), { description: text('Review remaining quantities and original serials. Historical refund allocation must be available.','অবশিষ্ট পরিমাণ ও আগের সিরিয়াল যাচাই করুন। আগের ফেরত মূল্যের তথ্য থাকতে হবে।') });
      return;
    }
    if(returnAmount<=0||!Number.isFinite(returnAmount)){toast.error(sl('Select invoice items and enter return quantity'));return;}
    const effectiveReturnAmount = returnSettlementPreview.netReturnAmount;
    const selected = selectedReturnInvoices;
    if (!confirmed) {
      const cautions: string[] = [];
      for (const inv of selected) {
        if (inv.total > 0 && inv.due >= inv.total) {
          cautions.push(text(
            `Invoice ${inv.invoice} has full due (${taka(inv.due)}). Do you want to continue return?`,
            `বিল ${inv.invoice} সম্পূর্ণ বাকি আছে (${taka(inv.due)})। আপনি কি ফেরত চালিয়ে যেতে চান?`,
          ));
        } else if (inv.due > 0 && inv.paid > 0) {
          cautions.push(text(
            `Invoice ${inv.invoice} has partial due (${taka(inv.due)} due, ${taka(inv.paid)} paid). Do you want to continue return?`,
            `বিল ${inv.invoice} আংশিক বাকি আছে (${taka(inv.due)} বাকি, ${taka(inv.paid)} পরিশোধ)। আপনি কি ফেরত চালিয়ে যেতে চান?`,
          ));
        }
        if ((inv.payments?.length ?? 0) > 1) {
          cautions.push(text(
            `Invoice ${inv.invoice} used split payments (${inv.payments!.length} methods). Confirm refund allocation before continuing.`,
            `বিল ${inv.invoice}-এ একাধিক পেমেন্ট পদ্ধতি ব্যবহার হয়েছে। এগিয়ে যাওয়ার আগে ফেরতের হিসাব নিশ্চিত করুন।`,
          ));
        }
      }
      if (cautions.length > 0) {
        setReturnCautions(cautions);
        return;
      }
    }
    setReturnCautions(null);
    const customerId=selected.find(invoice=>invoice.partyId)?.partyId;
    const newReturn: SalesReturn = {
      id: `RTN-${String(15 + returns.length - seedReturns.length).padStart(6, '0')}`,
      date: formatDay(businessToday()),
      customer: returnCustomer,
      ...(customerId?{customerId}:{}),
      lineReturns:ordinaryReturnPlans.filter(plan=>plan.quantity>0).map(({invoiceId,lineId,quantity,amount,serials})=>({invoiceId,lineId,quantity,amount,serials})),
      invoices: selected.map((invoice) => invoice.invoice),
      items: selectedReturnLines
        .filter(({ line }) => (parseFloat(returnQty[line.id] ?? '') || 0) > 0)
        .map(({ line }) => {
          const reason = returnReason[line.id] ?? 'Customer return';
          const damagedTag = returnDamaged[line.id] ? ' · Damaged/No-restock' : '';
          const serial = (returnSerials[line.id] ?? '').trim();
          return `${line.name} · ${returnQty[line.id]} ${line.unit} · ${reason}${damagedTag}${serial ? ` · SN ${serial}` : ''}`;
        })
        .join(', '),
      amount: effectiveReturnAmount,
      settlement: returnSettlement,
      ...(returnSettlement === 'Cash refund' ? {
        refundMethod: returnRefundMethod,
        ...(returnRefundAccount.trim() ? { refundAccount: returnRefundAccount.trim() } : {}),
        ...(returnRefundAccountId ? { refundAccountId: returnRefundAccountId } : {}),
      } : {})
    };
    if (liveMode) {
      const returnLegs = returnSettlement === 'Cash refund'
        ? returnRefundSplits
            .map((r) => ({
              method: r.method,
              amount:
                r.amount.trim() === '' && returnRefundSplits.length === 1
                  ? effectiveReturnAmount
                  : Number(r.amount) || 0,
              bankAccountId: r.method === 'Cash' ? undefined : r.accountId || undefined,
              account: moneySnap.accounts.find((a) => a.id === r.accountId)?.name || undefined,
            }))
            .filter((r) => r.amount > 0)
        : undefined;
      void persistSherErpSalesReturn({
        invoiceId: selected[0]?.invoice,
        invoices: selected.map((inv) => inv.invoice),
        customerId,
        date: businessToday(),
        settlementMode: returnSettlement === 'Adjust due' ? 'due_first' : 'standard',
        refundMethod: returnSettlement === 'Cash refund' ? returnRefundMethod : returnSettlement,
        bankAccountId: returnSettlement === 'Cash refund' && returnRefundMethod !== 'Cash' ? returnRefundAccountId : undefined,
        items: ordinaryReturnPlans
          .filter((plan) => plan.quantity > 0)
          .map((plan) => ({
            invoiceId: plan.invoiceId,
            lineId: plan.lineId,
            quantity: plan.quantity,
            amount: plan.amount,
            serials: plan.serials,
          })),
        payments: returnLegs,
        isFullReturn: selectedReturnIsFull,
        skipDeliveryDeduction,
      }).then((res) => {
        if (!res.ok) {
          toast.error(res.message || text('Could not save sales return on server.', 'সার্ভারে বিক্রি ফেরত সংরক্ষণ করা যায়নি।'));
          return;
        }
        withSuppressedLiveWriteHooks(() => setReturns((items) => [newReturn, ...items]));
        toast.success(sl('Sales return recorded'), { description: `${newReturn.id} · ${taka(effectiveReturnAmount)}` });
      });
    } else {
      setReturns((items) => [newReturn, ...items]);
    }

    const dueAdjustments = new Map<string, number>();
    let remainingAdjustment = returnSettlement === 'Adjust due' ? effectiveReturnAmount : 0;
    if (returnSettlement === 'Adjust due') {
      for (const invoice of selectedReturnInvoices) {
        if (remainingAdjustment <= 0) break;
        const applied = Math.min(invoice.due, remainingAdjustment);
        if (applied > 0) dueAdjustments.set(invoice.id, applied);
        remainingAdjustment -= applied;
      }
    }

    const creditFromReturn = returnSettlement === 'Customer credit'
      ? effectiveReturnAmount
      : returnSettlement === 'Adjust due'
        ? Math.max(effectiveReturnAmount - selectedReturnDue, 0)
        : 0;

    if (creditFromReturn > 0) {
      setCredits((items) => {
        const existing = items.find((credit) => credit.customer === returnCustomer);
        if (existing) return items.map((credit) => credit.id === existing.id ? { ...credit, balance: credit.balance + creditFromReturn, source: newReturn.id, updatedAt: newReturn.date } : credit);
        return [{ id: `CR-${String(32 + items.length - seedCredits.length).padStart(6, '0')}`, ...(customerId?{customerId}:{}), customer: returnCustomer, balance: creditFromReturn, source: newReturn.id, updatedAt: newReturn.date }, ...items];
      });
    }

    setInvoices((items) => items.map((invoice) => {
      if (!returnInvoiceIds.includes(invoice.id)) return invoice;
      const fullReturn = invoice.lines.every(line=>!isBundleReturnLine(line)&&
        (ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.remaining??0)-(Number(returnQty[line.id]??0))<=0);
      const applied = dueAdjustments.get(invoice.id) ?? 0;
      const due = Math.max(invoice.due - applied, 0);
      const total = applied > 0 ? Math.max(invoice.total - applied, invoice.paid) : invoice.total;
      return { ...invoice, total, due, status: fullReturn ? 'Returned' : 'Part returned' };
    }));
    setReturnInvoiceIds([]);
    setReturnQty({}); setReturnUnitQuantities({});
    setReturnReason({});
    setReturnDamaged({});
    setSkipDeliveryDeduction(false);
    setReturnSerials({});
    setReturnRefundMethod('Cash');
    setReturnRefundAccount('');
    setReturnRefundAccountId(CASH_DRAWER_ID);
    if (liveMode) void invalidateSherErpDomains(['bank', 'cash', 'sales', 'parties', 'dashboard']);
    chooseTab('returns');
    toast.success(liveMode ? text('Return saved','ফেরত সংরক্ষিত হয়েছে') : text('Return recorded','ফেরত রাখা হয়েছে'), { description: `${taka(effectiveReturnAmount)} · ${returnSettlement}` });
  };

  const renderReturnActions = (item: SalesReturn) => (
<FloatingPanel
                      label={`${sl('Actions for')} ${item.id}`}
                      width={210}
                      trigger={({ toggle, open }) => (
                        <ActionMenuTrigger
                          label={`${sl('Actions for')} ${item.id}`}
                          expanded={open}
                          onClick={(event) => { event.stopPropagation(); toggle(); }}
                          className="border border-border bg-card lg:border-transparent"
                        />
                      )}>
                      {(close) => (
                        <ActionMenuList>
                          <ActionMenuItem icon={FileText} onClick={() => { close(); setReturnDetail(item); }}>{sl('View return')}</ActionMenuItem>
                          <ActionMenuItem icon={Printer} onClick={() => { close(); printReturn(item, language, 'A4', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts)); }}>{sl('Print')} (A4)</ActionMenuItem>
                          <ActionMenuItem icon={Printer} onClick={() => { close(); printReturn(item, language, '80 mm', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts)); }}>{sl('Print')} (80mm)</ActionMenuItem>
                          <ActionMenuItem icon={Printer} onClick={() => { close(); printReturn(item, language, '58 mm', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts)); }}>{sl('Print')} (58mm)</ActionMenuItem>
                          <ActionMenuDivider />
                          <ActionMenuItem icon={BookOpen} disabled={!salesReturnCustomerId(item,invoices,availableParties())}
                            title={!salesReturnCustomerId(item,invoices,availableParties())?text('No linked customer account','ক্রেতার কোনো যুক্ত হিসাব নেই'):undefined}
                            onClick={() => { close(); const id=salesReturnCustomerId(item,invoices,availableParties()); if(id)navigate(`/app/parties?id=${encodeURIComponent(id)}&role=Customer`); }}>{sl('Customer ledger')}</ActionMenuItem>
                          <ActionMenuItem icon={CornerUpLeft} onClick={() => {
                            close();setReturnCustomer(item.customer);setReturnInvoiceIds([]);
                            setReturnQty({});setReturnUnitQuantities({});setReturnReason({});setReturnDamaged({});setSkipDeliveryDeduction(false);setReturnSerials({});
                            chooseTab('return');
                          }}>{sl('Start another return')}</ActionMenuItem>
                          <ActionMenuDivider />
                          <ActionMenuItem icon={Trash2} tone="destructive" onClick={() => { close(); setDeleteReturnReason(''); setDeleteReturnTarget(item); }}>
                            {text('Delete / reverse return', 'ফেরত বাতিল / মুছুন')}
                          </ActionMenuItem>
                        </ActionMenuList>
                      )}
                    </FloatingPanel>
  );

  const renderCreditActions = (credit: CustomerCredit) => (
<FloatingPanel
                        label={`${sl('Credit actions for')} ${credit.customer}`}
                        width={220}
                        trigger={({ toggle, open }) => (
                          <ActionMenuTrigger
                            label={`${sl('Actions for')} ${credit.customer} ${sl('Customer credit')}`}
                            expanded={open}
                            onClick={(event) => { event.stopPropagation(); toggle(); }}
                            className="border border-border bg-card lg:border-transparent"
                          />
                        )}>
                        {(close) => (
                          <ActionMenuList>
                            <ActionMenuItem icon={FileText} disabled={credit.balance <= 0}
                              onClick={() => { close(); setCreditAction({ credit, mode: 'apply' }); }}>{sl('Apply to invoice')}</ActionMenuItem>
                            <ActionMenuItem icon={Banknote} disabled={credit.balance <= 0}
                              onClick={() => { close(); setCreditAction({ credit, mode: 'refund' }); }}>{sl('Refund credit')}</ActionMenuItem>
                            <ActionMenuDivider />
                            <ActionMenuItem icon={BookOpen} onClick={() => { close(); navigate(credit.customerId ? `/app/parties?id=${credit.customerId}` : '/app/parties'); }}>{sl('Customer ledger')}</ActionMenuItem>
                            {!liveMode && <SourceDeleteAction kind="projection"/>}
                          </ActionMenuList>
                        )}
                      </FloatingPanel>
  );

  const invoiceSearch = (<div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute z-10 left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="pl-8"
                  placeholder={text("Search invoice, customer, phone, product, courier or memo","বিল, ক্রেতা, ফোন, পণ্য, কুরিয়ার বা মেমো খুঁজুন")}
                  aria-label={sl("Search sales")}
                />
              </div>);
  const resetInvoiceFilters = () => {
    setQuery('');
    setCustomerFilter('All customers');
    setStatus('All status');
    setMethod('All payments');
  };
  const invoiceFilters = (<>
    <FormSelect
      className="min-w-0 w-full lg:w-44"
      value={customerFilter}
      onChange={(event) => setCustomerFilter(event.target.value)}
      options={[{value:'All customers',label:text('All customers','সব ক্রেতা')},...customerNames]}
    />
    <FormSelect
      className="min-w-0 w-full lg:w-40"
      value={method}
      onChange={(event) => setMethod(event.target.value)}
      options={[{value:'All payments',label:text('All payments','সব মাধ্যম')},...paymentMethods.map(m=>({value:m,label:text(m,m==='Cash'?'ক্যাশ':m==='Bank'?'ব্যাংক':m==='Card'?'কার্ড':m)}))]}
    />
    <div data-sales-status-reset="" className="flex min-w-0 w-full items-center gap-2 min-[360px]:col-span-2 md:col-span-1 lg:w-auto">
      <FormSelect
        className="min-w-0 flex-1 lg:w-36"
        value={status}
        onChange={(event) => setStatus(event.target.value)}
        options={['All status', 'Paid', 'Partial', 'Due', 'Part returned', 'Returned'].map(v=>({value:v,label:text(v,v==='All status'?'সব অবস্থা':v==='Paid'?'পরিশোধ':v==='Partial'?'আংশিক':v==='Due'?'বাকি':v==='Part returned'?'আংশিক ফেরত':'ফেরত')}))}
      />
      <Button type="button" variant="outline" size="icon" className="size-9 shrink-0 rounded-md text-ink-500"
        aria-label={text('Reset sales filters', 'বিক্রির ফিল্টার মুছুন')}
        title={text('Reset all sales filters', 'বিক্রির সব ফিল্টার মুছুন')}
        onClick={resetInvoiceFilters}>
        <RotateCcw className="size-4" aria-hidden="true" />
      </Button>
    </div>
  </>);
  const exportSales = () => downloadReport('hisabiq-sales.csv', ['Invoice','Date','Customer','Phone','Items','Total','Paid','Due','Payment','Status'], filtered.map(invoice => [invoice.invoice,invoice.date,invoice.party,invoice.phone ?? '',invoice.lines.map(line => line.name+' · '+invoiceQty(line)).join('; '),invoice.total,invoice.paid,invoice.due,invoice.payments.map(p => p.method).join(' + ') || invoice.method,invoice.status]));

  const tabs: Array<[Tab, string, string]> = [
    ['sales', text('Sales','বিক্রির তালিকা'), text('Invoice list & management','বিলের তালিকা ও হিসাব')],
    ['return', text('Sales return','বিক্রি ফেরত'), text('Batch return across customer invoices','একসঙ্গে একাধিক বিলের পণ্য ফেরত')],
    ['returns', text('Return history','ফেরতের ইতিহাস'), text('Completed sales returns','আগের ফেরতগুলো')],
    ['credits', text('Customer credit','ক্রেতার অগ্রিম'), text('Payments, settlements and refunds','জমা, হিসাব মেলানো ও ফেরত')],
    ...(showInstallmentsTab
      ? ([['installments', text('Installments','কিস্তি'), text('Installment agreements & collections','কিস্তির চুক্তি ও আদায়')]] as Array<[Tab, string, string]>)
      : []),
    ['drafts', text('Drafts & templates','খসড়া ও নমুনা'), text('Continue or reuse sales','আগের খসড়া থেকে বিক্রি করুন')]
  ];

  return (
    <div className="sales-mobile-page mx-auto max-w-[1440px] space-y-4">
      <div className="sales-mobile-header"><PageHeader
        title="Sales"
        titleBn="বিক্রয়"
        description="Manage invoices, collect due payments, handle returns, drafts and reusable sale templates."
        descriptionBn="বিক্রির বিল, বাকি টাকা ও ফেরত পণ্য দেখুন।"
        actions={
          <>
            {isMobile ? <SalesMobileMore outlined label={text('Sales actions','বিক্রির অন্যান্য কাজ')}>{close => <ActionMenuItem icon={BookOpen} onClick={() => { close(); navigate('/app/parties'); }}>{text('Customer ledger','ক্রেতার খাতা')}</ActionMenuItem>}</SalesMobileMore> : (<Button variant="outline" size="sm" onClick={() => navigate('/app/parties')}>
              <BookOpen className="size-4" /> {text('Customer ledger','ক্রেতার খাতা')}
            </Button>)}
            <Button size="sm" data-sales-header-new="" onClick={() => navigate('/app/pos')}>
              <Plus className="size-4" /> {text('New sale','নতুন বিক্রি')}
            </Button>
          </>
        }
      /></div>

      {isMobile ? <SalesMobileSummary items={summary.map(item => ({ label: item.label, value: item.value, helper: item.sub, tone: item.tone }))} /> : (<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {summary.map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-[12.5px] text-ink-500">{item.label}</p>
            <p className={`mt-0.5 text-lg font-semibold ${item.tone ?? 'text-ink'}`}>{item.value}</p>
            <p className="font-bn text-[11px] text-ink-400">{item.sub}</p>
          </div>
        ))}
      </div>)}

      <div className="rounded-xl border border-border bg-card shadow-card">
        <MotionTabList className="flex flex-nowrap gap-1 overflow-x-auto border-b border-border px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
          {tabs.map(([id, label, helper]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => chooseTab(id)}
              title={helper}
              className={`flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-[13px] font-medium ${tab === id ? 'text-ink' : 'text-ink-500 hover:text-ink'}`}>
              {label}
              {id === 'sales' && <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{invoices.length}</span>}
              {id === 'returns' && <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{returns.length}</span>}
              {id === 'credits' && <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{credits.filter((credit) => credit.balance > 0).length}</span>}
              {id === 'installments' && <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{installmentAgreements.length}</span>}
              {id === 'drafts' && <span className="rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500">{drafts.length + templates.length}</span>}
            <MotionTabIndicator active={tab === id} /></button>
          ))}
        </MotionTabList>

        {tab === 'sales' && (
          <>
            {isMobile ? <SalesMobileToolbar search={invoiceSearch} filters={invoiceFilters}
              activeCount={Number(customerFilter !== 'All customers') + Number(status !== 'All status') + Number(method !== 'All payments')}
              onClear={resetInvoiceFilters} compactDaybook
              result={text(`Showing ${filtered.length} of ${invoices.length} invoices`, `মোট ${invoices.length}টি বিলের মধ্যে ${filtered.length}টি দেখাচ্ছে`)}
              actions={close => <><SalesColumnPicker inline visible={visibleSalesColumns} onToggle={toggleSalesColumn} /><Button variant="outline" size="sm" onClick={() => { close(); exportSales(); }}><ArrowDownToLine className="size-4" />{text('Export','ডাউনলোড')}</Button></>} /> : (<SalesWideToolbar compactDaybook search={invoiceSearch} filters={invoiceFilters}
              activeCount={Number(customerFilter !== 'All customers') + Number(status !== 'All status') + Number(method !== 'All payments')}
              actions={<>
              <SalesColumnPicker visible={visibleSalesColumns} onToggle={toggleSalesColumn} />
              <Button variant="outline" size="sm" onClick={() => downloadReport('hisabiq-sales.csv', ['Invoice','Date','Customer','Phone','Items','Total','Paid','Due','Payment','Status'], filtered.map(invoice => [invoice.invoice,invoice.date,invoice.party,invoice.phone ?? '',invoice.lines.map(line => line.name+' · '+invoiceQty(line)).join('; '),invoice.total,invoice.paid,invoice.due,invoice.payments.map(p => p.method).join(' + ') || invoice.method,invoice.status]))}>
                <ArrowDownToLine className="size-4" /> {text('Export','ডাউনলোড')}
              </Button></>} />)}

            {isMobile ? <div aria-label={text('Sales invoices','বিক্রির বিল')} className="sales-mobile-record-list">
              {filtered.map(invoice => <SalesMobileRecord key={invoice.id} flashed={isFlashed(invoice.id)} actionsInFooter reference={visibleSalesColumns.invoice ? invoice.invoice : ''} name={visibleSalesColumns.customer ? invoice.party : ''} date={visibleSalesColumns.invoice ? invoice.date : undefined}
                status={visibleSalesColumns.status && <PaymentStatus invoice={invoice} />} onOpen={() => setDetail(invoice)}
                onNameOpen={invoice.partyId && visibleSalesColumns.customer ? () => navigate(`/app/parties?id=${invoice.partyId}`) : undefined}
                amount={visibleSalesColumns.total && <>{text('Total','মোট')} <strong className="text-ink">{taka(invoice.total)}</strong></>}
                balance={visibleSalesColumns.due && <>{text('Due','বাকি')} <strong className={invoice.due > 0 ? 'text-danger' : 'text-ink-500'}>{taka(invoice.due)}</strong></>}
                details={<>
                  {visibleSalesColumns.customer && <p>{sl('Customer')}: {invoice.party} · {invoice.phone ?? text('No phone','ফোন নেই')}</p>}
                  {visibleSalesColumns.items && <p>{sl('Items')}: {invoice.lines.map(line => line.name).join(', ')} · {invoice.items}</p>}
                  {canViewProfit && visibleSalesColumns.profit && <p>{text('Profit','লাভ')}: {!invoiceCostKnown(invoice) ? text('Cost pending','কেনা দাম বাকি') : <>{invoiceProfit(invoice)<0?'−':''}{taka(Math.abs(invoiceProfit(invoice)),Math.abs(invoiceProfit(invoice))%1?2:0)}</>}</p>}
                  {visibleSalesColumns.paid && <p>{text('Paid','জমা')}: {taka(invoice.paid)}</p>}
                  {visibleSalesColumns.payment && <p>{text('Payment','মাধ্যম')}: {invoice.payments.length > 1 ? text('Multiple','একাধিক মাধ্যম') : text(invoice.method,invoice.method==='Cash'?'ক্যাশ':invoice.method==='Bank'?'ব্যাংক':invoice.method)}</p>}
                  {visibleSalesColumns.invoice && <p>{text('Date','তারিখ')}: {invoice.date} · {invoice.time}</p>}
                </>}
                actions={<InvoiceActions invoice={invoice} onView={() => setDetail(invoice)} onPayment={() => setPaymentTarget(invoice)} onReturn={() => openReturn(invoice)} onVoid={canVoidLiveSale ? () => { setVoidReason(''); setVoidTarget(invoice); } : undefined} />} />)}
            </div> : (<Table scrollRegionLabel={text('Sales invoice table','বিক্রির বিলের তালিকা')}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {visibleSalesColumns.invoice && <TableHead className="h-9 pl-4 text-xs">{text('Invoice','বিল')}</TableHead>}
                  {visibleSalesColumns.customer && <TableHead className="h-9 text-xs">{sl('Customer')}</TableHead>}
                  {visibleSalesColumns.items && <TableHead className="h-9 text-xs">{sl('Items')}</TableHead>}
                  {visibleSalesColumns.total && <TableHead className="h-9 text-right text-xs">{text('Total','মোট')}</TableHead>}
                  {canViewProfit && visibleSalesColumns.profit && <TableHead className="h-9 text-right text-xs" title={sl("Invoice total minus cost of goods sold")}>{text('Profit','লাভ')}</TableHead>}
                  {visibleSalesColumns.paid && <TableHead className="h-9 text-right text-xs">{text('Paid','জমা')}</TableHead>}
                  {visibleSalesColumns.due && <TableHead className="h-9 text-right text-xs">{text('Due','বাকি')}</TableHead>}
                  {visibleSalesColumns.payment && <TableHead className="h-9 text-xs">{text('Payment','মাধ্যম')}</TableHead>}
                  {visibleSalesColumns.status && <TableHead className="h-9 text-xs">{sl('Status')}</TableHead>}
                  <TableHead className="sticky right-0 z-10 h-9 w-14 min-w-14 bg-card pr-4 text-right text-xs">{sl('Action')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((invoice) => (
                  <TableRow key={invoice.id} {...rowProps(invoice.id)} className="cursor-pointer text-[13px]" onClick={() => setDetail(invoice)}>
                    {visibleSalesColumns.invoice && <TableCell className="py-2 pl-4">
                      <span className="font-medium text-ink">{invoice.invoice}</span>
                      <span data-table-helper="" className="block text-[11px] text-ink-400">{invoice.date} · {invoice.time}</span>
                    </TableCell>}
                    {visibleSalesColumns.customer && <TableCell className="py-2">
                      {invoice.partyId ? (
                        <button
                          type="button"
                          data-compact-control
                          onClick={(event) => { event.stopPropagation(); navigate(`/app/parties?id=${invoice.partyId}`); }}
                          className="inline p-0 align-baseline font-medium leading-5 text-teal-700 hover:underline">
                          {invoice.party}
                        </button>
                      ) : <p className="font-medium text-ink">{invoice.party}</p>}
                      <p data-table-helper="" className="text-[11px] text-ink-400">{invoice.phone ?? text('No phone','ফোন নেই')}</p>
                    </TableCell>}
                    {visibleSalesColumns.items && <TableCell className="max-w-[270px] py-2 text-ink-600">
                      <span className="block truncate">{invoice.lines.map((line) => line.name).join(', ')}</span>
                      <span data-table-helper="" className="text-[11px] text-ink-400">{text(`${invoice.items} line${invoice.items === 1 ? '' : 's'}`,`${invoice.items}টি পণ্য`)}</span>
                    </TableCell>}
                    {visibleSalesColumns.total && <TableCell className="py-2 text-right font-medium">{taka(invoice.total)}</TableCell>}
                    {canViewProfit && visibleSalesColumns.profit && <TableCell className={`py-2 text-right font-medium ${!invoiceCostKnown(invoice)?'text-warning':invoiceProfit(invoice)<0?'text-danger':'text-success'}`}>
                      {!invoiceCostKnown(invoice)?text('Cost pending','কেনা দাম বাকি'):
                        <>{invoiceProfit(invoice)<0?'−':''}{taka(Math.abs(invoiceProfit(invoice)),Math.abs(invoiceProfit(invoice))%1?2:0)}</>}
                    </TableCell>}
                    {visibleSalesColumns.paid && <TableCell className="py-2 text-right text-ink-600">{taka(invoice.paid)}</TableCell>}
                    {visibleSalesColumns.due && <TableCell className={`py-2 text-right ${invoice.due > 0 ? 'font-medium text-danger' : 'text-helper'}`}>{invoice.due > 0 ? taka(invoice.due) : '—'}</TableCell>}
                    {visibleSalesColumns.payment && <TableCell className="py-2 text-ink-600">{invoice.payments.length > 1 ? text('Multiple','একাধিক মাধ্যম') : text(invoice.method,invoice.method==='Cash'?'ক্যাশ':invoice.method==='Bank'?'ব্যাংক':invoice.method)}</TableCell>}
                    {visibleSalesColumns.status && <TableCell className="py-2"><PaymentStatus invoice={invoice} /></TableCell>}
                    <TableCell className="sticky right-0 z-10 w-14 min-w-14 bg-card py-2 pr-4 text-right">
                      <InvoiceActions
                        invoice={invoice}
                        onView={() => setDetail(invoice)}
                        onPayment={() => setPaymentTarget(invoice)}
                        onReturn={() => openReturn(invoice)}
                        onVoid={canVoidLiveSale ? () => { setVoidReason(''); setVoidTarget(invoice); } : undefined}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>)}

            {filtered.length === 0 && (
              <FeedbackState
                compact
                kind={invoices.length === 0 ? 'empty' : 'no-results'}
                title={invoices.length === 0 ? text('No sales yet', 'এখনো কোনো বিক্রি নেই') : text('No sales match', 'কোনো বিক্রি মেলেনি')}
                titleBn={invoices.length === 0 ? 'নতুন বিক্রি সম্পন্ন করলে সব বিল এখানে দেখাবে।' : 'অন্য বিল, নাম, ফোন বা ফিল্টার দিয়ে খুঁজুন।'}
                action={invoices.length === 0
                  ? { label: text('New sale', 'নতুন বিক্রি'), onClick: () => navigate('/app/pos') }
                  : { label: text('Clear filters', 'ফিল্টার মুছুন'), onClick: resetInvoiceFilters }}
              />
            )}

            <div className="sales-mobile-invoice-footer flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-ink-500">
              <span>{text(`Showing ${filtered.length} of ${invoices.length} invoices`,`মোট ${invoices.length}টি বিলের মধ্যে ${filtered.length}টি দেখাচ্ছে`)}</span>
              <span>{text('Click a row to view invoice details','বিস্তারিত দেখতে বিলের লাইনে চাপুন')}</span>
            </div>
          </>
        )}

        {tab === 'return' && (
          <div className="sales-mobile-return-workspace grid min-w-0 grid-cols-1 gap-4 p-4 xl:grid-cols-[340px_minmax(0,1fr)]">
            <SalesMobileDisclosure title={`${returnCustomer} · ${text('Selected invoices','বাছাই করা বিল')}: ${returnInvoiceIds.length}`}><div className="min-w-0 space-y-3">
              <div className="rounded-xl border border-border bg-ink-50/50 p-4">
                <div className="mb-3 flex items-start gap-2">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                    <UserRound className="size-4" />
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-ink">{text('Choose customer','ক্রেতা বাছুন')}</p>
                    <p className="text-xs text-ink-500">{text('Select a customer to load invoices that can be returned together.','ক্রেতা বাছলে ফেরতযোগ্য বিলগুলো দেখা যাবে।')}</p>
                  </div>
                </div>
                <FormSelect
                  className="mt-3"
                  value={returnCustomer}
                  onChange={(event) => {
                    setReturnCustomer(event.target.value);
                    setReturnInvoiceIds([]);
                    setReturnQty({}); setReturnUnitQuantities({});
                    setReturnReason({});
                    setReturnDamaged({});
                    setSkipDeliveryDeduction(false);
                    setReturnSerials({});
                  }}
                  options={customerNames}
                />
              </div>

              <div className="rounded-xl border border-border bg-card">
                <div className="border-b border-border p-3">
                  <p className="text-[13px] font-medium text-ink">{sl('Select invoices')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· ইনভয়েস বাছুন</span>}</p>
                  <p className="mt-0.5 text-[11px] text-ink-500">{sl("Choose one or more invoices for a batch return.")}</p>
                </div>
                <div className="divide-y divide-border">
                  {customerInvoices.map((invoice) => (
                    <label key={invoice.id} className="flex cursor-pointer items-center gap-3 p-3 hover:bg-ink-50">
                      <input
                        type="checkbox"
                        checked={returnInvoiceIds.includes(invoice.id)}
                        onChange={(event) => {
                          setReturnInvoiceIds((ids) => event.target.checked ? [...ids, invoice.id] : ids.filter((id) => id !== invoice.id));
                          setReturnQty({}); setReturnUnitQuantities({});
                          setReturnReason({});
                          setReturnDamaged({});
                          setSkipDeliveryDeduction(false);
                          setReturnSerials({});
                        }}
                        className="size-4 rounded border-ink-300 text-teal-600 focus:ring-teal-500"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-medium text-ink">{invoice.invoice}</span>
                        <span className="block text-[11px] text-ink-400">{invoice.date} · {invoice.items} lines · {taka(invoice.total)}</span>
                      </span>
                      <PaymentStatus invoice={invoice} />
                    </label>
                  ))}
                </div>
              </div>
            </div></SalesMobileDisclosure>

            <div className="sales-mobile-return-lines min-w-0 rounded-xl border border-border bg-card">
              <div className="border-b border-border p-3">
                <p className="text-[13px] font-medium text-ink">{sl('Return items')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· ফেরত পণ্য</span>}</p>
                <p className="mt-0.5 text-[11px] text-ink-500">{sl("Enter quantity against any item from the selected invoices.")}</p>
              </div>

              {selectedReturnLines.length ? (
                <>
                  <Table className="sales-mobile-return-table">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="h-9 pl-3 text-xs">{sl('Invoice / item')}</TableHead>
                        <TableHead className="h-9 text-xs">{sl('Sold')}</TableHead>
                        <TableHead className="h-9 w-36 text-xs">{sl('Return qty')}</TableHead>
                        <TableHead className="h-9 pr-3 text-right text-xs">{sl('Refund')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {selectedReturnLines.map(({ invoice, line }) => {
                        const qty = parseFloat(returnQty[line.id] ?? '') || 0;
                        const unitSnapshot = line.unitSnapshot;
                        return (
                          <TableRow key={line.id} className="text-[12.5px]">
                            <TableCell className="py-2 pl-3">
                              <p className="font-medium text-ink">{line.name}</p>
                              <p data-table-helper="" className="text-[11px] text-ink-400">{invoice.invoice}</p>
                              {isBundleReturnLine(line)&&!line.bundleSnapshot&&<p data-table-helper="" role="alert" className="mt-1 text-[10.5px] text-danger">{text('Original package snapshot missing — cannot post return','আগের প্যাকেজের তথ্য নেই — ফেরত জমা হবে না')}</p>}
                              {line.bundleSnapshot&&<p data-table-helper="" className="mt-1 text-[10.5px] font-medium text-teal-700">{text('Whole package only · historical recipe v','শুধু সম্পূর্ণ প্যাকেজ · আগের সংস্করণ ')}{line.bundleSnapshot.bundleRevision}</p>}
                              {qty > 0 && (
                                <div className="mt-2 max-w-[260px] space-y-1.5">
                                  <FormSelect
                                    aria-label={`${text('Return reason','ফেরতের কারণ')} · ${line.name}`}
                                    value={returnReason[line.id] ?? 'Customer return'}
                                    onChange={(event) => {
                                      const nextReason = event.target.value;
                                      setReturnReason((value) => ({ ...value, [line.id]: nextReason }));
                                      if (nextReason === 'Damaged') setReturnDamaged((prev) => ({ ...prev, [line.id]: true }));
                                    }}
                                    options={salesOptions(language,['Customer return', 'Damaged', 'Wrong item', 'Warranty claim'])}
                                  />
                                  {!isBundleReturnLine(line) && (
                                    <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-ink-600">
                                      <input
                                        type="checkbox"
                                        data-testid="sales-return-damaged-checkbox"
                                        checked={Boolean(returnDamaged[line.id])}
                                        onChange={(event) => {
                                          const checked = event.target.checked;
                                          setReturnDamaged((prev) => ({ ...prev, [line.id]: checked }));
                                          if (checked) setReturnReason((prev) => ({ ...prev, [line.id]: 'Damaged' }));
                                        }}
                                        className="size-3.5 rounded border-ink-300 text-teal-600 focus:ring-teal-500"
                                      />
                                      <span>{text('Damaged / do not restock', 'নষ্ট পণ্য / স্টকে ফেরত নয়')}</span>
                                    </label>
                                  )}
                                  {line.bundleSnapshot&&<div className="space-y-2 rounded-lg border border-border p-2" data-testid="bundle-return-components">
                                    <p data-table-helper="" className="text-[11px] font-semibold">{text('Original included products · choose condition','আগের প্যাকেজের পণ্য · অবস্থা বাছুন')}</p>
                                    {line.bundleSnapshot.components.map(part=>{
                                      const saved=bundleReturnChoices[line.id]?.[part.productId];
                                      return <div key={part.productId} className="space-y-1 rounded-md bg-ink-50 p-2">
                                        <p data-table-helper="" className="text-[11px] font-medium">{part.name} · {Number((part.baseQtyPerSet*qty).toFixed(6))} {part.unit}</p>
                                        <label className="block text-[10px] text-ink-500"><span data-table-helper="">{text('Condition / stock treatment','অবস্থা / স্টক')}</span>
                                          <FormSelect aria-label={`Disposition for ${part.name}`} className="mt-1" value={saved?.disposition??''}
                                            onChange={event=>setBundleReturnChoices(current=>({
                                              ...current,[line.id]:{...current[line.id],[part.productId]:{
                                                disposition:event.target.value as BundleReturnSelection['disposition'],
                                                serials:current[line.id]?.[part.productId]?.serials??[]
                                              }}
                                            }))}
                                            options={[{value:'',label:text('Choose treatment','বাছুন')},
                                              {value:'Restock',label:text('Restock — inspection required','স্টকে ফেরত — যাচাই করতে হবে')},
                                              {value:'Do not restock',label:text('Do not restock — damaged/consumed','স্টকে নয় — নষ্ট/ব্যবহৃত')}]}/>
                                        </label>
                                        {Boolean(part.serials?.length)&&<>
                                          <label className="block text-[10px] text-ink-500"><span data-table-helper="">{text('Returned component serials, comma-separated','ফেরত সিরিয়াল, কমা দিয়ে লিখুন')}</span>
                                            <Input aria-label={`Returned serials for ${part.name}`} className="mt-1 h-9" value={(saved?.serials??[]).join(', ')}
                                              onChange={event=>setBundleReturnChoices(current=>({
                                                ...current,[line.id]:{...current[line.id],[part.productId]:{
                                                  disposition:current[line.id]?.[part.productId]?.disposition??'Do not restock',
                                                  serials:event.target.value.split(',').map(v=>v.trim()).filter(Boolean)
                                                }}
                                              }))}/>
                                          </label>
                                          <p data-table-helper="" className="text-[10px] text-ink-400">{text('Original serials','আগের সিরিয়াল')}: {part.serials?.join(', ')}</p>
                                        </>}
                                        {part.lotAllocations?.length?<p data-table-helper="" className="text-[10px] text-ink-400">{text('Original lots','আগের লট')}: {part.lotAllocations.map(l=>l.lotId).join(', ')}</p>:
                                          <p data-table-helper="" className="text-[10px] text-warning">{text('No original owned-lot evidence; do not restock','আগের লট নেই; স্টকে ফেরত নয়')}</p>}
                                      </div>;
                                    })}
                                  </div>}
                                  {line.serials?.length ? (
                                    <>
                                      <Input
                                        value={returnSerials[line.id] ?? ''}
                                        onChange={(event) => setReturnSerials((value) => ({ ...value, [line.id]: event.target.value }))}
                                        placeholder={sl("Returned serial, comma separated")}
                                        className="h-9"
                                      />
                                      <p data-table-helper="" className="text-[10.5px] text-ink-400">{sl('Sold serials:')} {line.serials.join(', ')}</p>
                                    </>
                                  ) : null}
                                  {(returnReason[line.id] ?? 'Customer return') === 'Warranty claim' && (
                                    <p data-table-helper="" className="text-[10.5px] text-teal-700">{sl("This return will be available for warranty intake.")}</p>
                                  )}
                                </div>
                              )}
                            </TableCell>
                            <TableCell data-mobile-label={sl('Sold')} className="py-2">{invoiceQty(line)}</TableCell>
                            <TableCell data-mobile-label={sl('Return qty')} className="py-2">
                              {!isBundleReturnLine(line) && unitSnapshot && Object.keys(unitSnapshot.factors).length > 1 ? (
                                <div className="min-w-[228px]" style={{minWidth:Object.keys(unitSnapshot.factors).length*76}}>
                                  <MultiUnitQuantityInput product={{unit:unitSnapshot.baseUnit}}
                                    label={`${sl('Return qty')} · ${line.name}`}
                                    unitOrder={Object.keys(unitSnapshot.factors).sort((a,b)=>unitSnapshot.factors[b]-unitSnapshot.factors[a])}
                                    quantities={returnUnitQuantities[line.id]??{[unitSnapshot.baseUnit]:returnQty[line.id]??''}}
                                    invalid={Boolean(returnQty[line.id])&&Boolean(ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.issues.length)}
                                    onChange={quantities=>{
                                      setReturnUnitQuantities(current=>({...current,[line.id]:quantities}));
                                      try {
                                        const base=unitQuantitiesBase(unitSnapshot,quantities);
                                        setReturnQty(current=>({...current,[line.id]:String(Number(base.toFixed(6)))}));
                                      } catch {
                                        // Keep the typed fields visible while the existing return validator blocks invalid totals.
                                        setReturnQty(current=>({...current,[line.id]:'invalid'}));
                                      }
                                    }}/>
                                </div>
                              ) : <div className="flex items-center gap-2">
                                <Input
                                  value={returnQty[line.id] ?? ''}
                                  onChange={(event) => {setReturnQty(value=>({...value,[line.id]:event.target.value}));
                                    if(isBundleReturnLine(line))setBundleReturnChoices(value=>({...value,[line.id]:{}}));}}
                                  inputMode={isBundleReturnLine(line)?'numeric':'decimal'}
                                  aria-label={isBundleReturnLine(line)?`Whole Sets to return for ${line.name}`:`${sl('Return qty')} · ${line.name}`}
                                  aria-invalid={!isBundleReturnLine(line)&&Boolean(returnQty[line.id])&&Boolean(ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.issues.length)}
                                  className="h-9 text-right"
                                  placeholder="0"
                                />
                                <span data-table-helper="" className="w-10 text-[11px] text-ink-400" title={line.unit}>{unitSymbol(line.unit)}</span>
                              </div>}
                              <p data-table-helper="" className={`mt-1 text-[10.5px] ${qty > returnLimit(line) ? 'font-medium text-danger' : 'text-ink-400'}`}>
                                {sl('max')} {returnLimit(line)} {unitSymbol(line.unit)}
                              </p>
                            </TableCell>
                            <TableCell data-mobile-label={sl('Refund')} className="py-2 pr-3">
                              <div className="ml-auto w-28">
                                <Input
                                  value={isBundleReturnLine(line)?String(line.price):ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.unitPrice===null?text('Source allocation needed','আগের মূল্য প্রয়োজন'):String(Number((ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.unitPrice??0).toFixed(6)))}
                                  disabled
                                  inputMode="decimal"
                                  className="h-9 text-right"
                                  aria-label={`${sl('Return price for')} ${line.name}`}
                                />
                                <p data-table-helper="" className="mt-1 text-right text-[10.5px] text-ink-400">
                                  {isBundleReturnLine(line)?
                                    (qty>0?text('Historical net refund — see preview','আগের বিক্রির মূল্য — প্রিভিউ দেখুন'):'Set'):
                                    (qty > 0 ? taka(ordinaryReturnPlans.find(plan=>plan.lineId===line.id)?.amount??0) : `/${line.unit}`)}
                                </p>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>

                  <div className="grid gap-3 border-t border-border bg-ink-50/40 p-3 sm:grid-cols-[minmax(0,1fr)_168px_auto] sm:items-end">
                    <label className="text-[12px] font-medium text-ink">
                      {sl('Settlement')}
                      <FormSelect
                        className="mt-1"
                        aria-label={sl('Settlement')}
                        value={returnSettlement}
                        disabled={includesBundleReturn}
                        onChange={(event) => setReturnSettlement(event.target.value as SalesReturn['settlement'])}
                        options={salesOptions(language,['Adjust due', 'Customer credit', 'Cash refund'])}
                      />
                      <span className="mt-1 block text-[10.5px] font-normal text-ink-400">
                        {returnSettlement === 'Adjust due'
                          ? `${sl('Selected invoice due')} ${taka(selectedReturnDue)}. ${sl('Any extra return value becomes customer credit.')}`
                          : returnSettlement === 'Customer credit'
                            ? sl('Keep the full return value on the customer account.')
                            : sl('Refund the return value from cash or another payment account.')}
                      </span>
                    </label>
                    <div className="rounded-lg bg-ink-50 px-3 py-2">
                      <p className="text-[11px] text-ink-400">{sl('Return amount')}</p>
                      <p className="text-base font-semibold text-ink">{includesBundleReturn&&selectedBundlePlans.some(p=>p.refundEstimate===null)?text('Pending historical price','আগের মূল্য যাচাই বাকি'):taka(returnSettlementPreview.netReturnAmount)}</p>
                    </div>
                    <Button data-erp-workflow-action="complete" className="h-12 whitespace-nowrap px-4 text-[14px] font-semibold" disabled={!includesBundleReturn&&returnIssues.length>0} onClick={() => completeReturn(false)}><CornerUpLeft className="size-4 shrink-0" /> {includesBundleReturn?
                      text('Preview return only','শুধু ফেরত প্রিভিউ'):sl('Complete return')}</Button>
                    {!includesBundleReturn && returnAmount > 0 && (
                      <div
                        data-testid="sales-return-settlement-preview"
                        className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs sm:col-span-3"
                      >
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                          <div>
                            <p className="text-[11px] text-ink-500">{text('Gross return', 'মোট ফেরত মূল্য')}</p>
                            <p className="font-semibold text-ink">{taka(returnAmount)}</p>
                          </div>
                          <div>
                            <p className="text-[11px] text-ink-500">{text('Due reduced (first)', 'বাকি সমন্বয় (প্রথমে)')}</p>
                            <p className="font-semibold text-teal-700">{taka(returnSettlementPreview.dueReduced)}</p>
                          </div>
                          <div>
                            <p className="text-[11px] text-ink-500">{text('Excess refund / credit', 'অবশিষ্ট ফেরত / জমা')}</p>
                            <p className="font-semibold text-ink">{taka(returnSettlementPreview.excessRefund)}</p>
                          </div>
                          {selectedReturnDeliveryCost > 0 && (
                            <div>
                              <p className="text-[11px] text-ink-500">{text('Delivery cost deduction', 'ডেলিভারি খরচ কর্তন')}</p>
                              <p className={`font-semibold ${returnSettlementPreview.deliveryDeduction > 0 ? 'text-warning' : 'text-ink-500'}`}>
                                {returnSettlementPreview.deliveryDeduction > 0 ? `−${taka(returnSettlementPreview.deliveryDeduction)}` : taka(0)}
                              </p>
                            </div>
                          )}
                        </div>
                        {selectedReturnIsFull && selectedReturnDeliveryCost > 0 && (
                          <label className="flex cursor-pointer items-center gap-2 border-t border-border pt-2 text-[11.5px] text-ink-700">
                            <input
                              type="checkbox"
                              data-testid="sales-return-skip-delivery-deduction"
                              checked={skipDeliveryDeduction}
                              onChange={(event) => setSkipDeliveryDeduction(event.target.checked)}
                              className="size-3.5 rounded border-ink-300 text-teal-600 focus:ring-teal-500"
                            />
                            <span>
                              {text(
                                `Do not deduct delivery cost (${taka(selectedReturnDeliveryCost)}) — goodwill full refund`,
                                `ডেলিভারি খরচ (${taka(selectedReturnDeliveryCost)}) বাদ দেবেন না — সম্পূর্ণ ফেরত দিন`,
                              )}
                            </span>
                          </label>
                        )}
                      </div>
                    )}
                    {!includesBundleReturn&&returnIssues.length>0&&<p role="alert" className="text-xs text-danger sm:col-span-3">{text('Check the remaining return quantity and original serials. A historical net refund allocation is required.','অবশিষ্ট ফেরত পরিমাণ ও আগের সিরিয়াল যাচাই করুন। আগের ফেরত মূল্যের তথ্য প্রয়োজন।')}</p>}
                    {!includesBundleReturn&&!liveMode&&<p role="note" className="text-xs text-ink-500 sm:col-span-3">{text('Historical net price only. Sample mode does not post refunds, stock or ledger entries.','শুধু আগের বিক্রির মূল্য। নমুনা মোডে টাকা ফেরত, স্টক বা খাতায় জমা হয় না।')}</p>}
                    {includesBundleReturn&&<p role="note" className="text-xs text-warning sm:col-span-3">
                      {text('Bundle returns are preview only: no refund, invoice status, credit or stock is changed. Mixed ordinary items are also not submitted.',
                        'প্যাকেজ ফেরত শুধু প্রিভিউ: টাকা, বিল, জমা বা স্টক বদলাবে না। সঙ্গে থাকা অন্য পণ্যও জমা হবে না।')}
                    </p>}
                    {returnSettlement === 'Cash refund' && !includesBundleReturn && (
                      <div data-testid="sales-return-split-editor" className="sm:col-span-3">
                        <FinancePaymentSplitEditor
                          accounts={moneySnap.accounts as unknown as FinanceAccount[]}
                          rows={returnRefundSplits}
                          onChange={(nextRows) => {
                            setReturnRefundSplits(nextRows);
                            const first = nextRows[0];
                            if (first) {
                              setReturnRefundMethod(first.method as Exclude<PaymentMethod, 'Customer Credit'>);
                              setReturnRefundAccountId(first.accountId);
                              const matched = moneySnap.accounts.find((a) => a.id === first.accountId);
                              setReturnRefundAccount(matched?.name ?? '');
                            }
                          }}
                          totalAmount={returnSettlementPreview.netReturnAmount}
                          enforceOutflowGuard
                        />
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="px-4 py-16 text-center">
                  <CornerUpLeft className="mx-auto size-7 text-helper" />
                  <p className="mt-2 font-medium text-ink">{sl("Select one or more invoices")}</p>
                  <p className="mt-1 text-sm text-ink-500">{sl("Their items will appear here for a batch return.")}</p>
                </div>
              )}
            </div>
          </div>
        )}

        <Dialog open={bundleReturnPreviewOpen} onOpenChange={open=>!open&&setBundleReturnPreviewOpen(false)}>
          <DialogContent role="dialog" aria-label="Bundle return preview" className="sales-mobile-dialog max-h-[92vh] w-[calc(100vw-1rem)] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>{text('Whole-Set return preview','সম্পূর্ণ সেট ফেরত প্রিভিউ')}</DialogTitle>
              <DialogDescription>{text('Historical quantities and original lot/serial evidence only. No stock, refund, credit, invoice or ledger posting.',
                'শুধু আগের পরিমাণ ও লট/সিরিয়াল দেখা যাবে। স্টক বা টাকা বদলাবে না।')}</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              {selectedBundlePlans.map(plan=><section key={plan.lineId} data-testid="bundle-return-preview-plan" className="rounded-lg border border-border p-3 text-sm">
                <p className="font-semibold">{selectedReturnLines.find(x=>x.line.id===plan.lineId)?.line.name} · {plan.sets} Set · v{plan.bundleRevision}</p>
                <p className="text-xs text-ink-500">{text('Remaining before preview','এখনও ফেরতযোগ্য')}: {plan.remainingSets} Set</p>
                <p className="font-medium">{text('Historical refund estimate','আগের বিক্রির ফেরত মূল্য')}: {plan.refundEstimate===null?
                  text('Pending source allocation','আগের মূল্য যাচাই বাকি'):taka(plan.refundEstimate)}</p>
                {plan.components.map(child=><div key={child.productId} className="mt-2 rounded-md bg-ink-50 p-2 text-xs">
                  <p>{child.name} · {child.returnedBaseQty} {child.unit} · {child.disposition}</p>
                  {child.returnedSerials.length>0&&<p>Serials: {child.returnedSerials.join(', ')}</p>}
                  {child.eligibleLotCandidates.map(lot=><p key={lot.lotId}>{text('Possible original lot','আগের সম্ভাব্য লট')}: {lot.lotId} · {lot.quantity} {child.unit}</p>)}
                  {child.needsConditionInspection&&<p className="text-warning">{text('Inspection, expiry and ownership validation required before any restock','স্টকে ফেরতের আগে অবস্থা, মেয়াদ ও মালিকানা যাচাই করতে হবে')}</p>}
                </div>)}
                {plan.issues.map((issue,index)=><p key={index} role="alert" className="mt-1 text-xs text-danger">{issue}</p>)}
              </section>)}
              {selectedReturnLines.some(x=>!isBundleReturnLine(x.line)&&Number(returnQty[x.line.id]??0)>0)&&
                <p role="note" className="text-xs text-warning">{text('Ordinary lines in this batch have not been returned.','এই ব্যাচের অন্য সাধারণ পণ্য ফেরত হয়নি।')}</p>}
            </div>
            <DialogFooter><Button onClick={()=>setBundleReturnPreviewOpen(false)}>{text('Close preview','প্রিভিউ বন্ধ করুন')}</Button></DialogFooter>
          </DialogContent>
        </Dialog>

        {tab === 'returns' && (
          returns.length === 0 ? (
            <FeedbackState
              compact
              kind="empty"
              title={text('No sales returns yet', 'এখনো কোনো বিক্রি ফেরত নেই')}
              titleBn="কোনো পণ্য ফেরত নিলে তার তালিকা এখানে দেখাবে।"
              action={{ label: text('Start a return', 'নতুন ফেরত শুরু করুন'), onClick: () => chooseTab('return') }}
            />
          ) : isMobile ? <div aria-label={sl('Return history')}>{returns.map(item => <SalesMobileRecord key={item.id} reference={item.id} name={item.customer} date={item.date}
            status={<StatusBadge tone={item.settlement === 'Cash refund' ? 'warning' : 'info'}>{sl(item.settlement)}</StatusBadge>}
            meta={<>{item.invoices.join(', ')} · {item.items}{item.refundMethod && <> · {item.refundMethod} {item.refundAccount}</>}</>}
            amount={<>{sl('Amount')} <strong className="text-ink">{taka(item.amount)}</strong></>} onOpen={() => setReturnDetail(item)} actions={renderReturnActions(item)} />)}</div> : (<Table scrollRegionLabel={text('Sales return history','বিক্রির ফেরতের ইতিহাস')}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 pl-4 text-xs">{sl('Return')}</TableHead>
                <TableHead className="h-9 text-xs">{sl('Customer')}</TableHead>
                <TableHead className="h-9 text-xs">{sl('Invoices')}</TableHead>
                <TableHead className="h-9 text-xs">{sl('Items')}</TableHead>
                <TableHead className="h-9 text-right text-xs">{sl('Amount')}</TableHead>
                <TableHead className="h-9 text-xs">{sl('Settlement')}</TableHead>
                <TableHead className="sticky right-0 z-10 h-9 w-14 min-w-14 border-l border-border bg-card pr-2 text-right text-xs">{sl('Action')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {returns.map((item) => (
                <TableRow key={item.id} className="text-[13px]">
                  <TableCell className="py-2 pl-4">
                    <p className="font-medium text-ink">{item.id}</p>
                    <p data-table-helper="" className="text-[11px] text-ink-400">{item.date}</p>
                  </TableCell>
                  <TableCell className="py-2 font-medium">{item.customer}</TableCell>
                  <TableCell className="py-2 text-ink-600">{item.invoices.join(', ')}</TableCell>
                  <TableCell className="max-w-[300px] truncate py-2 text-ink-600">{item.items}</TableCell>
                  <TableCell className="py-2 text-right font-medium">{taka(item.amount)}</TableCell>
                  <TableCell className="py-2">
                    <StatusBadge tone={item.settlement === 'Cash refund' ? 'warning' : 'info'}>{sl(item.settlement)}</StatusBadge>
                    {item.refundMethod && <p data-table-helper="" className="mt-1 text-[10.5px] text-ink-400">{item.refundMethod}{item.refundAccount ? ` · ${item.refundAccount}` : ''}</p>}
                  </TableCell>
                  <TableCell className="sticky right-0 z-10 border-l border-border bg-card py-1.5 pr-2 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-print-sales-return-80mm={item.id}
                        onClick={() => printReturn(item, language, '80 mm', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts))}
                      >
                        80mm
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-print-sales-return-58mm={item.id}
                        onClick={() => printReturn(item, language, '58 mm', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts))}
                      >
                        58mm
                      </Button>
                      {renderReturnActions(item)}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>)
        )}


        {tab === 'credits' && (
          <div>
            <div className="flex flex-col gap-2 border-b border-border p-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-[13px] font-medium text-ink">{sl('Customer payments & credit')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· কাস্টমার জমা</span>}</p>
                <p className="mt-0.5 text-[11px] text-ink-500">{sl("Receive customer payments, settle invoice dues, keep advance credit, or refund unused credit.")}</p>
              </div>
              <Button size="sm" data-sales-credit-receive="" onClick={() => setCustomerPaymentOpen(true)}>
                <Plus className="size-4" /> {sl("Receive customer payment")}
              </Button>
            </div>

            {credits.length === 0 ? (
              <FeedbackState
                compact
                kind="empty"
                title={text('No customer credits yet', 'এখনো কোনো ক্রেতার অগ্রিম জমা নেই')}
                titleBn="ক্রেতার অগ্রিম টাকা বা ফেরত থেকে জমা থাকলে এখানে দেখাবে।"
                action={{ label: sl('Receive customer payment'), onClick: () => setCustomerPaymentOpen(true) }}
              />
            ) : isMobile ? <div aria-label={sl('Customer credit')}>{credits.map(credit => <SalesMobileRecord key={credit.id} reference={credit.id} name={credit.customer} date={credit.updatedAt}
              meta={credit.source} status={<StatusBadge tone={credit.balance > 0 ? 'teal' : 'neutral'}>{sl(credit.balance > 0 ? 'Available' : 'Settled')}</StatusBadge>}
              amount={<>{sl('Credit balance')} <strong className="text-teal-700">{taka(credit.balance)}</strong></>} actions={renderCreditActions(credit)} />)}</div> : (<Table scrollRegionLabel={text('Customer credit history','ক্রেতার জমার ইতিহাস')}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-4 text-xs">{sl('Customer')}</TableHead>
                  <TableHead className="h-9 text-xs">{sl('Source')}</TableHead>
                  <TableHead className="h-9 text-xs">{sl('Updated')}</TableHead>
                  <TableHead className="h-9 text-right text-xs">{sl('Credit balance')}</TableHead>
                  <TableHead className="h-9 text-xs">{sl('Status')}</TableHead>
                  <TableHead className="sticky right-0 z-10 h-9 w-14 min-w-14 border-l border-border bg-card pr-2 text-right text-xs">{sl('Action')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {credits.map((credit) => (
                  <TableRow key={credit.id} className="text-[13px]">
                    <TableCell className="py-2 pl-4">
                      <p className="font-medium text-ink">{credit.customer}</p>
                      <p data-table-helper="" className="text-[11px] text-ink-400">{credit.id}</p>
                    </TableCell>
                    <TableCell className="py-2 text-ink-600">{credit.source}</TableCell>
                    <TableCell className="py-2 text-ink-500">{credit.updatedAt}</TableCell>
                    <TableCell className="py-2 text-right font-medium">{taka(credit.balance)}</TableCell>
                    <TableCell className="py-2">
                      <StatusBadge tone={credit.balance > 0 ? 'teal' : 'neutral'} dot={credit.balance > 0}>
                        {sl(credit.balance > 0 ? 'Available' : 'Settled')}
                      </StatusBadge>
                    </TableCell>
                    <TableCell className="sticky right-0 z-10 w-14 min-w-14 border-l border-border bg-card py-1.5 pr-2 text-right">
                      {renderCreditActions(credit)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>)}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-ink-500">
              <span>{sl("Total customer credit")} {taka(creditTotal)}</span>
              <span>{sl("Credit can settle invoice due or be refunded from a selected account")}</span>
            </div>
          </div>
        )}

        {tab === 'installments' && (
          <div data-testid="sales-installments-panel" className="space-y-4 p-4">
            <div className="flex flex-col gap-2 border-b border-border pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-[13px] font-medium text-ink">
                  {text('Installment agreements', 'কিস্তির চুক্তিসমূহ')}
                  {!settingsState.sections.sales.enableInstallments && (
                    <span className="ml-2 rounded bg-warning-bg px-1.5 py-0.5 text-[10.5px] text-warning">
                      {text('New installments OFF in Settings', 'সেটিংসে নতুন কিস্তি বন্ধ')}
                    </span>
                  )}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-500">
                  {text(
                    'Collect installment payments, revise unpaid schedules, settle or reverse receipts, and print branded A4 / 80mm / 58mm agreements.',
                    'কিস্তির টাকা আদায়, বাকি সময়সূচি পরিবর্তন, সমন্বয় ও ব্র্যান্ডেড A4 / 80mm / 58mm প্রিন্ট করুন।',
                  )}
                </p>
              </div>
              {settingsState.sections.sales.enableInstallments && (
                <Button size="sm" onClick={() => navigate('/app/pos')}>
                  <Plus className="size-4" /> {text('New installment sale', 'নতুন কিস্তি বিক্রি')}
                </Button>
              )}
            </div>

            {installmentAgreements.length === 0 ? (
              <FeedbackState
                compact
                kind="empty"
                title={text('No installment agreements yet', 'এখনো কোনো কিস্তি চুক্তি নেই')}
                titleBn="পিওএস থেকে কিস্তিতে বিক্রি করলে চুক্তি ও সময়সূচি এখানে দেখাবে।"
                action={
                  settingsState.sections.sales.enableInstallments
                    ? { label: text('Open POS', 'পিওএস খুলুন'), onClick: () => navigate('/app/pos') }
                    : undefined
                }
              />
            ) : (
              <div className="grid gap-4 lg:grid-cols-2">
                {installmentAgreements.map((agreement) => {
                  const receipts = listInstallmentReceipts(agreement.id);
                  const events = listInstallmentLifecycleEvents(agreement.id);
                  return (
                    <section key={agreement.id} className="rounded-xl border border-border bg-card p-3.5 shadow-card">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-ink">{agreement.customerName}</p>
                          <p className="text-xs text-ink-500">
                            {agreement.invoiceReference} · {agreement.id}
                          </p>
                        </div>
                        <span className="shrink-0 text-sm font-semibold text-ink">
                          {taka(agreement.totalPaisa / 100)}
                        </span>
                      </div>
                      <InstallmentAgreementPreview
                        agreement={agreement}
                        receipts={receipts}
                        events={events}
                        onReceive={() => setInstallmentReceiveTarget(agreement)}
                        onReschedule={() => setInstallmentRescheduleTarget(agreement)}
                        onReturn={() => setInstallmentAdjustTarget({ agreement, mode: 'Return' })}
                        onSettle={() => setInstallmentAdjustTarget({ agreement, mode: 'Settlement' })}
                        onReverseReceipt={(sourceReceiptId) => {
                          const found = receipts.find((r) => r.id === sourceReceiptId);
                          if (found) setInstallmentReverseTarget({ agreement, receipt: found });
                        }}
                      />
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'drafts' && (
          <div className="sales-mobile-drafts grid gap-4 p-4 xl:grid-cols-2">
            <section className="overflow-hidden rounded-xl border border-border">
              <div className="flex items-center justify-between border-b border-border p-3">
                <div>
                  <p className="flex items-center gap-2 text-sm font-semibold text-ink"><FileClock className="size-4 text-teal-700" /> {sl('Draft sales')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· খসড়া</span>}</p>
                  <p className="mt-0.5 text-[11px] text-ink-500">{sl('Continue, edit, duplicate or archive a held sale.')}</p>
                </div>
                <StatusBadge tone="teal">{drafts.length}</StatusBadge>
              </div>
              <div className="divide-y divide-border">
                {drafts.map((draft) => (
                  <div key={draft.id} className="p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[13px] font-medium text-ink">{draft.label} · {draft.customer ?? text('Walk-in customer','সাধারণ ক্রেতা')}</p>
                        <p className="mt-0.5 text-[11px] text-ink-400">{draft.items} {sl('items')} · {draft.savedAt}</p>
                      </div>
                      <span className="text-[13px] font-semibold">{taka(draft.total)}</span>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <Button size="sm" onClick={() => { toast(`${draft.label} ${sl('continued in POS')}`); navigate(`/app/pos?mode=continue-draft&draft=${draft.id}`); }}>{sl('Continue')}</Button>
                      <FloatingPanel
                        label={`Actions for ${draft.label}`}
                        width={190}
                        trigger={({ toggle, open }) => (
                          <ActionMenuTrigger
                            label={`${sl('Actions for')} ${draft.label}`}
                            expanded={open}
                            onClick={toggle}
                            className="border border-border bg-card"
                          />
                        )}>
                        {(close) => (
                          <ActionMenuList>
                            <ActionMenuItem icon={Pencil} onClick={() => { close(); toast(`${draft.label} ${sl('opened for editing')}`); navigate(`/app/pos?mode=edit-draft&draft=${draft.id}`); }}>{sl('Edit')}</ActionMenuItem>
                            <ActionMenuItem icon={Copy} onClick={() => { close(); toast(`${draft.label} ${sl('duplicated')}`); navigate(`/app/pos?mode=duplicate-draft&draft=${draft.id}`); }}>{sl('Duplicate')}</ActionMenuItem>
                            <ActionMenuDivider /><ActionMenuItem icon={Trash2} tone="destructive" onClick={() => {
                              close();
                              recoveryDelete.request({kind:'sales-draft',id:draft.id,label:draft.label,revision:JSON.stringify(draft)});
                            }}>{sl('Delete')}</ActionMenuItem>
                          </ActionMenuList>
                        )}
                      </FloatingPanel>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="overflow-hidden rounded-xl border border-border">
              <div className="flex items-center justify-between border-b border-border p-3">
                <div>
                  <p className="flex items-center gap-2 text-sm font-semibold text-ink"><FileText className="size-4 text-teal-700" /> {sl('Sale templates')} {showHelper&&<span className="font-bn text-[11px] font-normal text-ink-400">· টেমপ্লেট</span>}</p>
                  <p className="mt-0.5 text-[11px] text-ink-500">{sl('Reuse common carts without recreating every line.')}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setTemplateEditor({template:null})}><Plus className="size-3.5" /> {sl('Template')}</Button>
              </div>
              <div className="divide-y divide-border">
                {templates.map((template) => (
                  <div key={template.id} className="p-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[13px] font-medium text-ink">{template.name}</p>
                        <p className="mt-0.5 text-[11px] text-ink-400">{template.customer ?? sl('Any customer')} · {template.items} {sl('items')} · {sl('last used')} {template.lastUsed==='Not used yet'?sl('Not used yet'):template.lastUsed}</p>
                      </div>
                      <span className="text-[13px] font-semibold">{taka(template.total)}</span>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <Button size="sm" onClick={() => { toast(`${template.name} ${sl('loaded into POS')}`); navigate(`/app/pos?mode=template&template=${template.id}`); }}>{sl('Use template')}</Button>
                      <FloatingPanel
                        label={`Actions for ${template.name}`}
                        width={190}
                        trigger={({ toggle, open }) => (
                          <ActionMenuTrigger
                            label={`${sl('Actions for')} ${template.name}`}
                            expanded={open}
                            onClick={toggle}
                            className="border border-border bg-card"
                          />
                        )}>
                        {(close) => (
                          <ActionMenuList>
                            <ActionMenuItem icon={Pencil} onClick={() => { close(); setTemplateEditor({template}); }}>{sl('Edit template')}</ActionMenuItem>
                            <ActionMenuItem icon={Copy} onClick={() => {
                              close();
                              try {
                                saveSaleTemplate({...template,name:`${template.name} copy`});
                                toast.success(`${template.name} ${sl('duplicated')}`);
                              } catch {
                                toast.error(text('Could not duplicate this template. Open Edit template to check its products.','এই নমুনা নকল করা যায়নি। পণ্য যাচাই করতে নমুনা বদলান।'));
                              }
                            }}>{sl('Duplicate')}</ActionMenuItem>
                            <ActionMenuDivider /><ActionMenuItem icon={Trash2} tone="destructive" onClick={() => {
                              close();
                              recoveryDelete.request({kind:'sale-template',id:template.id,label:template.name,revision:JSON.stringify(template)});
                            }}>{sl('Delete')}</ActionMenuItem>
                          </ActionMenuList>
                        )}
                      </FloatingPanel>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>

      <InvoiceDialog
        onPresentation={setDetail}
        invoice={detail}
        onClose={() => setDetail(null)}
        onPayment={(invoice) => { setDetail(null); setPaymentTarget(invoice); }}
        onReturn={openReturn}
      />

      <PaymentDialog
        invoice={paymentTarget}
        onClose={() => setPaymentTarget(null)}
        onSave={savePayment}
      />

      {recoveryDelete.dialog}
      {templateEditor&&<SaleTemplateDialog template={templateEditor.template} onClose={()=>setTemplateEditor(null)}/> }
      <CustomerPaymentDialog
        open={customerPaymentOpen}
        customers={customerNames.filter((customer) => customer !== 'Walk-in customer')}
        onClose={() => setCustomerPaymentOpen(false)}
        onSave={receiveCustomerPayment}
      />

      <CreditActionDialog
        action={creditAction}
        invoices={invoices}
        onClose={() => setCreditAction(null)}
        onApply={applyCustomerCredit}
        onRefund={refundCustomerCredit}
      />

      {installmentReceiveTarget && (
        <InstallmentReceivePaymentDialog
          open={!!installmentReceiveTarget}
          agreement={installmentReceiveTarget}
          receipts={listInstallmentReceipts(installmentReceiveTarget.id)}
          events={listInstallmentLifecycleEvents(installmentReceiveTarget.id)}
          onClose={() => setInstallmentReceiveTarget(null)}
          onRecorded={(receipt) => {
            const target = installmentReceiveTarget;
            if (liveMode && target) {
              const primarySplit = receipt.splits[0];
              void postSherErpInstallmentAction(
                '/api/owner/installments/receipts',
                buildRecordReceiptPayload({
                  operationId: receipt.operationId,
                  agreementId: target.id,
                  paidDate: receipt.date,
                  amountPaisa: receipt.amountPaisa,
                  method: primarySplit?.method || 'Cash',
                  bankAccountId: primarySplit?.accountId,
                  expectedVersion: target.serverVersion,
                }),
              ).then(async (res) => {
                if (!res.ok) {
                  toast.error(res.message || text('Could not record installment payment on server.', 'সার্ভারে কিস্তির টাকা জমা করা যায়নি।'));
                } else {
                  toast.success(text('Installment payment recorded', 'কিস্তির টাকা জমা হয়েছে'));
                }
                await refreshSherErpInstallments();
              });
              return;
            }
            setInstallmentTick((n) => n + 1);
            toast.success(text('Installment payment recorded', 'কিস্তির টাকা জমা হয়েছে'));
          }}
        />
      )}
      {installmentRescheduleTarget && (
        <InstallmentRescheduleDialog
          open={!!installmentRescheduleTarget}
          agreement={installmentRescheduleTarget}
          receipts={listInstallmentReceipts(installmentRescheduleTarget.id)}
          events={listInstallmentLifecycleEvents(installmentRescheduleTarget.id)}
          onClose={() => setInstallmentRescheduleTarget(null)}
          onRecorded={(event) => {
            const target = installmentRescheduleTarget;
            if (liveMode && target) {
              const projected = projectInstallmentLifecycle(
                target,
                listInstallmentReceipts(target.id),
                listInstallmentLifecycleEvents(target.id),
                businessToday(),
              );
              const unpaidRows = projected.rows
                .filter((r) => r.outstandingPaisa > 0)
                .map((r) => ({
                  id: r.id,
                  dueDate: r.dueDate,
                  amountPaisa: r.outstandingPaisa,
                  editedAmount: true,
                  editedDate: true,
                }));
              void postSherErpInstallmentAction(
                '/api/owner/installments/reschedule',
                buildReschedulePayload({
                  operationId: event.operationId,
                  agreementId: target.id,
                  reason: event.reason,
                  rows: unpaidRows.length > 0 ? unpaidRows : event.afterRows,
                  expectedVersion: target.serverVersion,
                }),
              ).then(async (res) => {
                if (!res.ok) {
                  toast.error(res.message || text('Could not update installment schedule on server.', 'সার্ভারে কিস্তির সময়সূচি আপডেট করা যায়নি।'));
                } else {
                  toast.success(text('Installment schedule updated', 'কিস্তির সময়সূচি আপডেট হয়েছে'));
                }
                await refreshSherErpInstallments();
              });
              return;
            }
            setInstallmentTick((n) => n + 1);
            toast.success(text('Installment schedule updated', 'কিস্তির সময়সূচি আপডেট হয়েছে'));
          }}
        />
      )}
      {installmentAdjustTarget && (
        <InstallmentAdjustmentDialog
          open={!!installmentAdjustTarget}
          mode={installmentAdjustTarget.mode}
          agreement={installmentAdjustTarget.agreement}
          receipts={listInstallmentReceipts(installmentAdjustTarget.agreement.id)}
          events={listInstallmentLifecycleEvents(installmentAdjustTarget.agreement.id)}
          onClose={() => setInstallmentAdjustTarget(null)}
          onRecorded={(event) => {
            const target = installmentAdjustTarget.agreement;
            if (liveMode && target) {
              if (event.type === 'return-adjustment') {
                void postSherErpInstallmentAction(
                  '/api/owner/installments/return-adjustment',
                  buildReturnAdjustmentPayload({
                    operationId: event.operationId,
                    agreementId: target.id,
                    returnAmountPaisa: event.amountPaisa,
                    returnId: event.lineKey,
                    reason: event.reason,
                    expectedVersion: target.serverVersion,
                  }),
                ).then(async (res) => {
                  if (!res.ok) {
                    toast.error(res.message || text('Could not save return adjustment on server.', 'সার্ভারে ফেরত সমন্বয় সংরক্ষণ করা যায়নি।'));
                  } else {
                    toast.success(text('Installment adjustment saved', 'কিস্তির সমন্বয় সংরক্ষিত হয়েছে'));
                  }
                  await refreshSherErpInstallments();
                });
              } else {
                const priorEvents = listInstallmentLifecycleEvents(target.id).filter((e) => e.id !== event.id);
                const remainingBeforePaisa = projectInstallmentLifecycle(
                  target,
                  listInstallmentReceipts(target.id),
                  priorEvents,
                  businessToday(),
                ).totalOutstandingPaisa;
                const discountPaisa = Math.min(event.amountPaisa, remainingBeforePaisa);
                const paidAmountPaisa = Math.max(0, remainingBeforePaisa - discountPaisa);
                void postSherErpInstallmentAction(
                  '/api/owner/installments/settle',
                  buildSettlePayload({
                    operationId: event.operationId,
                    agreementId: target.id,
                    paidAmountPaisa,
                    settlementDiscountPaisa: discountPaisa,
                    paidDate: event.effectiveDate,
                    reason: event.reason,
                    expectedVersion: target.serverVersion,
                  }),
                ).then(async (res) => {
                  if (!res.ok) {
                    toast.error(res.message || text('Could not settle installment agreement on server.', 'সার্ভারে কিস্তি সমন্বয় সম্পন্ন করা যায়নি।'));
                  } else {
                    toast.success(text('Installment adjustment saved', 'কিস্তির সমন্বয় সংরক্ষিত হয়েছে'));
                  }
                  await refreshSherErpInstallments();
                });
              }
              return;
            }
            setInstallmentTick((n) => n + 1);
            toast.success(text('Installment adjustment saved', 'কিস্তির সমন্বয় সংরক্ষিত হয়েছে'));
          }}
        />
      )}
      {installmentReverseTarget && (
        <InstallmentReceiptReversalDialog
          open={!!installmentReverseTarget}
          agreement={installmentReverseTarget.agreement}
          receipt={installmentReverseTarget.receipt}
          receipts={listInstallmentReceipts(installmentReverseTarget.agreement.id)}
          events={listInstallmentLifecycleEvents(installmentReverseTarget.agreement.id)}
          onClose={() => setInstallmentReverseTarget(null)}
          onRecorded={(event) => {
            const target = installmentReverseTarget.agreement;
            if (liveMode && target) {
              void postSherErpInstallmentAction(
                '/api/owner/installments/receipts/reverse',
                buildReverseReceiptPayload({
                  operationId: event.operationId,
                  agreementId: target.id,
                  receiptId: event.sourceReceiptId,
                  reason: event.reason,
                  expectedVersion: target.serverVersion,
                }),
              ).then(async (res) => {
                if (!res.ok) {
                  toast.error(res.message || text('Could not reverse installment receipt on server.', 'সার্ভারে কিস্তির জমা বাতিল করা যায়নি।'));
                } else {
                  toast.success(text('Installment receipt reversed', 'কিস্তির জমা বাতিল হয়েছে'));
                }
                await refreshSherErpInstallments();
              });
              return;
            }
            setInstallmentTick((n) => n + 1);
            toast.success(text('Installment receipt reversed', 'কিস্তির জমা বাতিল হয়েছে'));
          }}
        />
      )}

      <Dialog open={!!returnDetail} onOpenChange={open => !open && setReturnDetail(null)}>
        <DialogContent role="dialog" aria-label={sl('Sales return details')} className="sales-mobile-dialog max-h-[92dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader><DialogTitle>{returnDetail?.id}</DialogTitle><DialogDescription>{sl('Return source preview · no new refund or stock movement.')}</DialogDescription></DialogHeader>
          {returnDetail && <dl className="space-y-2 text-sm">{returnDocument(returnDetail,language).rows.map(([label,value]) => <div key={String(label)} className="flex flex-wrap justify-between gap-2"><dt className="text-ink-500">{label}</dt><dd className="max-w-full break-words text-ink">{value}</dd></div>)}</dl>}
          <DialogFooter className="flex-wrap gap-1.5">
            <Button variant="outline" onClick={() => setReturnDetail(null)}>{sl('Close')}</Button>
            <Button variant="outline" size="sm" data-return-print="80 mm" onClick={() => returnDetail && printReturn(returnDetail, language, '80 mm', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts))}>
              <Printer className="size-3.5" /> 80mm
            </Button>
            <Button variant="outline" size="sm" data-return-print="58 mm" onClick={() => returnDetail && printReturn(returnDetail, language, '58 mm', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts))}>
              <Printer className="size-3.5" /> 58mm
            </Button>
            <Button data-return-print="A4" onClick={() => returnDetail && printReturn(returnDetail, language, 'A4', Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts))}>
              <Printer className="size-4" /> {sl('Print return')} (A4)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!voidTarget} onOpenChange={open => !open && setVoidTarget(null)}>
        <DialogContent role="dialog" aria-label={text('Void invoice', 'বিল বাতিল')} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Void invoice', 'বিল বাতিল করুন')} · {voidTarget?.invoice}</DialogTitle>
            <DialogDescription>
              {text('Reverses stock and customer due for this invoice and saves an audit history entry.', 'এই বিলের স্টক ও ক্রেতার বকেয়া উল্টে দেওয়া হবে এবং অডিট লগে সংরক্ষিত হবে।')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="block text-xs font-medium text-ink-700" htmlFor="sales-void-reason">
              {text('Reason (optional)', 'কারণ (ঐচ্ছিক)')}
            </label>
            <Input
              id="sales-void-reason"
              value={voidReason}
              onChange={e => setVoidReason(e.target.value)}
              placeholder={text('e.g. Customer cancelled order', 'যেমন: ক্রেতা অর্ডার বাতিল করেছে')}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoidTarget(null)}>{text('Cancel', 'বাতিল')}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!voidTarget) return;
                const invNo = voidTarget.invoice;
                persistSherErpSaleVoidV2(invNo, voidReason.trim());
                setInvoices(items => items.filter(item => item.invoice !== invNo));
                setVoidTarget(null);
                setVoidReason('');
                toast.success(text(`Voided ${invNo}`, `${invNo} বাতিল হয়েছে`));
              }}
            >
              {text('Confirm void', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteReturnTarget} onOpenChange={open => !open && setDeleteReturnTarget(null)}>
        <DialogContent role="dialog" aria-label={text('Delete return', 'ফেরত বাতিল')} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Delete / reverse return', 'ফেরত বাতিল করুন')} · {deleteReturnTarget?.id}</DialogTitle>
            <DialogDescription>
              {text('Reverses this sales return, restores stock and customer balance, and records an audit event.', 'এই বিক্রি ফেরত বাতিল করা হবে, স্টক ও ক্রেতার হিসাব সমন্বয় হবে এবং অডিট লগে সংরক্ষিত হবে।')}
            </DialogDescription>
          </DialogHeader>
          <p className="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200">
            {text(
              'Note: If restocked items were already resold or customer credit was already used, the system will flag a stock shortfall or credit deficit audit note.',
              'নোট: ফেরত নেওয়া পণ্য ইতিমধ্যে পুনরায় বিক্রি হয়ে থাকলে বা ক্রেতার জমা ব্যবহৃত হয়ে থাকলে সিস্টেম স্টক ঘাটতি বা হিসাব ঘাটতি অডিট লগে নথিভুক্ত করবে।',
            )}
          </p>
          <div className="space-y-2">
            <label className="block text-xs font-medium text-ink-700" htmlFor="sales-delete-return-reason">
              {text('Reason (optional)', 'কারণ (ঐচ্ছিক)')}
            </label>
            <Input
              id="sales-delete-return-reason"
              value={deleteReturnReason}
              onChange={e => setDeleteReturnReason(e.target.value)}
              placeholder={text('e.g. Entered by mistake', 'যেমন: ভুল করে এন্ট্রি হয়েছে')}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteReturnTarget(null)}>{text('Cancel', 'বাতিল')}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (!deleteReturnTarget) return;
                const returnId = deleteReturnTarget.id;
                if (liveMode) {
                  persistSherErpReturnDelete(returnId, deleteReturnReason.trim());
                }
                setReturns(items => items.filter(item => item.id !== returnId));
                setDeleteReturnTarget(null);
                setDeleteReturnReason('');
                toast.success(text(`Deleted return ${returnId}`, `${returnId} ফেরত বাতিল হয়েছে`));
              }}
            >
              {text('Confirm delete', 'বাতিল নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!returnCautions} onOpenChange={open => !open && setReturnCautions(null)}>
        <DialogContent role="alertdialog" aria-modal="true" className="max-w-md space-y-4">
          <DialogHeader>
            <DialogTitle>{text('Caution before continuing return', 'ফেরত চালিয়ে যাওয়ার আগে সতর্কতা')}</DialogTitle>
            <DialogDescription>
              {text(
                'Freedom mode allows returning items on due or split-payment invoices. Please review and confirm:',
                'ফ্রিডম মোডে বাকি বা একাধিক পেমেন্টের বিলেও পণ্য ফেরত দেওয়া যায়। এগিয়ে যাওয়ার আগে যাচাই করুন:',
              )}
            </DialogDescription>
          </DialogHeader>
          <ul data-sales-return-cautions="true" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            {(returnCautions ?? []).map((msg, idx) => (
              <li key={idx}>• {msg}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReturnCautions(null)}>{text('Cancel', 'বাতিল')}</Button>
            <Button onClick={() => completeReturn(true)}>{text('Continue return', 'ফেরত চালিয়ে যান')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

