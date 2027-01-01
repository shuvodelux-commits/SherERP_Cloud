import { useTenantSettings } from '../settings/TenantSettingsProvider';
import { useModuleSettingsAction } from '../settings/ModuleSettingsToolbarContext';
import { uiText } from '../i18n/uiCopy';
import {datePickerDayLabel} from '../i18n/datePickerCopy';
import {posPresentationError} from '../components/pos/presentationCopy';
import {useUiCopy} from '../i18n/useUiCopy';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Ban, CheckCircle2, Copy, CornerUpLeft, FileClock, FileText, Keyboard, MessageSquare, Pencil, Printer, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { useActionFeedback } from '../hooks/useActionFeedback';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from '../components/Dialog';
import { CartTable } from '../components/pos/CartTable';
import { CheckoutPanel, type PosLocalDeliveryDraft } from '../components/pos/CheckoutPanel';
import { PosCheckoutSheet } from '../components/pos/PosCheckoutSheet';
import { TransactionReviewDialog } from '../components/TransactionReviewDialog';
import { DraftsMenu } from '../components/pos/DraftsMenu';
import { SaleTemplatesMenu } from '../components/pos/SaleTemplatesMenu';
import { SaleTemplateDialog } from '../components/pos/SaleTemplateDialog';
import { ProductThumb } from '../components/ProductThumb';
import { ReceiptPreview, currentReceiptDateTime, type ReceiptLine, type ReceiptBranding, type ReceiptPayment } from '../components/brand/ReceiptPreview';
import { ScaledDocumentPreview } from '../components/brand/ScaledDocumentPreview';
import { MotionTabList, MotionTabIndicator } from '../motion/MotionTabList';
import { SmsReminderDialog } from '../components/notifications/SmsReminderDialog';
import { readSmsReminderState, subscribeSmsReminderState } from '../notifications/smsReminderEngine';
import { makePosPaymentRow, posPaymentAccountsByMethod, usePosCart, type CartLine, type PosPaymentRow } from '../hooks/usePosCart';
import {addDays,addMonths,businessToday,expenseDateIso} from '../utils/dateRange';
import {generateInstallmentSchedule,type InstallmentScheduleRow} from '../installments/schedule';
import {validateInstallmentDraft} from '../installments/validateDraft';
import {allocateNegotiatedInvoiceLines} from '../installments/pricing';
import {createHistoricalInstallmentLines} from '../installments/historicalLines';
import {recordInstallmentPreview,listInstallmentPreviews,listInstallmentReceipts,listInstallmentLifecycleEvents,type PreviewInstallmentAgreement} from '../data/installmentPreviewStore';
import type {InstallmentPaymentPreviewEvent} from '../installments/collections';
import type {InstallmentLifecycleEvent} from '../installments/lifecycle';
import {InstallmentRescheduleDialog} from '../components/pos/InstallmentRescheduleDialog';
import {InstallmentAdjustmentDialog} from '../components/pos/InstallmentAdjustmentDialog';
import {InstallmentReceiptReversalDialog} from '../components/pos/InstallmentReceiptReversalDialog';
import {InstallmentReceivePaymentDialog} from '../components/pos/InstallmentReceivePaymentDialog';
import {InstallmentAgreementPreview} from '../components/pos/InstallmentAgreementPreview';
import {InstallmentBreakdownDialog} from '../components/pos/InstallmentBreakdownDialog';
import {InstallmentCustomerQuickAddDialog} from '../components/pos/InstallmentCustomerQuickAddDialog';
import {getOnlineSnapshot,orderTotals,preparePosHandoff} from '../onlineSales/onlineStore';
import { stockLots } from '../data/productInventory';
import { productOffers } from '../data/productOffers';
import { salesInvoices, type SalesDraft } from '../data/sales';
import { parties } from '../data/parties';
import {getSalesPreviewSnapshot,subscribeSalesPreview,updateSalesPreview} from '../data/salesPreviewStore';
import {cartFromPreset} from '../utils/salePresets';
import {findFirstPosCheckoutProblem,type PosCheckoutIssue,type PosEditTab} from '../utils/posCheckoutValidation';
import {customerSettlementAsOf} from '../utils/partySettlement';
import { taka } from '../utils/currency';
import { parseCompoundQuantity } from '../utils/posQuantity';
import {productUnitFactor, productUnits} from '../utils/unitChain';
import {saleLineBaseQty,saleLineTotal,saleLineDescription,freezeSaleLineProfile} from '../utils/posMultiUnit';
import {freezeInvoiceUnitNames} from '../utils/printUnitQuantity';
import { activeOfferFor, allocateLotQuantity, duplicateSerials, effectivePriceForUnit, productStockBreakdown, requiredSerialCount, warrantySnapshot } from '../utils/productFeatures';
import { blendedVendorUnitCost } from '../utils/posStock';
import { normalizeLotSellingPriceMode } from '../utils/lotPricing';
import {allocatePosStock} from '../vendor/vendorStock';
import {usePreviewCatalog} from '../bundles/usePreviewCatalog';
import {getBundleVersion,getProductImportPreviewSnapshot} from '../data/productImportPreviewStore';
import {availableParties,availableStockLots,createPreviewProduct} from '../data/erpDemoStore';
import {getPartyPreviewSnapshot,subscribePartyPreview} from '../data/partyPreviewStore';
import {useMoneyAccounts} from '../components/common/MoneyAccountPicker';
import {
  CASH_DRAWER_ID,
  filterMoneyAccountsForMethod,
  getMoneyAccountsSnapshot,
  invalidateSherErpDomains,
  type MoneyAccount,
  type MoneyPaymentMethod,
} from '../data/moneyAccountsStore';
import {expandCartStockDemand} from '../bundles/bundleCart';
import {planComponentFulfillment,componentSourceKey} from '../bundles/bundleFulfillment';
import {createBundleSaleSnapshot} from '../bundles/bundleDocuments';
import {prepareVendorSalePreview} from '../vendor/vendorSalePreview';
import {dispatchVendorPreview} from '../vendor/vendorPreviewStore';
import {
  fetchSherErpSaleForUpdate,
  isSherErpLiveModeActive,
  notifySherErpSaleCompleted,
  persistSherErpPosSale,
  persistSherErpProductCreate,
  persistSherErpSaleDeliveryNote,
  persistSherErpSaleUpdate,
  postSherErpInstallmentAction,
  refreshSherErpInstallments,
  type SherErpDuplicatePhoneMatch,
} from '../integration/shererp-live-store';
import { buildCreateInstallmentPayload } from '../utils/installmentLiveAdapter';
import {
  buildDeliveryPrintNotes,
  computePosDeliveryTotals,
  shouldShowPosInstallments,
  type SaleDeliveryInfo,
} from '../utils/salesWorkflowRules';
import { appendCustomerDueReminderToReceipt } from '../utils/transactionReceiptRules';
import { lookupCustomerDueSnapshot } from '../utils/partyReceiptHelper';
import {
  buildPosAutoDraftKey,
  clearPosAutoDraft,
  readPosAutoDraft,
  writePosAutoDraft,
} from '../utils/posAutoDraft';
import { AddProductDialog, type ProductOpeningMeta } from '../components/products/AddProductDialog';
import { useSession } from '../integration/SessionProvider.tsx';
import { otherPrintPapers, resolveDefaultPrintPaper } from '../printing/printDocument';
import {
  claimSaleAutoPrint,
  getDirectPrintTransportHook,
  resolvePosDefaultPaper,
  useDevicePrinters,
} from '../printing/devicePrinters';
import { PosPrinterPill } from '../components/pos/PosPrinterPill';
import { trackUxEvent } from '../analytics';
import type { SaleLine, SaleTemplate, SalesInvoice } from '../types/erp';
import type { PartyWorkspaceContext } from '../utils/partyNavigation';

/** UI-preview only: reserve unique invoice labels across POS remounts in one browser session.
 * The production backend will assign authoritative, tenant-scoped invoice numbers. */
let previewInvoiceCounter = 241;
const reservePreviewInvoiceNumber = () => ++previewInvoiceCounter;

const emptyLocalDeliveryDraft = (): PosLocalDeliveryDraft => ({
  deliveryManPayeeId: '',
  deliveryManName: '',
  deliveryManPhone: '',
  deliveryCost: '',
  deliveryCostMode: 'shop_owner',
  saveDeliveryManAsPayee: false,
});

type CompletedSale = {
  invoice: string;
  dateTime?: string;
  customer?: string;
  customerPhone?: string;
  guardianName?: string;
  customerAddress?: string;
  lines: Array<ReceiptLine & Pick<SaleLine, 'productId' | 'unit' | 'returnableQuantity' | 'soldBaseQuantity' | 'unitCost' | 'serials' | 'warranty' | 'lotAllocations' | 'stockSource' | 'bundleSnapshot' | 'unitSnapshot' | 'unitQuantities'> & { lotId?: string }>;
  subtotal: number;
  discount: number;
  rounding: number;
  branding?: ReceiptBranding;
  total: number;
  paid: number;
  due: number;
  method: string;
  payments:ReceiptPayment[];
  change:number;
  deliveryInfo?: SaleDeliveryInfo;
  deliveryNoteLines?: string[];
};

const getQuickItems = (catalog: readonly import('../types/erp').Product[]) =>
  catalog.filter((p) => p.active && (p.kind === 'Service' || !p.expiry?.enabled || productStockBreakdown(p, availableStockLots()).sellable > 0)).slice(0, 8);


function paymentsFromInvoice(invoice: SalesInvoice): PosPaymentRow[] {
  if (invoice.payments.length > 0) {
    return invoice.payments.map((payment, index) => ({
      ...makePosPaymentRow(index, payment.method),
      account: payment.account ?? makePosPaymentRow(index, payment.method).account,
      amount: String(payment.amount)
    }));
  }
  if (invoice.paid > 0) {
    return [{ ...makePosPaymentRow(0, invoice.method), amount: String(invoice.paid) }];
  }
  return [makePosPaymentRow()];
}

function paymentsFromDraft(draft: SalesDraft): PosPaymentRow[] {
  if (!draft.payments?.length) return [makePosPaymentRow()];
  return draft.payments.map((payment, index) => ({
    ...makePosPaymentRow(index, payment.method),
    account: payment.account ?? makePosPaymentRow(index, payment.method).account,
    amount: String(payment.amount)
  }));
}

function cartFromInvoice(invoice: SalesInvoice, preserveHistorical = false): CartLine[] {
  return invoice.lines.flatMap<CartLine>((sourceLine) => {
    const product = getProductImportPreviewSnapshot().products.find((item) => item.id === sourceLine.productId);
    if (!product) return [];
    if(sourceLine.unitQuantities&&sourceLine.unitSnapshot) {
      const quantities=structuredClone(sourceLine.unitQuantities);
      const first=Object.keys(quantities).find(unit=>Number(quantities[unit])>0)??product.unit;
      return [{key:'source-'+sourceLine.id,product,
        qty:quantities[first]??'',secondaryQty:'',unit:first,unitQuantities:quantities,
        historicalUnitSnapshot:structuredClone(sourceLine.unitSnapshot),
        price:String(sourceLine.unitSnapshot.sellingPrices[first]??sourceLine.price),
        serials:preserveHistorical?sourceLine.serials??[]:[],
        stockSource:preserveHistorical?sourceLine.stockSource:undefined,
        historicalWarranty:preserveHistorical?sourceLine.warranty:undefined,
        historicalUnitCost:preserveHistorical?sourceLine.unitCost:undefined}];
    }
    for (const selected of productUnits(product).filter(name => name !== product.unit)) {
      const parsed = parseCompoundQuantity(sourceLine.quantity, selected, product.unit);
      if (parsed.usesAlternate) {
        return [{
          key: `source-${sourceLine.id}`,
          product,
          qty: parsed.primaryQty,
          secondaryQty: parsed.secondaryQty,
          unit: selected,
          price: String(sourceLine.price * (productUnitFactor(product,selected)||1)),
          serials: preserveHistorical ? sourceLine.serials ?? [] : [],
          stockSource: preserveHistorical ? sourceLine.stockSource : undefined,
          historicalWarranty: preserveHistorical ? sourceLine.warranty : undefined,
          historicalUnitCost: preserveHistorical ? sourceLine.unitCost : undefined
        }];
      }
    }

    return [{
      key: `source-${sourceLine.id}`,
      product,
      ...(product.kind==='Bundle'?{bundleRevision:sourceLine.bundleSnapshot?.bundleRevision}:{}),
      // A previous posted sale must be revalidated; never silently adopt an edited recipe.
      qty: String(sourceLine.returnableQuantity ?? (parseFloat(sourceLine.quantity) || 1)),
      secondaryQty: '',
      unit: product.unit,
      price: String(sourceLine.price),
      serials: preserveHistorical ? sourceLine.serials ?? [] : [],
      stockSource: preserveHistorical ? sourceLine.stockSource : undefined,
      historicalWarranty: preserveHistorical ? sourceLine.warranty : undefined,
      historicalUnitCost: preserveHistorical ? sourceLine.unitCost : undefined
    }];
  });
}

export function Pos() {
  const moduleSettingsAction = useModuleSettingsAction();
  const { state: settingsState, personal } = useTenantSettings();
  const lotPricingMode = normalizeLotSellingPriceMode(settingsState.sections.products.lotSellingPriceMode);
  const smsReminderState = useSyncExternalStore(
    subscribeSmsReminderState,
    readSmsReminderState,
    readSmsReminderState,
  );
  const cart = usePosCart();
  const partyState=useSyncExternalStore(subscribePartyPreview,getPartyPreviewSnapshot,getPartyPreviewSnapshot);
  const activeCustomer=cart.customer?partyState.parties.find(p=>p.id===cart.customer?.id&&p.roles.includes('Customer')&&p.status!=='Inactive'):undefined;
  const customerSettlement=activeCustomer?customerSettlementAsOf(partyState.sources,activeCustomer.id,businessToday()):null;
  const availableCredit=customerSettlement?.refundableCredit??0;
  const {text,showHelper}=useUiCopy();
  const previewCatalog=usePreviewCatalog();
  const navigate = useNavigate();
  const location = useLocation();
  const incomingState = location.state as {hisabiqSource?:string;orderId?:string;returnTo?:string;partyWorkspace?:PartyWorkspaceContext}|null;
  const incomingOrderId = incomingState?.hisabiqSource==='online-order'?incomingState.orderId:undefined;
  const handoffOrder = incomingOrderId?getOnlineSnapshot().orders.find(o=>o.id===incomingOrderId):undefined;
  const [searchParams] = useSearchParams();
  const sourceMode = searchParams.get('mode');
  const sourceInvoiceNo = searchParams.get('invoice');
  const sourceDraftId = searchParams.get('draft');
  const sourceTemplateId = searchParams.get('template');
  const sourcePartyId = searchParams.get('partyId');
  const partyContext = Boolean(sourcePartyId && !sourceMode && !sourceInvoiceNo && !sourceDraftId && !sourceTemplateId && !incomingOrderId);
  const contextualParty = partyContext
    ? getPartyPreviewSnapshot().parties.find((party) => party.id === sourcePartyId && party.roles.includes('Customer') && party.status !== 'Inactive')
    : undefined;
  const partyReturnTo = incomingState?.hisabiqSource === 'party-profile' && /^\/app\/parties(?:\?|$)/.test(incomingState.returnTo??'')
    ? incomingState.returnTo
    : sourcePartyId ? `/app/parties?id=${encodeURIComponent(sourcePartyId)}&role=Customer` : '/app/parties';
  const returnToParty=()=>navigate(partyReturnTo??'/app/parties',{
    state:{hisabiqSource:'party-pos-return',partyWorkspace:incomingState?.hisabiqSource==='party-profile'?incomingState.partyWorkspace:undefined}
  });
  const sourceInvoice = salesInvoices.find((sale) => sale.invoice === sourceInvoiceNo) ?? null;
  const {templates,drafts}=useSyncExternalStore(subscribeSalesPreview,getSalesPreviewSnapshot,getSalesPreviewSnapshot);
  const sourceDraft=drafts.find(draft=>draft.id===sourceDraftId)??null;
  const sourceTemplate = templates.find((template) => template.id === sourceTemplateId) ?? null;
  const editing = sourceMode === 'edit' && (!!sourceInvoice || (isSherErpLiveModeActive() && Boolean(sourceInvoiceNo)));
  const duplicating = sourceMode === 'duplicate' && !!sourceInvoice;
  const continuingDraft = sourceMode === 'continue-draft' && !!sourceDraft;
  const editingDraft = sourceMode === 'edit-draft' && !!sourceDraft;
  const duplicatingDraft = sourceMode === 'duplicate-draft' && !!sourceDraft;
  const draftContext = continuingDraft || editingDraft || duplicatingDraft;
  const templateContext = sourceMode === 'template' && !!sourceTemplate;
  const loadedSource = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const paidRef = useRef<HTMLInputElement>(null);
  const completeRef = useRef<HTMLButtonElement>(null);
  const [invoiceNo, setInvoiceNo] = useState(reservePreviewInvoiceNumber);
  const setDrafts=(update:(items:SalesDraft[])=>SalesDraft[])=>updateSalesPreview('drafts',update);
  const [completed, setCompleted] = useState<CompletedSale | null>(null);
  const [completedCustomerId, setCompletedCustomerId] = useState<string | undefined>(undefined);
  const [receiptSmsOpen, setReceiptSmsOpen] = useState(false);
  const [completedInstallment,setCompletedInstallment]=useState<PreviewInstallmentAgreement|null>(null);
  const [completedReceipts,setCompletedReceipts]=useState<InstallmentPaymentPreviewEvent[]>([]);
  const [completedLifecycle,setCompletedLifecycle]=useState<InstallmentLifecycleEvent[]>([]);
  const [historyLifecycle,setHistoryLifecycle]=useState<InstallmentLifecycleEvent[]>([]);
  const [rescheduleOpen,setRescheduleOpen]=useState(false);
  const [adjustmentMode,setAdjustmentMode]=useState<'Return'|'Settlement'|null>(null);
  const [reverseReceiptId,setReverseReceiptId]=useState<string|null>(null);
  const [receiveInstallmentOpen,setReceiveInstallmentOpen]=useState(false);
  const [installmentHistoryOpen,setInstallmentHistoryOpen]=useState(false);
  const [historySelected,setHistorySelected]=useState<PreviewInstallmentAgreement|null>(null);
  const [historyReceipts,setHistoryReceipts]=useState<InstallmentPaymentPreviewEvent[]>([]);
  const [reviewSaleOpen, setReviewSaleOpen] = useState(false);
  const {
    state: completeFeedbackState,
    triggerSuccess: triggerCompleteSuccess,
  } = useActionFeedback();
  const {
    state: draftFeedbackState,
    triggerSuccess: triggerDraftSuccess,
    triggerError: triggerDraftError,
  } = useActionFeedback();
  const [demoVendorInvoice,setDemoVendorInvoice]=useState<string|null>(null);
  const [installmentMode,setInstallmentMode]=useState<'Regular'|'Installment'>('Regular');
  const [installmentCount,setInstallmentCount]=useState(6);
  const [firstInstallmentDue,setFirstInstallmentDue]=useState(()=>{
    const today=businessToday();
    const nextMonth=addMonths(today,1);
    const day=Math.min(Number(today.slice(-2)),Number(addDays(addMonths(today,2),-1).slice(-2)));
    return nextMonth.slice(0,8)+String(day).padStart(2,'0');
  });
  const [installmentRows,setInstallmentRows]=useState<InstallmentScheduleRow[]>([]);
  const [installmentBreakdownOpen,setInstallmentBreakdownOpen]=useState(false);
  const [installmentCustomerQuickAddOpen,setInstallmentCustomerQuickAddOpen]=useState(false);
  const [templateEditorOpen,setTemplateEditorOpen]=useState(false);
  const [pendingTemplate,setPendingTemplate]=useState<SaleTemplate|null>(null);
  const [keepExcessAsAdvance, setKeepExcessAsAdvance] = useState(false);
  const [duplicatePhoneMatch, setDuplicatePhoneMatch] = useState<SherErpDuplicatePhoneMatch | null>(null);
  const [nonCashOverpaymentPrompt, setNonCashOverpaymentPrompt] = useState<{ excessAmount: number; message: string } | null>(null);
  const [closedSessionEditPrompt, setClosedSessionEditPrompt] = useState<{ message: string; reason: string } | null>(null);
  const [editServerMeta, setEditServerMeta] = useState<{
    invoiceId: string;
    activeReturnBatchIds: string[];
    originalSessionClosed: boolean;
  } | null>(null);
  const [autoDraftRestored, setAutoDraftRestored] = useState(false);
  const autoDraftInitRef = useRef(false);
  const [localDelivery, setLocalDelivery] = useState<PosLocalDeliveryDraft>(emptyLocalDeliveryDraft);
  const [prePrintCourierName, setPrePrintCourierName] = useState('');
  const [prePrintBookingMemoNo, setPrePrintBookingMemoNo] = useState('');
  const [prePrintDeliveryAddress, setPrePrintDeliveryAddress] = useState('');
  const [prePrintInvoiceNote, setPrePrintInvoiceNote] = useState('');
  const [prePrintSaving, setPrePrintSaving] = useState(false);

  const salesFeatureFlags = settingsState.sections.sales;
  const installmentsAllowedInPos = shouldShowPosInstallments(salesFeatureFlags.enableInstallments);
  const localDeliveryEnabled = salesFeatureFlags.enableLocalDelivery === true;
  const prePrintCourierEnabled = salesFeatureFlags.enableCourierBookingMemo === true;
  const prePrintAddressNoteEnabled = salesFeatureFlags.enableDeliveryAddressNote === true;
  const deliveryCostNum = localDeliveryEnabled ? (parseFloat(localDelivery.deliveryCost) || 0) : 0;
  const deliveryTotals = computePosDeliveryTotals({
    basePayable: cart.totals.total,
    deliveryCost: deliveryCostNum,
    deliveryCostMode: localDelivery.deliveryCostMode,
  });
  const effectivePosTotals = deliveryTotals.addedToInvoice > 0
    ? {
        ...cart.totals,
        total: deliveryTotals.invoiceTotal,
        due: Math.max(0, Math.round((deliveryTotals.invoiceTotal - cart.totals.paidNum) * 100) / 100),
        change: Math.max(0, Math.round((cart.totals.paidNum - deliveryTotals.invoiceTotal) * 100) / 100),
      }
    : cart.totals;

  useEffect(() => {
    if (!installmentsAllowedInPos && installmentMode === 'Installment') {
      setInstallmentMode('Regular');
    }
  }, [installmentsAllowedInPos, installmentMode]);

  const installmentTotalPaisa=Math.round(effectivePosTotals.total*100);
  const installmentDownPaisa=Math.round(effectivePosTotals.paidNum*100);
  const installmentRemainingPaisa=Math.max(0,installmentTotalPaisa-installmentDownPaisa);
  const scheduleHasManualEdits=installmentRows.some(row=>row.editedAmount||row.editedDate);
  useEffect(()=>{
    if(installmentMode!=='Installment'||scheduleHasManualEdits||installmentCount<1||installmentCount>120||installmentRemainingPaisa<=0)return;
    try{
      const fresh=generateInstallmentSchedule({remainingPaisa:installmentRemainingPaisa,count:installmentCount,
        firstDueDate:firstInstallmentDue,frequency:'Monthly'});
      setInstallmentRows(existing=>JSON.stringify(existing)===JSON.stringify(fresh)?existing:fresh);
    }catch{/* Checkout review shows invalid count, amount or date; never auto-post. */}
  },[installmentMode,installmentCount,firstInstallmentDue,installmentRemainingPaisa,scheduleHasManualEdits]);
  const issueText=(issue:PosCheckoutIssue|null)=>{
    const messages:Record<PosCheckoutIssue,[string,string]>={
      quantity:['Enter a positive quantity for every product. Remove unused lines.','প্রতিটি পণ্যে শূন্যের বেশি পরিমাণ দিন। অপ্রয়োজনীয় লাইন সরান।'],
      price:['Enter valid product prices with up to two decimal places.','সঠিক পণ্যের দাম দিন। দশমিকের পরে সর্বোচ্চ দুই ঘর লিখুন।'],
      discount:['Enter a valid discount; percent must be between 0 and 100.','সঠিক ছাড় লিখুন; শতাংশ ০ থেকে ১০০ হতে হবে।'],
      payment:['Enter valid payment amounts with up to two decimal places.','সঠিক পেমেন্টের টাকা দিন। দশমিকের পরে সর্বোচ্চ দুই ঘর লিখুন।'],
      account:['Choose a valid account for each payment method.','প্রতিটি পেমেন্টের মাধ্যম অনুযায়ী সঠিক হিসাব বাছুন।'],
      credit:['Select an active Customer and use credit within their verified balance and the remaining sale total.','সক্রিয় ক্রেতা বাছুন। তাঁর যাচাই করা জমা ও বিক্রির অবশিষ্ট টাকার মধ্যে অগ্রিম ব্যবহার করুন।']
    };
    return issue?text(...messages[issue]):'';
  };
  const moneySnap = useMoneyAccounts();
  const buildLivePosAccountsMap = useCallback((accounts: readonly MoneyAccount[]): Record<string, readonly string[]> => {
    const pick = (m: MoneyPaymentMethod) =>
      filterMoneyAccountsForMethod(accounts, m).flatMap((a) => [a.name, a.id]);
    return {
      Cash: [...pick('Cash'), 'Cash counter', CASH_DRAWER_ID],
      Bank: pick('Bank'),
      Card: pick('Card'),
      bKash: pick('bKash'),
      Nagad: pick('Nagad'),
      'Mobile Banking': pick('Mobile Banking'),
      'Customer Credit': ['Customer credit'],
    };
  }, []);
  const activePosAccountsMap = isSherErpLiveModeActive()
    ? buildLivePosAccountsMap(moneySnap.accounts)
    : posPaymentAccountsByMethod;
  const cartProblem=cart.lines.length===0?null:findFirstPosCheckoutProblem({...cart,total:cart.totals.total,customerId:activeCustomer?.id,availableCredit},activePosAccountsMap);
  const checkoutIssue=cartProblem?.issue??null;
  const validationError=cart.lines.length===0?'':cart.customer&&!activeCustomer?text('The selected customer is unavailable. Select an active Customer.','বাছা ক্রেতা পাওয়া যাচ্ছে না। সক্রিয় ক্রেতা বাছুন।'):issueText(checkoutIssue);
  const [mobileTab, setMobileTab] = useState<'cart' | 'checkout'>('cart');
  const [editingLineKey, setEditingLineKey] = useState<string | null>(null);
  const [editingInitialTab, setEditingInitialTab] = useState<PosEditTab | undefined>(undefined);
  const [errorLineKey, setErrorLineKey] = useState<string | null>(null);
  const [lastAddedViaKeyboard, setLastAddedViaKeyboard] = useState(false);
  const [createProductOpen, setCreateProductOpen] = useState(false);
  useEffect(() => {
    if (!cartProblem?.lineKey) {
      setErrorLineKey(null);
      return;
    }
    if (!cart.lines.some((l) => l.key === cartProblem.lineKey)) setErrorLineKey(null);
  }, [cartProblem?.lineKey, cart.lines]);
  const handleAddProduct = useCallback((product: import('../types/erp').Product, meta?: { viaKeyboard?: boolean }) => {
    setLastAddedViaKeyboard(Boolean(meta?.viaKeyboard));
    cart.addProduct(product);
  }, [cart.addProduct]);
  const handleCreateProduct = async (product: import('../types/erp').Product, opening?: ProductOpeningMeta) => {
    const createdNow = Date.now();
    let finalProduct: import('../types/erp').Product = {
      ...product,
      createdAtMs: product.createdAtMs ?? createdNow,
      createdAt: product.createdAt ?? new Date(createdNow).toISOString(),
    };
    if (isSherErpLiveModeActive()) {
      const res = await persistSherErpProductCreate(product);
      if (!res.ok) {
        const msg = res.message || text('Could not save product on server.', 'সার্ভারে পণ্য সংরক্ষণ করা যায়নি।');
        toast.error(msg);
        throw new Error(msg);
      }
      const realId = res.data?.id || res.data?.productId;
      if (realId) finalProduct = { ...finalProduct, id: realId };
    }
    createPreviewProduct(finalProduct, opening);
    handleAddProduct(finalProduct);
    setCreateProductOpen(false);
    toast.success(text(`${finalProduct.name} added to catalog & cart`, `${finalProduct.name} পণ্য তালিকা ও কার্টে যোগ হয়েছে`));
  };
  const handleEditLine = useCallback((key: string | null, tab?: PosEditTab) => {
    setEditingLineKey(key);
    setEditingInitialTab(tab);
  }, []);
  const handleWarningJump = useCallback(() => {
    if (cartProblem?.lineKey) {
      setMobileTab('cart');
      setErrorLineKey(cartProblem.lineKey);
      const isPhone = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
      if (isPhone) {
        setEditingLineKey(cartProblem.lineKey);
        setEditingInitialTab(cartProblem.tab);
      } else {
        window.requestAnimationFrame(() => {
          const row = document.querySelector<HTMLElement>(`[data-line-key="${cartProblem.lineKey}"]`);
          row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          const targetInput = row?.querySelector<HTMLInputElement>('input:not([disabled])');
          targetInput?.focus();
          targetInput?.select();
        });
      }
      return;
    }
    setMobileTab('checkout');
    window.requestAnimationFrame(() => paidRef.current?.focus());
  }, [cartProblem]);
  const checkoutStartedAtRef = useRef<number | null>(null);
  const beginReview=()=>{
    if(validationError){toast.error(validationError);return;}
    if(cart.totals.total<=0||(cart.totals.due>0&&!cart.customer&&!(cart.customerDetails.name.trim()&&cart.customerDetails.phone.trim())))return;
    checkoutStartedAtRef.current = Date.now();
    trackUxEvent('pos_checkout_started', { itemCount: cart.lines.length });
    openSaleReview();
  };
  const activeEditInvoiceNo = sourceInvoice?.invoice ?? (editing && sourceInvoiceNo ? sourceInvoiceNo : '');
  const invoice = editing && activeEditInvoiceNo ? activeEditInvoiceNo : `INV-${String(invoiceNo).padStart(6, '0')}`;
  const pageTitle = handoffOrder?'Online order · POS preview':editing
    ? 'Edit sale'
    : duplicating
      ? 'Duplicate sale'
      : editingDraft
        ? 'Edit draft'
        : duplicatingDraft
          ? 'Duplicate draft'
          : continuingDraft
            ? 'Continue draft'
            : templateContext
              ? 'Template sale'
              : 'New sale';
  const pageTitleBn = handoffOrder?'অনলাইন অর্ডার':editing
    ? 'বিক্রি সম্পাদনা'
    : duplicating
      ? 'বিক্রি কপি'
      : editingDraft
        ? 'খসড়া সম্পাদনা'
        : duplicatingDraft
          ? 'খসড়া কপি'
          : continuingDraft
            ? 'খসড়া চালিয়ে যান'
            : templateContext
              ? 'টেমপ্লেট বিক্রি'
              : 'নতুন বিক্রি';

  useEffect(() => {
    if (!sourceInvoice || (!editing && !duplicating)) {
      if ((!sourceDraft || !draftContext) && (!sourceTemplate || !templateContext) && !incomingOrderId && !partyContext) loadedSource.current = null;
      return;
    }
    const sourceKey = `${sourceMode}:${sourceInvoice.invoice}`;
    if (loadedSource.current === sourceKey) return;
    loadedSource.current = sourceKey;
    cart.setLines(cartFromInvoice(sourceInvoice, editing));
    const sourceParty = sourceInvoice.partyId ? parties.find((party) => party.id === sourceInvoice.partyId) ?? null : null;
    cart.setCustomer(sourceParty);
    cart.setCustomerDetails({
      name: sourceInvoice.party === 'Walk-in customer' ? '' : sourceInvoice.party,
      phone: sourceInvoice.phone ?? sourceParty?.phone ?? '',
      guardianName: sourceInvoice.guardianName ?? '',
      address: sourceInvoice.address ?? sourceParty?.area ?? ''
    });
    cart.setDiscount(sourceInvoice.discount ? String(sourceInvoice.discount) : '');
    cart.setDiscountMode('amount');
    cart.setPayments(editing ? paymentsFromInvoice(sourceInvoice) : [makePosPaymentRow()]);
    setKeepExcessAsAdvance(false);
  }, [cart.setCustomer, cart.setCustomerDetails, cart.setDiscount, cart.setDiscountMode, cart.setLines, cart.setPayments, draftContext, duplicating, editing, partyContext, sourceDraft, sourceInvoice, sourceMode, sourceTemplate, templateContext]);

  // Rule 7A + 10A + 11a: Hydrate authoritative server snapshot when editing a live V2 invoice
  useEffect(() => {
    if (!isSherErpLiveModeActive() || sourceMode !== 'edit' || !sourceInvoiceNo) {
      setEditServerMeta(null);
      return;
    }
    let cancelled = false;
    void fetchSherErpSaleForUpdate(sourceInvoiceNo).then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      const snap = res.data;
      setEditServerMeta({
        invoiceId: snap.invoiceId,
        activeReturnBatchIds: snap.activeReturnBatchIds ?? [],
        originalSessionClosed: snap.originalSessionClosed === true,
      });
      if (Array.isArray(snap.items) && snap.items.length > 0) {
        const catalog = getProductImportPreviewSnapshot().products;
        const hydratedLines: CartLine[] = snap.items.flatMap((item, idx) => {
          const prod = catalog.find((p) => p.id === item.productId);
          if (!prod) return [];
          return [{
            key: `edit-srv-${snap.invoiceId}-${item.lineNumber ?? idx + 1}`,
            product: prod,
            qty: String(item.quantity),
            secondaryQty: '',
            unit: item.unit || prod.unit,
            price: String(item.unitPrice),
            lotId: item.lotId || undefined,
            alreadyReturnedQty: typeof item.alreadyReturnedQty === 'number' ? item.alreadyReturnedQty : 0,
            serials: item.serialNumber ? [item.serialNumber] : [],
            historicalUnitCost: item.unitCost,
          }];
        });
        if (hydratedLines.length > 0) cart.setLines(hydratedLines);
      }
      if (snap.customerId) {
        const matchedParty = availableParties().find((p) => p.id === snap.customerId) ?? null;
        if (matchedParty) cart.setCustomer(matchedParty);
      }
      cart.setCustomerDetails({
        name: snap.customerName === 'Walk-in Customer' || snap.customerName === 'Walk-in customer' ? '' : snap.customerName,
        phone: snap.customerPhone || '',
        guardianName: '',
        address: snap.customerAddress || '',
      });
      if (typeof snap.discount === 'number') {
        cart.setDiscount(snap.discount > 0 ? String(snap.discount) : '');
        cart.setDiscountMode('amount');
      }
      if (Array.isArray(snap.payments) && snap.payments.length > 0) {
        cart.setPayments(snap.payments.map((p, idx) => ({
          id: `edit-pay-${idx + 1}`,
          method: (p.method as PosPaymentRow['method']) || 'Cash',
          account: p.account || p.method || 'Cash counter',
          amount: String(p.amount),
        })));
      }
    });
    return () => { cancelled = true; };
  }, [sourceMode, sourceInvoiceNo]);

  useEffect(() => {
    if (!sourceDraft || !draftContext) return;
    const sourceKey = `${sourceMode}:${sourceDraft.id}`;
    if (loadedSource.current === sourceKey) return;
    loadedSource.current = sourceKey;
    cart.setLines(cartFromPreset(sourceDraft.lines,previewCatalog));
    const matches=availableParties().filter(p=>p.roles.includes('Customer')&&p.status!=='Inactive'&&
      (sourceDraft.customerId?p.id===sourceDraft.customerId:p.name===sourceDraft.customer));
    const sourceParty=matches.length===1?matches[0]:null;
    cart.setCustomer(sourceParty);
    cart.setCustomerDetails(sourceDraft.customerDetails ?? {
      name: sourceDraft.customer ?? sourceParty?.name ?? '',
      phone: sourceParty?.phone ?? '',
      guardianName: '',
      address: sourceParty?.area ?? ''
    });
    cart.setDiscount(sourceDraft.discount??'');
    cart.setDiscountMode(sourceDraft.discountMode??'amount');
    cart.setPayments(duplicatingDraft ? [makePosPaymentRow()] : paymentsFromDraft(sourceDraft));
    setInstallmentMode(sourceDraft.installment?'Installment':'Regular');
    setInstallmentCount(sourceDraft.installment?.count??6);
    if(sourceDraft.installment){
      setFirstInstallmentDue(sourceDraft.installment.firstDueDate);
      setInstallmentRows(sourceDraft.installment.schedule.map(row=>({...row})));
    }else setInstallmentRows([]);
  }, [cart.setCustomer, cart.setCustomerDetails, cart.setDiscount, cart.setDiscountMode, cart.setLines, cart.setPayments, draftContext, duplicatingDraft, sourceDraft, sourceMode, previewCatalog]);

  const restoreTemplate=useCallback((template:SaleTemplate)=>{
    cart.setLines(cartFromPreset(template.lines,previewCatalog));
    const matches=availableParties().filter(party=>party.roles.includes('Customer')&&party.status!=='Inactive'&&
      (template.customerId?party.id===template.customerId:party.name===template.customer));
    const sourceParty=matches.length===1?matches[0]:null;
    cart.setCustomer(sourceParty);
    cart.setCustomerDetails({
      name: template.customer ?? sourceParty?.name ?? '',
      phone: sourceParty?.phone ?? '',
      guardianName: '',
      address: sourceParty?.area ?? ''
    });
    cart.setDiscount('');
    cart.setDiscountMode('amount');
    cart.setPayments([makePosPaymentRow()]);
  },[cart.setCustomer,cart.setCustomerDetails,cart.setDiscount,cart.setDiscountMode,cart.setLines,cart.setPayments,previewCatalog]);

  useEffect(() => {
    if (!sourceTemplate || !templateContext) return;
    const sourceKey = `${sourceMode}:${sourceTemplate.id}`;
    if (loadedSource.current === sourceKey) return;
    loadedSource.current = sourceKey;
    restoreTemplate(sourceTemplate);
  }, [sourceMode, sourceTemplate, templateContext, restoreTemplate]);

  useEffect(() => {
    if (!partyContext || !sourcePartyId) return;
    const sourceParty = availableParties().find((party) => party.id === sourcePartyId && party.roles.includes('Customer') && party.status !== 'Inactive');
    if (!sourceParty) return;
    const sourceKey = `party-profile:${sourceParty.id}`;
    if (loadedSource.current === sourceKey) return;
    loadedSource.current = sourceKey;
    cart.setCustomer(sourceParty);
    cart.setCustomerDetails({name:sourceParty.name,phone:sourceParty.phone,guardianName:'',address:sourceParty.area});
  }, [cart.setCustomer, cart.setCustomerDetails, partyContext, sourcePartyId]);

  useEffect(() => {
    if(!incomingOrderId)return;
    const sourceKey='online-order:'+incomingOrderId;
    if(loadedSource.current===sourceKey)return;
    try{
      const handoff=preparePosHandoff(incomingOrderId,previewCatalog);
      loadedSource.current=sourceKey;
      cart.setLines(handoff.lines.map(l=>{
        const product=previewCatalog.find(p=>p.id===l.productId)!;
        return {key:l.key,product,qty:l.qty,secondaryQty:l.secondaryQty,
          unit:l.unit,price:l.price,serials:[],
          ...(product.kind==='Bundle'?{bundleRevision:l.bundleRevision,bundleRecipeSignature:l.bundleRecipeSignature}: {})};
      }));
      const matchingParty=handoff.partyId?parties.find(p=>p.id===handoff.partyId)??null:null;
      cart.setCustomer(matchingParty);
      cart.setCustomerDetails({name:handoff.customerName,phone:handoff.phone,guardianName:'',address:handoff.address});
      cart.setDiscount(handoff.discount?String(handoff.discount):'');
      cart.setDiscountMode('amount');
      cart.setPayments([makePosPaymentRow()]);
    }catch(e){toast.error(e instanceof Error?e.message:'Online order handoff unavailable.');navigate('/app/online-sales',{replace:true,state:null});}
  },[incomingOrderId,cart.setCustomer,cart.setCustomerDetails,cart.setDiscount,cart.setDiscountMode,cart.setLines,cart.setPayments,navigate]);

  /** UI-only component validation; never mutates stock, ledger or cash. */
  const verifyBundleCart=()=>{
    if(!cart.lines.some(line=>line.product.kind==='Bundle'))return null;
    for(const line of cart.lines.filter(l=>l.product.kind==='Bundle')){
      const latest=getBundleVersion(line.product.id);
      if(!latest||latest.revision!==line.bundleRevision||
       JSON.stringify(latest.components)!==line.bundleRecipeSignature){
        toast.error(text('Package recipe changed','প্যাকেজের পণ্য বদলেছে'),{
         description:text(`${line.product.name}: remove and add the package again to confirm the latest contents.`,`${line.product.name}: নতুন পণ্য যাচাই করতে প্যাকেজ সরিয়ে আবার যোগ করুন।`)
        });
        return null;
      }
    }
    const expanded=expandCartStockDemand(cart.lines,previewCatalog,(id,revision)=>getBundleVersion(id,revision));
    if(expanded.errors.length){
      toast.error(text('Use whole Sets and valid quantities','পূর্ণ Set ও সঠিক পরিমাণ দিন'),{description:expanded.errors[0]});
      return null;
    }
    const allLots=availableStockLots();
    const sources=Object.fromEntries(cart.lines.flatMap(line=>line.product.kind==='Bundle'
      ?Object.entries(line.bundleSources??{}).map(([id,choice])=>[componentSourceKey(line.key,id),choice])
      :line.stockSource?[[componentSourceKey(line.key,line.product.id),line.stockSource]]:[]));
    const serials=Object.fromEntries(cart.lines.flatMap(line=>line.product.kind==='Bundle'
      ?Object.entries(line.bundleSerials??{}).map(([id,values])=>[componentSourceKey(line.key,id),values])
      :line.serials.length?[[componentSourceKey(line.key,line.product.id),line.serials]]:[]));
    const soldSerials=salesInvoices.flatMap(item=>item.lines.flatMap(line=>line.serials??[]));
    const planned=planComponentFulfillment(expanded.demands,previewCatalog,allLots,
      {sources,serials,soldSerials});
    if(planned.errors.length){
      toast.error(text('Review package components','প্যাকেজের পণ্য যাচাই করুন'),{
       description:planned.errors[0]+text(' · Choose shortage source or required serials inside the package.',' · প্যাকেজের ভেতরে ঘাটতির উৎস বা প্রয়োজনীয় সিরিয়াল বাছুন।')
      });
      return null;
    }
    return planned;
  };
  const openSaleReview=()=>{
    if(cart.lines.some(line=>line.product.kind==='Bundle')&&!verifyBundleCart())return;
    if(installmentMode==='Installment'){
      const issues=validateInstallmentDraft({
        customerId:cart.customer?.id,customerName:cart.customer?.name??cart.customerDetails.name,
        phone:cart.customer?.phone??cart.customerDetails.phone,
        totalPaisa:installmentTotalPaisa,downPaymentPaisa:installmentDownPaisa,schedule:installmentRows
      });
      if(issues.length){toast.error(posPresentationError(issues[0],text));return;}
    }
    setReviewSaleOpen(true);
  };

  const complete = async (overrideOpts?: {
    readonly linkExistingPartyId?: string;
    readonly allowDuplicatePhone?: boolean;
    readonly keepExcessAsAdvanceOverride?: boolean;
    readonly confirmNonCashOverpaymentCashChange?: boolean;
    readonly closedSessionEditReason?: string;
  }) => {
    const latest=getPartyPreviewSnapshot();
    const selected=latest.parties.find(p=>p.id===cart.customer?.id&&p.roles.includes('Customer')&&p.status!=='Inactive');
    const credit=selected?customerSettlementAsOf(latest.sources,selected.id,businessToday()).refundableCredit:0;
    const liveAccountsForValidation = isSherErpLiveModeActive()
      ? buildLivePosAccountsMap(getMoneyAccountsSnapshot().accounts)
      : posPaymentAccountsByMethod;
    const issue=findFirstPosCheckoutProblem({...cart,total:cart.totals.total,customerId:selected?.id,availableCredit:credit},liveAccountsForValidation)?.issue??null;
    if(issue||(cart.customer&&!selected)){toast.error(issueText(issue)||text('Select an active Customer.','সক্রিয় ক্রেতা বাছুন।'));return;}

    const hasBundle=cart.lines.some(line=>line.product.kind==='Bundle');
    const bundleReservation=hasBundle?verifyBundleCart():null;
    if(hasBundle&&!bundleReservation)return;
    const t = cart.totals;
    const requireCustomerForDue = settingsState.sections.money.requireCustomerForDue !== false;
    const hasCreditCustomer = Boolean(cart.customer || (cart.customerDetails.name.trim() && cart.customerDetails.phone.trim()));
    if (t.total === 0) return;
    if (t.due > 0 && requireCustomerForDue && !hasCreditCustomer) {
      toast.error(text('Select a customer or enter customer name & phone for due sales.', 'বাকি বিক্রির জন্য ক্রেতা বাছুন অথবা ক্রেতার নাম ও ফোন দিন।'));
      return;
    }

    const allocated=allocatePosStock(cart.lines.filter(l=>l.product.kind!=='Bundle').map(l=>({key:l.key,product:l.product,
      requestedBaseQty:saleLineBaseQty(l),
      choice:l.stockSource})),stockLots);
    const unresolvedShortageLine=cart.lines.find(line=>(allocated.find(a=>a.key===line.key)?.needsSourceBaseQty??0)>0);
    if (unresolvedShortageLine) {
      const shortage=allocated.find(a=>a.key===unresolvedShortageLine.key)?.needsSourceBaseQty??0;
      toast.error(text('Choose stock shortage handling','স্টক ঘাটতির ব্যবস্থা বাছুন'), {
        description: text(`${unresolvedShortageLine.product.name}: resolve ${shortage} ${unresolvedShortageLine.product.unit} shortage before completing the sale.`,`${unresolvedShortageLine.product.name}: বিক্রি শেষ করার আগে ${shortage} ${unresolvedShortageLine.product.unit} ঘাটতির ব্যবস্থা করুন।`)
      });
      return;
    }

    const fractionalRequiredLine = cart.lines.find((line) => {
      const baseQty = saleLineBaseQty(line);
      return line.product.serialTracking === 'Required' && !Number.isInteger(baseQty);
    });
    if (fractionalRequiredLine) {
      toast.error(text('Whole quantity required','পূর্ণ পরিমাণ প্রয়োজন'), { description: text(`${fractionalRequiredLine.product.name} uses Required serial tracking.`,`${fractionalRequiredLine.product.name} এর সিরিয়াল প্রয়োজন।`) });
      return;
    }

    const soldOutsideEditedInvoice = salesInvoices
      .filter((invoiceItem) => !editing || invoiceItem.invoice !== sourceInvoice?.invoice)
      .flatMap((invoiceItem) => invoiceItem.lines.flatMap((line) => line.serials ?? []));
    const reusedSoldSerial = cart.lines.flatMap((line) => line.serials).find((serial) => soldOutsideEditedInvoice.includes(serial));
    if (reusedSoldSerial) {
      toast.error(text('Serial already sold','সিরিয়াল আগে বিক্রি হয়েছে'), { description: reusedSoldSerial });
      return;
    }

    const allSelectedSerials = cart.lines.flatMap((line) => line.serials);
    const duplicateSelected = duplicateSerials(allSelectedSerials);
    if (duplicateSelected.length) {
      toast.error(text('Duplicate serial selected','একই সিরিয়াল আবার বাছা হয়েছে'), { description: duplicateSelected[0] });
      return;
    }

    const tooManySerialsLine = cart.lines.find((line) => {
      const baseQty = saleLineBaseQty(line);
      return line.serials.length > Math.ceil(baseQty);
    });
    if (tooManySerialsLine) {
      toast.error(text('Too many serials selected','প্রয়োজনের বেশি সিরিয়াল বাছা হয়েছে'), { description: text(`${tooManySerialsLine.product.name}: reduce serials or increase quantity.`,`${tooManySerialsLine.product.name}: সিরিয়াল কমান বা পরিমাণ বাড়ান।`) });
      return;
    }

    const missingSerialLine = cart.lines.find((line) => {
      const baseQty = saleLineBaseQty(line);
      const required = requiredSerialCount(line.product, baseQty);
      return required > 0 && line.serials.length !== required;
    });
    if (missingSerialLine) {
      const required = requiredSerialCount(missingSerialLine.product,saleLineBaseQty(missingSerialLine));
      toast.error(text('Serial numbers required','সিরিয়াল নম্বর প্রয়োজন'), { description: text(`${missingSerialLine.product.name}: ${missingSerialLine.serials.length}/${required} selected`,`${missingSerialLine.product.name}: ${required}টির মধ্যে ${missingSerialLine.serials.length}টি বাছা হয়েছে`) });
      return;
    }
    const activePayments = cart.payments.filter((payment) => (parseFloat(payment.amount) || 0) > 0);
    if(installmentMode==='Installment'){
      try{
        const lines=cart.lines.map(row=>{
          return {key:row.key,productId:row.product.id,
            amountPaisa:Math.round(saleLineTotal(row)*100)};
        });
        const amounts=allocateNegotiatedInvoiceLines(lines.map(({key,amountPaisa})=>({key,amountPaisa})),installmentTotalPaisa);
        const created=recordInstallmentPreview({
          operationId:'installment-preview:'+invoice,
          invoiceReference:invoice,
          customerId:cart.customer!.id,
          customerName:cart.customer!.name,
          totalPaisa:installmentTotalPaisa,downPaymentPaisa:installmentDownPaisa,
          schedule:installmentRows.map(row=>({...row})),
          lineSnapshot:amounts.map(row=>({
            key:row.key,productId:lines.find(line=>line.key===row.key)!.productId,
            amountPaisa:row.amountPaisa
          })),
          historicalLines:createHistoricalInstallmentLines(cart.lines,amounts,{
            bundleSnapshot:line=>{
              if(line.product.kind!=='Bundle'||!line.bundleRevision)return undefined;
              const recipe=getBundleVersion(line.product.id,line.bundleRevision);
              if(!recipe)throw new Error('Selected package revision has no historical source.');
              return createBundleSaleSnapshot(line,recipe,previewCatalog);
            }
          }),
          paymentSnapshot:activePayments.map(row=>({
            method:row.method,account:row.account,
            amountPaisa:Math.round((parseFloat(row.amount)||0)*100)
          }))
        });
        setCompletedInstallment(created);
        setCompletedReceipts(listInstallmentReceipts(created.id));
        setCompletedLifecycle(listInstallmentLifecycleEvents(created.id));
      }catch(error){
        toast.error(error instanceof Error?error.message:text('Installment preview could not be saved.','কিস্তির প্রিভিউ রাখা যায়নি।'));
        return;
      }
    }else {setCompletedInstallment(null);setCompletedReceipts([]);setCompletedLifecycle([]);}
    const remainingLots=stockLots.map(lot=>({...lot}));
    const completedPayload: CompletedSale = {
      invoice,
      dateTime: editing && sourceInvoice
        ? [sourceInvoice.date, sourceInvoice.time].filter(Boolean).join(', ') || currentReceiptDateTime()
        : currentReceiptDateTime(),
      customer: cart.customerDetails.name.trim() || cart.customer?.name || undefined,
      customerPhone: cart.customerDetails.phone.trim() || undefined,
      guardianName: cart.customerDetails.guardianName.trim() || undefined,
      customerAddress: cart.customerDetails.address.trim() || undefined,
      lines: cart.lines.map((l) => {
        const baseQty = saleLineBaseQty(l);
        const ownBaseQty=l.product.kind==='Bundle'?0:allocated.find(a=>a.key===l.key)?.ownBaseQty??0;
        const shortage=Math.max(0,baseQty-ownBaseQty);
        const vendorBlendedCost = l.stockSource?.mode === 'Vendor' && l.stockSource.unitCost!==null
          ? blendedVendorUnitCost(baseQty,ownBaseQty,l.product.purchasePrice,l.stockSource.unitCost)
          : undefined;
        const allocatedLots=l.product.kind==='Bundle'||l.product.kind==='Service'?undefined:
          bundleReservation?bundleReservation.allocations.filter(a=>a.sourceLineKey===l.key&&a.productId===l.product.id)
            .map(a=>({lotId:a.lotId,quantity:a.quantity})):allocateLotQuantity(l.product,remainingLots,ownBaseQty).allocations;
        for(const consumed of allocatedLots??[]){
          const lot=remainingLots.find(item=>item.id===consumed.lotId);
          if(lot)lot.available=Math.max(0,lot.available-consumed.quantity);
        }
        return {
          productId: l.product.id,
          name: l.product.name,
          nameBn:l.product.nameBn,
          sku:l.product.sku,
          unit: l.product.unit,
          returnableQuantity: baseQty,
          soldBaseQuantity: baseQty,
          unitSnapshot:freezeSaleLineProfile(l),
          unitQuantities:l.unitQuantities?structuredClone(l.unitQuantities):undefined,
          qty: saleLineDescription(l),
          unitNamesBn: freezeInvoiceUnitNames(saleLineDescription(l)),
          price: parseFloat(l.price) || 0,
          total: saleLineTotal(l),
          unitCost: l.product.kind==='Bundle'?undefined:l.stockSource?.mode==='Vendor' && l.stockSource.unitCost===null
            ? undefined : vendorBlendedCost ?? (editing ? (l.historicalUnitCost ?? l.product.purchasePrice) : l.product.purchasePrice),
          serials: l.serials,
          warranty: editing ? (l.historicalWarranty ?? warrantySnapshot(l.product)) : warrantySnapshot(l.product),
          stockSource: l.product.kind==='Bundle'?undefined:shortage > 0 ? l.stockSource : undefined,
          bundleSnapshot: l.product.kind==='Bundle'&&l.bundleRevision
            ?createBundleSaleSnapshot(l,getBundleVersion(l.product.id,l.bundleRevision)!,previewCatalog):undefined,
          tileRequest: l.tileRequest,
          tileSnapshot: l.tileSnapshot,
          ...(lotPricingMode === 'per_lot_price' && l.lotId ? { lotId: l.lotId } : {}),
          lotAllocations: allocatedLots
        };
      }),
      subtotal: t.subtotal,
      discount: t.discountAmt,
      rounding: t.rounding,
      branding: { ...settingsState.sections.business, showLogo: settingsState.sections.invoices.showLogo, footer: settingsState.sections.invoices.footer, design:structuredClone(settingsState.sections.invoices.design) },
      total: effectivePosTotals.total,
      paid: Math.min(effectivePosTotals.paidNum, effectivePosTotals.total),
      due: effectivePosTotals.due,
      method: activePayments.length > 1 ? 'Multiple' : activePayments[0]?.method ?? 'Cash',
      payments:activePayments.map(row=>{
        const matched = isSherErpLiveModeActive() && row.method !== 'Customer Credit'
          ? filterMoneyAccountsForMethod(getMoneyAccountsSnapshot().accounts, row.method as MoneyPaymentMethod)
              .find((a) => (row.accountId && a.id === row.accountId) || a.name === row.account || a.id === row.account)
          : undefined;
        const resolvedId = row.accountId || matched?.id || (row.method === 'Cash' && isSherErpLiveModeActive() ? CASH_DRAWER_ID : undefined);
        const resolvedBankId = row.method === 'Cash' || row.method === 'Customer Credit' ? undefined : (row.depositAccountId || resolvedId);
        return {
          id: row.id,
          method: row.method,
          account: matched?.name ?? row.account,
          amount: Number(row.amount),
          ...(resolvedId ? { accountId: resolvedId } : {}),
          ...(resolvedBankId ? { bankAccountId: resolvedBankId, depositAccountId: resolvedBankId } : {}),
        };
      }),
      change:effectivePosTotals.change,
      ...(localDeliveryEnabled && (localDelivery.deliveryManName.trim() || localDelivery.deliveryManPhone.trim() || deliveryCostNum > 0)
        ? {
            deliveryInfo: {
              deliveryManPayeeId: localDelivery.deliveryManPayeeId || undefined,
              deliveryManName: localDelivery.deliveryManName.trim() || undefined,
              deliveryManPhone: localDelivery.deliveryManPhone.trim() || undefined,
              deliveryCost: deliveryCostNum > 0 ? deliveryCostNum : undefined,
              deliveryCostMode: localDelivery.deliveryCostMode,
            },
            deliveryNoteLines: buildDeliveryPrintNotes(
              {
                deliveryManName: localDelivery.deliveryManName.trim() || undefined,
                deliveryManPhone: localDelivery.deliveryManPhone.trim() || undefined,
                deliveryCost: deliveryCostNum > 0 ? deliveryCostNum : undefined,
                deliveryCostMode: localDelivery.deliveryCostMode,
              },
              personal.language,
            ),
          }
        : {}),
    };
    const checkoutDurationMs = checkoutStartedAtRef.current !== null
      ? Math.max(0, Date.now() - checkoutStartedAtRef.current)
      : 0;
    const checkoutUxPayload = {
      durationMs: checkoutDurationMs,
      itemCount: cart.lines.length,
      paymentMethod: completedPayload.method,
    };
    if (isSherErpLiveModeActive()) {
      const livePayload = {
        ...completedPayload,
        customerId: cart.customer?.id,
        linkExistingPartyId: overrideOpts?.linkExistingPartyId,
        allowDuplicatePhone: overrideOpts?.allowDuplicatePhone,
        keepExcessAsAdvance: (overrideOpts?.keepExcessAsAdvanceOverride ?? keepExcessAsAdvance) && effectivePosTotals.change > 0,
        ...(overrideOpts?.confirmNonCashOverpaymentCashChange ? { confirmNonCashOverpaymentCashChange: true } : {}),
        ...(overrideOpts?.closedSessionEditReason ? { closedSessionEditReason: overrideOpts.closedSessionEditReason } : {}),
        tendered: effectivePosTotals.paidNum,
        requireCustomerForDue: requireCustomerForDue,
        ...(localDeliveryEnabled && (localDelivery.deliveryManName.trim() || localDelivery.deliveryManPhone.trim() || deliveryCostNum > 0)
          ? {
              delivery: {
                deliveryManPayeeId: localDelivery.deliveryManPayeeId || undefined,
                deliveryManName: localDelivery.deliveryManName.trim() || undefined,
                deliveryManPhone: localDelivery.deliveryManPhone.trim() || undefined,
                deliveryCost: deliveryCostNum > 0 ? deliveryCostNum : 0,
                deliveryCostMode: localDelivery.deliveryCostMode,
                saveDeliveryManAsPayee: localDelivery.saveDeliveryManAsPayee,
              },
            }
          : {}),
      };
      const res = editing && activeEditInvoiceNo
        ? await persistSherErpSaleUpdate(activeEditInvoiceNo, livePayload)
        : await persistSherErpPosSale(livePayload);
      if (!res.ok) {
        if (res.code === 'duplicate-phone' && res.data?.match) {
          setDuplicatePhoneMatch(res.data.match);
          return;
        }
        if (res.code === 'NON_CASH_OVERPAYMENT_CONFIRM_REQUIRED') {
          setNonCashOverpaymentPrompt({
            excessAmount: effectivePosTotals.change,
            message: res.message || text('Non-cash payment exceeds invoice total. Choose whether to keep the excess as Customer Advance or return cash change.', 'নন-ক্যাশ পেমেন্ট বিলের চেয়ে বেশি হয়েছে। অতিরিক্ত টাকা অগ্রিম জমা রাখবেন নাকি নগদ ফেরত দেবেন তা বাছুন।'),
          });
          return;
        }
        if (res.code === 'CLOSED_SESSION_EDIT_REASON_REQUIRED') {
          setClosedSessionEditPrompt({
            message: res.message || text('This invoice belongs to a closed Cash Session. Enter a mandatory audit reason to post the edit adjustment into today’s Open Cash Session.', 'এই বিলটি বন্ধ ক্যাশ সেশনের। আজকের খোলা ক্যাশ সেশনে সমন্বয় করতে বাধ্যতামূলক কারণ লিখুন।'),
            reason: '',
          });
          return;
        }
        if (res.code === 'CUSTOMER_REQUIRED_FOR_DUE') {
          const msg = res.message || text('Select a customer or enter customer name & phone to keep a due balance.', 'বাকি রাখতে ক্রেতা বাছুন অথবা ক্রেতার নাম ও ফোন দিন।');
          toast.error(msg);
          return;
        }
        const msg = res.message || text('Could not save sale on server.', 'সার্ভারে বিক্রি সংরক্ষণ করা যায়নি।');
        toast.error(msg);
        throw new Error(msg);
      }
      setDuplicatePhoneMatch(null);
      setNonCashOverpaymentPrompt(null);
      setClosedSessionEditPrompt(null);
      if (typeof window !== 'undefined' && !editing) {
        clearPosAutoDraft(window.localStorage, autoDraftKey);
        setAutoDraftRestored(false);
      }
      const authoritativeInvoice = res.data?.invoiceId || completedPayload.invoice;
      const authoritativeCustomerId = res.data?.customerId || cart.customer?.id;
      if (installmentMode === 'Installment' && !editing && authoritativeCustomerId && installmentRows.length > 0) {
        const instRes = await postSherErpInstallmentAction(
          '/api/owner/installments',
          buildCreateInstallmentPayload({
            invoiceId: authoritativeInvoice,
            customerId: authoritativeCustomerId,
            cashTotal: effectivePosTotals.total,
            downPayment: effectivePosTotals.paidNum,
            firstDueDate: firstInstallmentDue || installmentRows[0]?.dueDate || businessToday(),
            schedule: installmentRows,
          }),
        );
        if (!instRes.ok) {
          toast.error(
            instRes.message ||
              text(
                'Sale saved, but installment agreement could not be created on server.',
                'বিক্রি সংরক্ষিত হয়েছে, কিন্তু কিস্তি চুক্তি সার্ভারে তৈরি করা যায়নি।',
              ),
          );
        }
        await refreshSherErpInstallments();
        const synced = listInstallmentPreviews().find((a) => a.invoiceReference === authoritativeInvoice);
        if (synced) {
          setCompletedInstallment(synced);
          setCompletedReceipts(listInstallmentReceipts(synced.id));
          setCompletedLifecycle(listInstallmentLifecycleEvents(synced.id));
        }
      }
      checkoutStartedAtRef.current = null;
      trackUxEvent('pos_checkout_completed', checkoutUxPayload);
      triggerCompleteSuccess();
      setCompletedCustomerId(authoritativeCustomerId);
      setPrePrintCourierName('');
      setPrePrintBookingMemoNo('');
      setPrePrintDeliveryAddress(completedPayload.customerAddress || '');
      setPrePrintInvoiceNote('');
      setReceiptSmsOpen(false);
      setCompleted({ ...completedPayload, invoice: authoritativeInvoice });
      void invalidateSherErpDomains(['bank', 'cash', 'sales', 'parties', 'dashboard']);
      return;
    }
    checkoutStartedAtRef.current = null;
    trackUxEvent('pos_checkout_completed', checkoutUxPayload);
    notifySherErpSaleCompleted({ ...completedPayload, customerId: cart.customer?.id });
    triggerCompleteSuccess();
    setCompletedCustomerId(cart.customer?.id);
    setPrePrintCourierName('');
    setPrePrintBookingMemoNo('');
    setPrePrintDeliveryAddress(completedPayload.customerAddress || '');
    setPrePrintInvoiceNote('');
    setReceiptSmsOpen(false);
    setCompleted(completedPayload);
  };

  const liveMode = isSherErpLiveModeActive();
  const { mode: sessionMode, snapshot: sessionSnapshot } = useSession();
  const autoDraftShopId = sessionSnapshot.status === 'authenticated' ? sessionSnapshot.shopId : 'preview';
  const autoDraftUserId = sessionSnapshot.status === 'authenticated' ? sessionSnapshot.userId : 'guest';
  const autoDraftKey = buildPosAutoDraftKey(autoDraftShopId, autoDraftUserId);
  const canAutoDraft = !editing && !duplicating && !draftContext && !templateContext && !incomingOrderId && !partyContext;

  // Rule 15A: Restore crash-safe localStorage auto-draft once on fresh POS load
  useEffect(() => {
    if (autoDraftInitRef.current || !canAutoDraft || typeof window === 'undefined') return;
    autoDraftInitRef.current = true;
    const saved = readPosAutoDraft(window.localStorage, autoDraftKey);
    if (!saved) return;
    const catalog = getProductImportPreviewSnapshot().products;
    const restoredLines: CartLine[] = saved.lines.flatMap((item, idx) => {
      const prod = catalog.find((p) => p.id === item.productId);
      if (!prod) return [];
      return [{
        key: `autodraft-${idx + 1}-${item.productId}`,
        product: prod,
        qty: item.qty,
        secondaryQty: item.secondaryQty,
        unitQuantities: item.unitQuantities,
        unit: item.unit || prod.unit,
        price: item.price,
        lotId: item.lotId,
        serials: item.serials || [],
      }];
    });
    if (restoredLines.length === 0) return;
    cart.setLines(restoredLines);
    cart.setDiscount(saved.discount);
    cart.setDiscountMode(saved.discountMode);
    if (saved.payments.length > 0) {
      cart.setPayments(saved.payments.map((p) => ({
        id: p.id,
        method: (p.method as PosPaymentRow['method']) || 'Cash',
        account: p.account,
        amount: p.amount,
      })));
    }
    if (saved.customerId) {
      const matched = availableParties().find((p) => p.id === saved.customerId) ?? null;
      if (matched) cart.setCustomer(matched);
    }
    cart.setCustomerDetails(saved.customerDetails);
    setKeepExcessAsAdvance(Boolean(saved.keepExcessAsAdvance));
    setAutoDraftRestored(true);
  }, [autoDraftKey, canAutoDraft]);

  // Rule 15A: Auto-save active cart edits locally per (shopId, userId)
  useEffect(() => {
    if (!autoDraftInitRef.current || !canAutoDraft || typeof window === 'undefined') return;
    if (cart.lines.length === 0) {
      clearPosAutoDraft(window.localStorage, autoDraftKey);
      return;
    }
    writePosAutoDraft(window.localStorage, autoDraftKey, {
      savedAtMs: Date.now(),
      lines: cart.lines.map((l) => ({
        productId: l.product.id,
        qty: l.qty,
        secondaryQty: l.secondaryQty,
        unitQuantities: l.unitQuantities,
        unit: l.unit,
        price: l.price,
        lotId: l.lotId,
        serials: l.serials,
      })),
      discount: cart.discount,
      discountMode: cart.discountMode,
      payments: cart.payments.map((p) => ({ id: p.id, method: p.method, account: p.account, amount: p.amount })),
      customerId: cart.customer?.id,
      customerDetails: cart.customerDetails,
      keepExcessAsAdvance,
    });
  }, [autoDraftKey, canAutoDraft, cart.customer?.id, cart.customerDetails, cart.discount, cart.discountMode, cart.lines, cart.payments, keepExcessAsAdvance]);
  const isStaffSession =
    sessionMode === 'shererp' &&
    sessionSnapshot.status === 'authenticated' &&
    sessionSnapshot.features.includes('staff-rbac');
  const canReturnCompletedSale =
    !isStaffSession || sessionSnapshot.permissions.includes('sale.return.create');
  const canVoidCompletedSale =
    sessionMode === 'shererp' &&
    sessionSnapshot.status === 'authenticated' &&
    (!isStaffSession || sessionSnapshot.permissions.includes('sale.invoice.void'));
  const {
    state: devicePrintersState,
    resolveForPaper: resolveDevicePrinterForPaper,
  } = useDevicePrinters();
  const defaultPrintPaper = resolvePosDefaultPaper(
    settingsState.sections.invoices.design?.paper || settingsState.sections.invoices.paper,
    devicePrintersState,
  );
  const secondaryPrintPapers = otherPrintPapers(defaultPrintPaper);
  const paperBtnLabel = (paper: 'A4' | '80 mm' | '58 mm') =>
    paper === '80 mm' ? '80mm' : paper === '58 mm' ? '58mm' : 'A4';
  const posBiz = settingsState.sections.business;
  const posShopName = personal.language === 'Bangla'
    ? (posBiz.nameBn || posBiz.name || 'HisabIQ')
    : (posBiz.name || 'HisabIQ');
  const posShopPhone = posBiz.phone || '';
  const printSaleReceipt = (
    sale: CompletedSale,
    paperOverride?: 'A4' | '80 mm' | '58 mm',
  ) => {
    const effectivePaper = resolveDefaultPrintPaper(defaultPrintPaper, paperOverride);
    const targetPrinter = resolveDevicePrinterForPaper(effectivePaper);
    const directHook = getDirectPrintTransportHook();
    const dueSnap = lookupCustomerDueSnapshot(completedCustomerId, sale.customer);
    const previousDue = Math.max(0, Math.round((dueSnap.due - (sale.due || 0)) * 100) / 100);
    const preparedReceipt = appendCustomerDueReminderToReceipt(
      { ...sale, language: personal.language },
      {
        isWalkIn: !completedCustomerId && (!sale.customer || /^walk[-\s]?in/i.test(sale.customer.trim())),
        previousDue,
        currentCustomerDue: Math.max(dueSnap.due, sale.due || 0),
        customerCredit: dueSnap.credit,
        showMultiRoleBalance: Boolean(settingsState.sections.invoices.showMultiRoleBalanceOnReceipts),
        multiRoleBalances: dueSnap.multiRoleBalances,
      },
    );
    if (directHook && targetPrinter && targetPrinter.transport !== 'system') {
      void directHook(targetPrinter, { sale: { ...sale, deliveryNoteLines: preparedReceipt.deliveryNoteLines }, paper: effectivePaper, language: personal.language })
        .then((handled) => {
          if (handled) return;
          return import('../components/brand/printReceipt').then(({ printReceipt }) => {
            const ok = printReceipt(
              preparedReceipt,
              undefined,
              { liveMode, paperOverride: effectivePaper },
            );
            if (!ok) {
              toast.error(text('Could not open the print document. Try again.', 'প্রিন্ট ডকুমেন্ট খোলা যায়নি। আবার চেষ্টা করুন।'));
            }
          });
        })
        .catch(() => {
          toast.error(text('Could not open the print document. Try again.', 'প্রিন্ট ডকুমেন্ট খোলা যায়নি। আবার চেষ্টা করুন।'));
        });
      return;
    }
    void import('../components/brand/printReceipt')
      .then(({ printReceipt }) => {
        const ok = printReceipt(
          preparedReceipt,
          undefined,
          { liveMode, paperOverride: effectivePaper },
        );
        if (!ok) {
          toast.error(text('Could not open the print document. Try again.', 'প্রিন্ট ডকুমেন্ট খোলা যায়নি। আবার চেষ্টা করুন।'));
        }
      })
      .catch(() => {
        toast.error(text('Could not open the print document. Try again.', 'প্রিন্ট ডকুমেন্ট খোলা যায়নি। আবার চেষ্টা করুন।'));
      });
  };
  const printCompletedReceipt = (paperOverride?: 'A4' | '80 mm' | '58 mm') => {
    if (!completed) return;
    printSaleReceipt(completed, paperOverride);
  };

  useEffect(() => {
    if (!completed || editing || !liveMode) return;
    const targetPrinter = resolveDevicePrinterForPaper(defaultPrintPaper);
    if (
      claimSaleAutoPrint({
        invoiceId: completed.invoice,
        isDraft: false,
        isPreview: !liveMode,
        printer: targetPrinter,
      })
    ) {
      printSaleReceipt(completed, defaultPrintPaper);
    }
  }, [completed, editing, liveMode, defaultPrintPaper]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      if (Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"],[data-slot="dialog-content"]'))
        .some(dialog => dialog.getClientRects().length)) return;
      if (e.key === 'F2') {
        e.preventDefault();
        setMobileTab('cart');
        window.requestAnimationFrame(() => searchRef.current?.focus());
      } else if (e.key === 'F8') {
        e.preventDefault();
        setMobileTab('checkout');
        window.requestAnimationFrame(() => paidRef.current?.focus());
      } else if (e.key === 'F9') {
        e.preventDefault();
        completeRef.current?.click();
      } else if (e.key === 'Enter') {
        const el = document.activeElement as HTMLElement | null;
        const tag = el?.tagName;
        const interactive =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          Boolean(el?.closest('button,a,[role="button"],[role="option"],[role="tab"],[contenteditable="true"]'));
        if (!interactive) {
          e.preventDefault();
          setMobileTab('cart');
          window.requestAnimationFrame(() => searchRef.current?.focus());
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const simulateVendorSources=()=>{
    if(!completed || editing || demoVendorInvoice===completed.invoice)return;
    try{
      const allocations=allocatePosStock(cart.lines.map(l=>({key:l.key,product:l.product,
       requestedBaseQty:saleLineBaseQty(l),
       choice:l.stockSource})),stockLots);
      const prepared=prepareVendorSalePreview(completed.invoice,allocations,cart.lines);
      if(!prepared.sources.length)throw new Error('No Vendor sourced shortage to simulate.');
      dispatchVendorPreview({type:'simulate-pos-sale',operationId:'vendor-demo:'+completed.invoice,
       sale:prepared.sale,sources:prepared.sources});
      setDemoVendorInvoice(completed.invoice);
      toast.success(text('Vendor source added to demo preview','ডেমো প্রিভিউতে ভেন্ডরের উৎস যোগ হয়েছে'),{description:text('Open Vendor Party to view Price pending. No real ledger, stock or cash posting.','দাম পরে নির্ধারণ দেখতে ভেন্ডর পার্টি খুলুন। আসল খাতা, স্টক বা ক্যাশে যোগ হয়নি।')});
    }catch(error){toast.error(error instanceof Error?error.message:text('Demo source could not be saved.','ডেমোর উৎস রাখা যায়নি।'));}
  };

  const holdCurrent = () => {
    if(validationError){triggerDraftError();toast.error(validationError);return;}
    setDrafts((d) => {
      const existing=draftContext&&!duplicatingDraft?sourceDraft:null;
      const saved:SalesDraft={
      id: existing?.id??`draft-${crypto.randomUUID()}`,
      label: existing?.label??`Draft #${16 + d.length - 2}`,
      customer: cart.customerDetails.name.trim() || cart.customer?.name,
      customerId:cart.customer?.id,
      discount:cart.discount,
      discountMode:cart.discountMode,
      customerDetails: { ...cart.customerDetails },
      payments: cart.payments
        .filter((payment) => (parseFloat(payment.amount) || 0) > 0)
        .map((payment) => ({
          id: payment.id,
          method: payment.method,
          amount: parseFloat(payment.amount),
          account: payment.account
        })),
      items: cart.lines.length,
      total: cart.totals.total,
      savedAt: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
      installment: installmentMode==='Installment'?{
        count:installmentCount,firstDueDate:firstInstallmentDue,schedule:installmentRows.map(row=>({...row}))
      }:undefined,
      lines: cart.lines.map((line) => ({
        productId: line.product.id,
        qty: line.qty,
        secondaryQty: line.secondaryQty,
        unitQuantities:line.unitQuantities?structuredClone(line.unitQuantities):undefined,
        unitSnapshot:line.unitQuantities?freezeSaleLineProfile(line):undefined,
        unit: line.unit,
        price: parseFloat(line.price) || 0,
        serials: line.serials,
        stockSource: line.stockSource,
        ...(line.product.kind==='Bundle'?{bundleRevision:line.bundleRevision,bundleRecipeSignature:line.bundleRecipeSignature,
          bundleSources:line.bundleSources,bundleSerials:line.bundleSerials}: {})
      }))
    };
      return existing?d.map(item=>item.id===existing.id?saved:item):[...d,saved];
    });
    cart.reset();
    setMobileTab('cart');
    setInstallmentMode('Regular');setInstallmentRows([]);
    triggerDraftSuccess();
    if(draftContext)navigate('/app/sales?tab=drafts');
    toast.success(text('Sale held as draft','বিক্রি খসড়ায় রাখা হয়েছে'));
  };

  const applySaleTemplate=(template:SaleTemplate)=>{
    // Update the cart here as well as the URL: selecting the same template twice must work.
    loadedSource.current=`template:${template.id}`;
    restoreTemplate(template);
    setInstallmentMode('Regular');
    setInstallmentRows([]);
    setPendingTemplate(null);
    navigate(`/app/pos?mode=template&template=${encodeURIComponent(template.id)}`,{state:null});
    toast.success(text('Template loaded. Review before confirming.', 'নমুনা আনা হয়েছে। নিশ্চিত করার আগে যাচাই করুন।'));
  };
  const selectSaleTemplate=(template:SaleTemplate)=>{
    const hasUnsavedSale=cart.lines.length>0||Boolean(cart.customer)||
      Object.values(cart.customerDetails).some(value=>value.trim().length>0)||
      cart.discount.trim().length>0||cart.payments.some(row=>row.amount.trim().length>0);
    if(hasUnsavedSale){setPendingTemplate(template);return;}
    applySaleTemplate(template);
  };

  const resume = (d: SalesDraft) => {
    loadedSource.current=null;
    setInstallmentMode(d.installment?'Installment':'Regular');
    setInstallmentCount(d.installment?.count??6);
    if(d.installment){
      setFirstInstallmentDue(d.installment.firstDueDate);
      setInstallmentRows(d.installment.schedule.map(row=>({...row})));
    }else setInstallmentRows([]);
    navigate(`/app/pos?mode=continue-draft&draft=${encodeURIComponent(d.id)}`);
    toast(text(`${d.label} resumed`,`${d.label} আবার খোলা হয়েছে`));
  };

  const newSale = () => {
    setReceiptSmsOpen(false);setCompletedCustomerId(undefined);
    setCompleted(null);setCompletedInstallment(null);setCompletedReceipts([]);setCompletedLifecycle([]);setReceiveInstallmentOpen(false);setReverseReceiptId(null);setDemoVendorInvoice(null);
    cart.reset();
    setInstallmentMode('Regular');setInstallmentRows([]);
    setInvoiceNo(reservePreviewInvoiceNumber);
    if (editing || duplicating || draftContext || templateContext || incomingOrderId || partyContext) navigate('/app/pos', { replace: true, state: null });
    setTimeout(() => searchRef.current?.focus(), 50);
  };
  const closeCompletedSale=()=>{
    setReceiptSmsOpen(false);setCompletedCustomerId(undefined);
    if(partyContext){returnToParty();return;}
    if(editing){setCompleted(null);navigate('/app/sales', { state: { flashedSaleId: sourceInvoice?.id } });return;}
    newSale();
  };

  const activeInstallmentAgreement=installmentHistoryOpen&&historySelected||completedInstallment;
  const activeInstallmentReceipts=installmentHistoryOpen&&historySelected?historyReceipts:completedReceipts;
  const activeInstallmentEvents=installmentHistoryOpen&&historySelected?historyLifecycle:completedLifecycle;
  const reloadLifecycle=()=>{
    if(!activeInstallmentAgreement)return;
    const source=listInstallmentLifecycleEvents(activeInstallmentAgreement.id);
    if(installmentHistoryOpen&&historySelected)setHistoryLifecycle(source);
    else setCompletedLifecycle(source);
  };
  const deliveryPayees = availableParties().filter((p) => p.roles.includes('Payee') && p.status !== 'Inactive');
  const checkoutSharedProps = {
    invoice,
    dateLabel: editing && sourceInvoice
      ? (expenseDateIso(sourceInvoice.date) ? datePickerDayLabel(personal.language, expenseDateIso(sourceInvoice.date)) : sourceInvoice.date)
      : datePickerDayLabel(personal.language, businessToday()),
    totals: effectivePosTotals,
    customer: cart.customer,
    onCustomer: cart.setCustomer,
    customerDetails: cart.customerDetails,
    onCustomerDetails: cart.setCustomerDetails,
    discount: cart.discount,
    onDiscount: cart.setDiscount,
    discountMode: cart.discountMode,
    onDiscountMode: cart.setDiscountMode,
    payments: cart.payments,
    onPayments: cart.setPayments,
    installment: installmentsAllowedInPos
      ? {
          mode: installmentMode,
          onModeChange: setInstallmentMode,
          count: installmentCount,
          onCountChange: (nextCount: number) => {
            setInstallmentCount(nextCount);
            setInstallmentRows([]);
          },
          firstDueDate: firstInstallmentDue,
          onFirstDueDateChange: (nextDate: string) => {
            setFirstInstallmentDue(nextDate);
            setInstallmentRows([]);
          },
          schedule: installmentRows,
          onEditSchedule: () => setInstallmentBreakdownOpen(true),
        }
      : undefined,
    localDelivery,
    onLocalDelivery: setLocalDelivery,
    deliveryPayees,
    onComplete: beginReview,
    onSaveDraft: holdCurrent,
    draftFeedbackState,
    onWarningAction: validationError ? handleWarningJump : undefined,
    warningActionLabel: cartProblem?.productName
      ? text(`Fix ${cartProblem.productName} →`, `ঠিক করুন →`)
      : text('Fix →', 'ঠিক করুন →'),
    validationError,
    availableCredit,
    keepExcessAsAdvance,
    onKeepExcessAsAdvance: setKeepExcessAsAdvance,
    previousCustomerBalance: customerSettlement?.netBalance ?? null,
    onQuickAddCustomer: () => setInstallmentCustomerQuickAddOpen(true),
    onClear: () => {
      cart.reset();
      setKeepExcessAsAdvance(false);
      setLocalDelivery(emptyLocalDeliveryDraft());
      setAutoDraftRestored(false);
      if (typeof window !== 'undefined') clearPosAutoDraft(window.localStorage, autoDraftKey);
      setInstallmentMode('Regular');
      setInstallmentRows([]);
      setMobileTab('cart');
      setEditingLineKey(null);
      setErrorLineKey(null);
    },
    paidRef,
    completeRef,
    completeFeedbackState,
    completeLabel: editing
      ? uiText(personal.language, 'Preview sale update', 'বিক্রি সংশোধন দেখুন')
      : uiText(personal.language, 'Preview sale', 'বিক্রির হিসাব দেখুন'),
  };

  return (
    <div data-pos-compact="" className="pos-screen mx-auto max-w-[1440px] min-w-0 space-y-2.5 pb-24 md:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h1 className="text-lg font-semibold tracking-tight sm:text-xl">{text(pageTitle,pageTitleBn)}</h1>
          {showHelper && <span className="font-bn text-xs text-ink-500 sm:text-sm">{pageTitleBn}</span>}
        </div>
        <div data-pos-header-actions="" className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          <PosPrinterPill />
          {moduleSettingsAction}
          <div className="hidden items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] text-ink-500 xl:flex">
            <Keyboard className="size-3.5" aria-hidden="true" />
            {[
            ['F2', text('Search','খুঁজুন')],
            ['Enter', text('Next','পরের ধাপ')],
            ['F8', text('Paid','জমা')],
            ['F9', text('Preview','প্রিভিউ')]].
            map(([k, l]) =>
            <span key={k} className="flex items-center gap-1">
                <kbd className="rounded border border-ink-200 bg-ink-50 px-1 text-[11px] text-ink-600">{k}</kbd> {l}
              </span>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="pos-new-product-btn"
            onClick={() => setCreateProductOpen(true)}
            className="hisabiq-pos-pressable h-8 gap-1 border-teal-300 text-teal-700 hover:bg-teal-50 hover:text-teal-800"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span className="sm:hidden">{text('New', 'নতুন')}</span>
            <span className="hidden sm:inline">{text('New Product', 'নতুন পণ্য')}</span>
          </Button>
          <SaleTemplatesMenu templates={templates}
            onUse={selectSaleTemplate}
            onCreate={()=>setTemplateEditorOpen(true)} />
          <DraftsMenu
            drafts={drafts}
            canSave={cart.lines.length > 0&&!validationError}
            saveFeedbackState={draftFeedbackState}
            onSave={holdCurrent}
            onResume={resume}
            onDelete={(id) => setDrafts((ds) => ds.filter((d) => d.id !== id))} />
        </div>
      </div>

      {partyContext && contextualParty && (
        <div className="flex flex-col gap-2 rounded-lg border border-teal-300 bg-teal-50 p-3 text-sm text-teal-900 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold">{uiText(personal.language,`Sale for ${contextualParty.name}`,`${contextualParty.name} এর নামে বিক্রি`)}</p>
            <p className="mt-1 text-xs">{uiText(personal.language,'Customer is preselected. Review products, price and payment before confirming.','ক্রেতা বাছা আছে। পণ্য, দাম ও পেমেন্ট দেখে তারপর নিশ্চিত করুন।')}</p>
          </div>
          <Button type="button" size="sm" variant="outline" className="bg-card" onClick={returnToParty}>
            <ArrowLeft className="size-4" /> {uiText(personal.language,'Back to party','পার্টিতে ফিরুন')}
          </Button>
        </div>
      )}

      {handoffOrder && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-teal-300 bg-teal-50 p-3 text-sm text-teal-900">
          <div>
            <p className="font-semibold">{text(`Prefilled from online order ${handoffOrder.number}`,`${handoffOrder.number} অনলাইন অর্ডার থেকে আনা`)}</p>
            <p className="mt-1 text-xs">
              {text(`Goods and quoted discount were copied. Delivery charge ${orderTotals(handoffOrder).delivery} and advance ${orderTotals(handoffOrder).advance} are not automatically added to POS item totals or payment rows. Verify each amount and inventory before completing a sale.`,`পণ্য ও দেওয়া ছাড় আনা হয়েছে। ডেলিভারি খরচ ${orderTotals(handoffOrder).delivery} ও অগ্রিম ${orderTotals(handoffOrder).advance} স্বয়ংক্রিয়ভাবে পণ্য বা পেমেন্টে যোগ হয়নি। বিক্রি শেষ করার আগে প্রতিটি টাকা ও স্টক যাচাই করুন।`)}
            </p>
            <p className="mt-1 text-xs">{text('No Sales invoice, stock deduction or Party ledger posting is linked by this handoff.','এতে বিক্রির ইনভয়েস, স্টক কমা বা পার্টির খাতায় যোগের সম্পর্ক তৈরি হয়নি।')}</p>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={()=>navigate('/app/online-sales')}>{text('Back to online orders','অনলাইন অর্ডারে ফিরুন')}</Button>
        </div>
      )}
      {sourceInvoice && (editing || duplicating) && (
        <div className="flex flex-col gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-[13px] text-teal-800 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-card text-teal-700 ring-1 ring-teal-100">
              {editing ? <Pencil className="size-3.5" /> : <Copy className="size-3.5" />}
            </span>
            <div>
              <p className="font-medium">{editing ? text(`Editing ${sourceInvoice.invoice}`,`${sourceInvoice.invoice} সম্পাদনা`) : text(`Duplicating ${sourceInvoice.invoice}`,`${sourceInvoice.invoice} কপি`)}</p>
              <p className="text-[11px] text-teal-700">
                {sourceInvoice.party} · {text(`${sourceInvoice.items} lines`,`${sourceInvoice.items}টি লাইন`)} · {editing ? text('saving updates the original invoice','রাখলে মূল ইনভয়েস সংশোধন হবে') : text('saving creates a new invoice','রাখলে নতুন ইনভয়েস হবে')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {editing && editServerMeta && editServerMeta.activeReturnBatchIds.length > 0 && (
              <Button type="button" variant="outline" size="sm" className="border-amber-300 bg-amber-50 text-amber-900" onClick={() => navigate('/app/sales?tab=returns')}>
                {text('View Sales Return', 'রিটার্ন দেখুন')}
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" className="bg-card" onClick={() => navigate('/app/sales')}>
              <ArrowLeft className="size-4" /> {text('Back to sales','বিক্রিতে ফিরুন')}
            </Button>
          </div>
        </div>
      )}
      {editing && editServerMeta && (editServerMeta.originalSessionClosed || editServerMeta.activeReturnBatchIds.length > 0) && (
        <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {editServerMeta.originalSessionClosed && (
            <p>{text('Original cash session is closed — any cash change will post into today’s open Cash Session.', 'আগের ক্যাশ সেশন বন্ধ — নগদ টাকার পরিবর্তন আজকের খোলা ক্যাশ সেশনে যোগ হবে।')}</p>
          )}
          {editServerMeta.activeReturnBatchIds.length > 0 && (
            <p>{text('This invoice has an active Sales Return. Already-returned lines are locked against price edits or reductions; non-returned lines can still be edited.', 'এই বিলে সক্রিয় সেলস রিটার্ন আছে। ফেরত দেওয়া পণ্যের দাম বা সংখ্যা কমানো যাবে না; বাকি পণ্য সম্পাদনা করা যাবে।')}</p>
          )}
        </div>
      )}
      {autoDraftRestored && canAutoDraft && (
        <div
          data-testid="pos-autodraft-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs text-teal-900"
        >
          <span>{text('Restored your unsaved POS cart from this device.', 'এই ডিভাইস থেকে আগের অসংরক্ষিত কার্ট ফিরিয়ে আনা হয়েছে।')}</span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="pos-autodraft-discard"
              className="h-7 bg-card px-2.5 text-xs"
              onClick={() => {
                cart.reset();
                setKeepExcessAsAdvance(false);
                setAutoDraftRestored(false);
                if (typeof window !== 'undefined') clearPosAutoDraft(window.localStorage, autoDraftKey);
              }}
            >
              {text('Discard', 'বাতিল করুন')}
            </Button>
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setAutoDraftRestored(false)}>
              {text('Keep', 'রাখুন')}
            </Button>
          </div>
        </div>
      )}

      {sourceDraft && draftContext && (
        <div className="flex flex-col gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-[13px] text-teal-800 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-card text-teal-700 ring-1 ring-teal-100">
              {duplicatingDraft ? <Copy className="size-3.5" /> : editingDraft ? <Pencil className="size-3.5" /> : <FileClock className="size-3.5" />}
            </span>
            <div>
              <p className="font-medium">
                {duplicatingDraft ? text(`Duplicating ${sourceDraft.label}`,`${sourceDraft.label} কপি`) : editingDraft ? text(`Editing ${sourceDraft.label}`,`${sourceDraft.label} সম্পাদনা`) : text(`Continuing ${sourceDraft.label}`,`${sourceDraft.label} চালিয়ে যান`)}
              </p>
              <p className="text-[11px] text-teal-700">
                {sourceDraft.customer ?? text('Walk-in customer','সাধারণ ক্রেতা')} · {text(`${sourceDraft.items} items`,`${sourceDraft.items}টি পণ্য`)} · {text('saved','রাখা হয়েছে')} {sourceDraft.savedAt}
              </p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" className="bg-card" onClick={() => navigate('/app/sales')}>
            <ArrowLeft className="size-4" /> {text('Back to sales','বিক্রিতে ফিরুন')}
          </Button>
        </div>
      )}

      {sourceTemplate && templateContext && (
        <div className="flex flex-col gap-2 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-[13px] text-teal-800 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-card text-teal-700 ring-1 ring-teal-100">
              <FileText className="size-3.5" />
            </span>
            <div>
              <p className="font-medium">{text('Using template','টেমপ্লেট ব্যবহার')} · {sourceTemplate.name}</p>
              <p className="text-[11px] text-teal-700">
                {sourceTemplate.customer ?? text('Any customer','যেকোনো ক্রেতা')} · {text(`${sourceTemplate.items} items`,`${sourceTemplate.items}টি পণ্য`)} · {text('last used','শেষ ব্যবহার')} {sourceTemplate.lastUsed}
              </p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" className="bg-card" onClick={() => navigate('/app/sales')}>
            <ArrowLeft className="size-4" /> {text('Back to sales','বিক্রিতে ফিরুন')}
          </Button>
        </div>
      )}

      {/* Sticky handheld 2-tab HisabIQ underline strip (phone only, <768px) */}
      <MotionTabList
        aria-label={text('POS sections', 'বিক্রির বিভাগ')}
        data-testid="pos-mobile-tabs"
        className="sticky top-0 z-30 -mx-1 grid grid-cols-2 border-b border-border bg-card/95 backdrop-blur md:hidden"
      >
        <button
          type="button"
          role="tab"
          data-testid="pos-tab-cart"
          aria-selected={mobileTab === 'cart'}
          onClick={() => setMobileTab('cart')}
          className={`hisabiq-pos-pressable relative flex h-10 items-center justify-center gap-1.5 text-[13px] font-semibold transition-colors motion-reduce:active:scale-100 ${
            mobileTab === 'cart' ? 'text-primary' : 'text-ink-500 hover:text-ink'
          }`}
        >
          <span>{text('Cart', 'কার্ট')}</span>
          <span
            className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums leading-none ${
              mobileTab === 'cart' ? 'bg-teal-50 text-teal-700' : 'bg-ink-100 text-ink-600'
            }`}
          >
            {cart.lines.length}
          </span>
          <MotionTabIndicator active={mobileTab === 'cart'} />
        </button>
        <button
          type="button"
          role="tab"
          data-testid="pos-tab-checkout"
          aria-selected={mobileTab === 'checkout'}
          onClick={() => setMobileTab('checkout')}
          className={`hisabiq-pos-pressable relative flex h-10 items-center justify-center gap-1.5 text-[13px] font-semibold transition-colors motion-reduce:active:scale-100 ${
            mobileTab === 'checkout' ? 'text-primary' : 'text-ink-500 hover:text-ink'
          }`}
        >
          <span>{text('Customer & Pay', 'ক্রেতা ও পেমেন্ট')}</span>
          {(Boolean(validationError && cart.lines.length > 0) || Boolean(cart.customer)) && mobileTab !== 'checkout' && (
            <span
              aria-hidden="true"
              className={`size-1.5 rounded-full ${validationError ? 'bg-danger' : 'bg-teal-500'}`}
            />
          )}
          <MotionTabIndicator active={mobileTab === 'checkout'} />
        </button>
      </MotionTabList>

      <div data-pos-layout data-clarity-mask="true" className="pos-columns grid min-w-0 grid-cols-1 gap-3">
        <div className={`pos-left-col min-w-0 space-y-2.5 ${mobileTab === 'checkout' ? 'hidden md:block' : ''}`}>
          <CartTable
            lines={cart.lines}
            lastAdded={cart.lastAdded}
            lastAddedViaKeyboard={lastAddedViaKeyboard}
            onAdd={handleAddProduct}
            onCreateProduct={() => setCreateProductOpen(true)}
            onUpdate={cart.updateLine}
            onSplitByLots={cart.splitLineByLots}
            onRemove={cart.removeLine}
            onReorder={cart.reorderLines}
            onMove={cart.moveLine}
            searchRef={searchRef}
            editingLineKey={editingLineKey}
            editingInitialTab={editingInitialTab}
            onEditLine={handleEditLine}
            errorLineKey={errorLineKey} />
          

          <section aria-labelledby="quick-items">
            <div className="mb-1.5 flex items-center justify-between">
              <h2 id="quick-items" className="text-[13px] font-semibold text-ink">
                {text('Quick items','দ্রুত যোগ')}{showHelper && <span className="font-bn font-normal text-ink-500"> · দ্রুত যোগ</span>}
              </h2>
              <span className="text-[11px] text-ink-500">{text('Tap to add','যোগ করতে চাপুন')}</span>
            </div>
            <div className="pos-quick-grid grid grid-cols-2 gap-1.5 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {getQuickItems(previewCatalog).map((p) =>
              <button
                key={p.id}
                type="button"
                onClick={() => handleAddProduct(p)}
                className="hisabiq-pos-quick-card group flex items-center gap-2 rounded-lg border border-border bg-card px-2 py-1.5 text-left shadow-card hover:border-teal-300 hover:bg-teal-50/40 motion-reduce:active:scale-100">
                
                  <ProductThumb src={p.image} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-[13px] font-medium leading-tight text-ink">{p.name}</span>
                    <span className="flex flex-wrap gap-x-1 text-[11px] text-ink-500">
                      {(() => {
                        const offer = activeOfferFor(p.id, productOffers);
                        const displayUnit = p.stockViewUnit ?? p.altUnit?.unit ?? p.unit;
                        const normalPrice = effectivePriceForUnit(p, undefined, displayUnit);
                        const price = effectivePriceForUnit(p, offer, displayUnit);
                        return <>{offer && <span className="text-[11px] text-ink-400 line-through">{taka(normalPrice)}</span>}<span>{taka(price, price % 1 ? 2 : 0)}/{displayUnit}</span></>;
                      })()}
                    </span>
                  </span>
                  <Plus className="hisabiq-pos-quick-plus size-4 shrink-0 text-helper group-hover:text-teal-600" aria-hidden="true" />
                </button>
              )}
            </div>
          </section>
        </div>

        {mobileTab === 'checkout' && (
          <div data-testid="pos-mobile-checkout-tab" className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-card md:hidden">
            <CheckoutPanel
              {...checkoutSharedProps}
              sheetMode
              onBackToCart={() => setMobileTab('cart')}
              itemCountForBack={cart.lines.length}
              completeFeedbackState={completeFeedbackState}
            />
          </div>
        )}

        <div data-pos-checkout-col="" className="hidden min-w-0 md:block">
          <CheckoutPanel {...checkoutSharedProps} completeFeedbackState={completeFeedbackState} />
        </div>
      </div>

      <PosCheckoutSheet
        activeTab={mobileTab}
        onGoToCheckout={() => {
          setMobileTab('checkout');
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onWarningAction={validationError ? handleWarningJump : undefined}
        warningLabel={cartProblem?.productName ? text(`Check: ${cartProblem.productName}`, `দেখুন: ${cartProblem.productName}`) : undefined}
        lineCount={cart.lines.length}
        totals={cart.totals}
        customer={cart.customer}
        validationError={validationError}
        onClear={checkoutSharedProps.onClear}
      />

      <AddProductDialog
        open={createProductOpen}
        onOpenChange={setCreateProductOpen}
        onSave={handleCreateProduct}
      />

      {templateEditorOpen && <SaleTemplateDialog template={null} onClose={()=>setTemplateEditorOpen(false)} />}
      <Dialog open={Boolean(pendingTemplate)} onOpenChange={open=>{if(!open)setPendingTemplate(null);}}>
        <DialogContent closeLabel={text('Close','বন্ধ করুন')} className="w-[calc(100vw-1rem)] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Replace this sale with a template?', 'নমুনা দিয়ে এই বিক্রি বদলাবেন?')}</DialogTitle>
            <DialogDescription>
              {text('The current unsaved sale will be replaced. Hold it as a draft first if you need to keep it.',
                'বর্তমান অসম্পূর্ণ বিক্রি বদলে যাবে। রাখতে চাইলে আগে খসড়া হিসেবে রাখুন।')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={()=>setPendingTemplate(null)}>{text('Cancel','বাতিল')}</Button>
            <Button type="button" onClick={()=>{if(pendingTemplate)applySaleTemplate(pendingTemplate);}}>
              {text('Load template','নমুনা আনুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <InstallmentCustomerQuickAddDialog open={installmentCustomerQuickAddOpen}
        initialName={cart.customerDetails.name}
        initialPhone={cart.customerDetails.phone}
        initialAddress={cart.customerDetails.address}
        onClose={()=>setInstallmentCustomerQuickAddOpen(false)}
        onSaved={customer=>cart.setCustomer(customer)}/>
      <InstallmentBreakdownDialog open={installmentBreakdownOpen}
        onClose={()=>setInstallmentBreakdownOpen(false)}
        rows={installmentRows}
        requiredRemainingPaisa={installmentRemainingPaisa}
        onApply={rows=>{
          setInstallmentRows(rows.map(row=>({...row})));
          setInstallmentCount(rows.length);
          if(rows[0])setFirstInstallmentDue(rows[0].dueDate);
        }}/>
      <TransactionReviewDialog amountLanguage={personal.language} closeLabel={text('Close','বন্ধ করুন')} open={reviewSaleOpen} onClose={() => setReviewSaleOpen(false)}
        onConfirm={async () => { await complete(); setReviewSaleOpen(false); }}
        title={editing ? text('Review sale update','বিক্রির সংশোধন যাচাই') : text('Review sale','বিক্রির হিসাব যাচাই')} amount={cart.totals.total}
        confirmLabel={liveMode
          ? (editing ? text('Confirm sale update','বিক্রির সংশোধন নিশ্চিত করুন') : text('Confirm sale','বিক্রি নিশ্চিত করুন'))
          : (editing ? text('Confirm sale preview update','বিক্রির সংশোধন নিশ্চিত করুন') : text('Confirm sale preview','বিক্রির প্রিভিউ নিশ্চিত করুন'))}
        details={[
          {label:text('Customer','ক্রেতা'),value:cart.customer?.name || cart.customerDetails.name || text('Walk-in customer','সাধারণ ক্রেতা')},
          {label:text('Products','পণ্য'),value:text(`${cart.lines.length} lines`,`${cart.lines.length}টি লাইন`)},
          {label:text('Paid','জমা'),value:taka(cart.totals.paidNum)},
          {label:text('Due','বাকি'),value:taka(cart.totals.due)},
          ...(installmentMode==='Installment'?[
            {label:text('Installments','কিস্তি'),value:String(installmentRows.length)},
            {label:text('First due','প্রথম কিস্তির তারিখ'),value:installmentRows[0]?.dueDate??'—'},
            {label:text('Future scheduled','পরের কিস্তিতে'),value:taka(installmentRemainingPaisa/100)}
          ]:[]),
          ...cart.payments.filter(row=>Number(row.amount)>0).map((row,index)=>({label:text(`Payment source ${index+1}`,`পেমেন্টের মাধ্যম ${index+1}`),value:`${text(row.method,row.method==='Cash'?'ক্যাশ':row.method==='Bank'?'ব্যাংক':row.method==='Customer Credit'?'ক্রেতার অগ্রিম জমা':row.method)} · ${row.account} · ${taka(Number(row.amount))}`})),
          ...(cart.totals.change>0?[{label:text('Change returned','ফেরত টাকা'),value:taka(cart.totals.change)}]:[])
        ]}/>
      <Dialog open={!!completed && !receiptSmsOpen} onOpenChange={(open) => {if(!open && !receiptSmsOpen)closeCompletedSale();}}>
        <DialogContent closeLabel={text('Close','বন্ধ করুন')} className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle2 className="size-5 text-teal-600" /> {liveMode
                ? (editing ? text('Sale updated','বিক্রি সংশোধিত হয়েছে') : text('Sale completed','বিক্রি সম্পন্ন হয়েছে'))
                : (editing ? text('Sale update preview','বিক্রির সংশোধন প্রিভিউ') : text('Sale preview · Not posted','বিক্রির প্রিভিউ · খাতায় যোগ হয়নি'))}
            </DialogTitle>
            <DialogDescription>
              {completed?.invoice} · {taka(completed?.total ?? 0)}
              {liveMode
                ? (completed && completed.due > 0 ? text(` · Due ${taka(completed.due)}`,` · বাকি ${taka(completed.due)}`) : text(' · Paid in full',' · পুরো টাকা জমা'))
                : (completed && completed.due > 0 ? text(` · Due ${taka(completed.due)} (not posted to ledger)`,` · বাকি ${taka(completed.due)} (খাতায় যোগ হয়নি)`) : text(' · fully paid in preview',' · প্রিভিউতে পুরো টাকা জমা'))}
            </DialogDescription>
          </DialogHeader>
          <div role="region" aria-label={text('Sale receipt preview','বিক্রির রসিদের প্রিভিউ')} tabIndex={0} className="max-h-[56vh] overflow-auto rounded-lg bg-ink-50 p-2.5 sm:p-4 scrollbar-thin">
            {completed && (
              <ScaledDocumentPreview>
                <ReceiptPreview {...completed} language={personal.language} />
              </ScaledDocumentPreview>
            )}
          </div>
          {completed && (prePrintCourierEnabled || prePrintAddressNoteEnabled) && (
            <div data-testid="pos-preprint-delivery-note" className="space-y-2 rounded-lg border border-border bg-ink-50/60 p-3">
              <p className="text-xs font-semibold text-ink">
                {text('Courier / Delivery Note (before print)', 'কুরিয়ার / ডেলিভারি নোট (প্রিন্টের আগে)')}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                {prePrintCourierEnabled && (
                  <>
                    <Input
                      value={prePrintCourierName}
                      onChange={(e) => setPrePrintCourierName(e.target.value)}
                      placeholder={text('Courier name', 'কুরিয়ারের নাম')}
                      aria-label={text('Courier name', 'কুরিয়ারের নাম')}
                      className="h-8 bg-card text-xs"
                    />
                    <Input
                      value={prePrintBookingMemoNo}
                      onChange={(e) => setPrePrintBookingMemoNo(e.target.value)}
                      placeholder={text('Booking memo no', 'বুকিং মেমো নম্বর')}
                      aria-label={text('Booking memo no', 'বুকিং মেমো নম্বর')}
                      className="h-8 bg-card text-xs"
                    />
                  </>
                )}
                {prePrintAddressNoteEnabled && (
                  <>
                    <Input
                      value={prePrintDeliveryAddress}
                      onChange={(e) => setPrePrintDeliveryAddress(e.target.value)}
                      placeholder={text('Delivery address', 'ডেলিভারি ঠিকানা')}
                      aria-label={text('Delivery address', 'ডেলিভারি ঠিকানা')}
                      className="h-8 bg-card text-xs"
                    />
                    <Input
                      value={prePrintInvoiceNote}
                      onChange={(e) => setPrePrintInvoiceNote(e.target.value)}
                      placeholder={text('Invoice note', 'ইনভয়েস নোট')}
                      aria-label={text('Invoice note', 'ইনভয়েস নোট')}
                      className="h-8 bg-card text-xs"
                    />
                  </>
                )}
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="pos-preprint-save-btn"
                  disabled={prePrintSaving}
                  onClick={async () => {
                    if (!completed) return;
                    let nextDelivery: SaleDeliveryInfo = {
                      ...(completed.deliveryInfo ?? {}),
                      courierName: prePrintCourierName.trim() || undefined,
                      bookingMemoNo: prePrintBookingMemoNo.trim() || undefined,
                      deliveryAddress: prePrintDeliveryAddress.trim() || undefined,
                      invoiceNote: prePrintInvoiceNote.trim() || undefined,
                    };
                    if (isSherErpLiveModeActive()) {
                      setPrePrintSaving(true);
                      const res = await persistSherErpSaleDeliveryNote({
                        invoiceId: completed.invoice,
                        expectedVersion: completed.deliveryInfo?.version,
                        courierName: nextDelivery.courierName ?? '',
                        bookingMemoNo: nextDelivery.bookingMemoNo ?? '',
                        deliveryAddress: nextDelivery.deliveryAddress ?? '',
                        invoiceNote: nextDelivery.invoiceNote ?? '',
                      });
                      setPrePrintSaving(false);
                      if (!res.ok) {
                        toast.error(res.message || text('Could not save courier/delivery note.', 'কুরিয়ার/ডেলিভারি নোট সংরক্ষণ করা যায়নি।'));
                        return;
                      }
                      nextDelivery = { ...nextDelivery, version: res.data?.version };
                    }
                    const nextLines = buildDeliveryPrintNotes(nextDelivery, personal.language);
                    setCompleted({
                      ...completed,
                      deliveryInfo: nextDelivery,
                      deliveryNoteLines: nextLines,
                    });
                    toast.success(text('Delivery/courier note saved onto invoice.', 'ডেলিভারি/কুরিয়ার নোট বিলে যুক্ত হয়েছে।'));
                  }}
                >
                  {prePrintSaving ? text('Saving…', 'রাখা হচ্ছে…') : text('Save note & update preview', 'নোট সংরক্ষণ ও প্রিভিউ আপডেট')}
                </Button>
              </div>
            </div>
          )}
          {completedInstallment && <InstallmentAgreementPreview agreement={completedInstallment}
             receipts={completedReceipts} events={completedLifecycle}
             onReceive={()=>setReceiveInstallmentOpen(true)}
             onReschedule={()=>setRescheduleOpen(true)}
             onReturn={()=>setAdjustmentMode('Return')}
             onSettle={()=>setAdjustmentMode('Settlement')}
              onReverseReceipt={id=>setReverseReceiptId(id)}/>}
          <DialogFooter className="flex-col gap-2 sm:flex-col">
            <div data-testid="pos-completed-actions" className="flex w-full flex-col gap-2">
              <div data-testid="pos-completed-print-row" className="flex w-full items-center gap-1.5">
                <Button
                  type="button"
                  variant="default"
                  className="min-w-0 flex-1 px-3"
                  data-pos-print-primary=""
                  data-pos-print-paper={defaultPrintPaper}
                  onClick={() => printCompletedReceipt(defaultPrintPaper)}
                >
                  <Printer className="size-4 shrink-0" />
                  <span className="truncate">
                    {text(
                      `Print (${paperBtnLabel(defaultPrintPaper)})`,
                      `প্রিন্ট (${paperBtnLabel(defaultPrintPaper)})`,
                    )}
                  </span>
                </Button>
                {secondaryPrintPapers.includes('A4') && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 px-3"
                    data-pos-print-paper="A4"
                    onClick={() => printCompletedReceipt('A4')}
                  >
                    A4
                  </Button>
                )}
                {secondaryPrintPapers.includes('80 mm') && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 px-3"
                    data-pos-print-paper="80 mm"
                    onClick={() => printCompletedReceipt('80 mm')}
                  >
                    80mm
                  </Button>
                )}
                {secondaryPrintPapers.includes('58 mm') && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 px-3"
                    data-pos-print-paper="58 mm"
                    onClick={() => printCompletedReceipt('58 mm')}
                  >
                    58mm
                  </Button>
                )}
              </div>
              <div data-testid="pos-completed-workflow-row" className="flex w-full flex-wrap items-center gap-1.5">
                <Button type="button" variant="outline" className="min-w-[90px] flex-1 px-2.5" onClick={closeCompletedSale}>
                  {editing||partyContext ? <ArrowLeft className="size-4 shrink-0" /> : <Plus className="size-4 shrink-0" />}
                  <span className="truncate">{partyContext?uiText(personal.language,'Back to party','পার্টিতে ফিরুন'):editing ? text('Back to sales','বিক্রিতে ফিরুন') : text('New sale','নতুন বিক্রি')}</span>
                </Button>
                {completed && !editing && canReturnCompletedSale && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-w-[90px] flex-1 px-2.5"
                    data-pos-completed-return=""
                    onClick={() => {
                      const invNo = completed.invoice;
                      setCompleted(null);
                      navigate(`/app/sales?tab=return&invoice=${encodeURIComponent(invNo)}`);
                    }}
                  >
                    <CornerUpLeft className="size-4 shrink-0" /> {text('Return', 'ফেরত')}
                  </Button>
                )}
                {completed && !editing && canVoidCompletedSale && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 border-danger/30 px-2.5 text-danger hover:bg-danger-bg/50"
                    data-pos-completed-void=""
                    onClick={() => {
                      const invNo = completed.invoice;
                      setCompleted(null);
                      navigate(`/app/sales?action=void&invoice=${encodeURIComponent(invNo)}`);
                    }}
                  >
                    <Ban className="size-4 shrink-0" /> {text('Void sale', 'বিক্রি বাতিল')}
                  </Button>
                )}
                {completed && completed.paid > 0 && smsReminderState.config.autoReminders.paymentReceived && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="shrink-0 px-2.5"
                    data-testid="pos-payment-receipt-sms-btn"
                    aria-label={text('Payment Receipt SMS', 'পেমেন্ট রসিদ SMS')}
                    title={text('Payment Receipt SMS', 'পেমেন্ট রসিদ SMS')}
                    onClick={() => setReceiptSmsOpen(true)}
                  >
                    <MessageSquare className="size-4 shrink-0" />
                    {text('SMS', 'SMS')}
                  </Button>
                )}
                {!isSherErpLiveModeActive() && completed?.lines.some(l=>l.stockSource?.mode==='Vendor')&&
                  <Button type="button" variant="outline" size="sm" className="shrink-0 px-3" onClick={simulateVendorSources}
                    disabled={!!demoVendorInvoice||editing}
                    title={editing?text('Historical source updates are not available in demo mode','ডেমো মোডে পুরোনো উৎস বদলানো যাবে না'):
                      demoVendorInvoice?text('Demo source already recorded','ডেমোর উৎস আগে রাখা হয়েছে'):text('Simulate source quantity for Vendor workspace','ভেন্ডরের জায়গায় উৎসের পরিমাণের ডেমো দেখুন')}>
                    {demoVendorInvoice?text('Vendor source recorded','ভেন্ডরের উৎস রাখা হয়েছে'):text('Record Vendor source','ভেন্ডরের উৎস যোগ করুন')}
                  </Button>}
              </div>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {completed && (
        <SmsReminderDialog
          open={receiptSmsOpen}
          onClose={() => setReceiptSmsOpen(false)}
          businessName={posShopName}
          businessPhone={posShopPhone}
          partyId={completedCustomerId || completed.customer || completed.invoice}
          partyName={completed.customer || text('Walk-in customer', 'সাধারণ ক্রেতা')}
          partyPhone={completed.customerPhone}
          role="Customer"
          amount={completed.paid}
          initialAlertType="payment_received"
          initialLanguage={personal.language === 'Bangla' ? 'bn' : 'en'}
        />
      )}
      <Dialog open={installmentHistoryOpen} onOpenChange={next=>!next&&setInstallmentHistoryOpen(false)}>
        <DialogContent closeLabel={text('Close','বন্ধ করুন')} className="max-h-[92dvh] w-[calc(100vw-1rem)] overflow-y-auto sm:max-w-lg"
          aria-label={uiText(personal.language,'Installment previews','কিস্তির প্রিভিউ')}>
          <DialogHeader>
            <DialogTitle>{uiText(personal.language,'Installment schedules','কিস্তির সময়সূচি')}</DialogTitle>
            <DialogDescription>{uiText(personal.language,
              'Review saved installment plans and payment schedules.',
              'সংরক্ষিত কিস্তির পরিকল্পনা ও পেমেন্ট সময়সূচি দেখুন।')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {listInstallmentPreviews().map(item=><Button key={item.id} type="button" variant="outline"
              className="h-auto w-full justify-between gap-2 py-2 text-left"
              onClick={()=>{setHistorySelected(item);setHistoryReceipts(listInstallmentReceipts(item.id));setHistoryLifecycle(listInstallmentLifecycleEvents(item.id));}}>
              <span className="min-w-0 truncate">{item.customerName} · {item.invoiceReference}</span>
              <span className="shrink-0">{taka(item.totalPaisa/100)}</span>
            </Button>)}
            {historySelected&&<InstallmentAgreementPreview agreement={historySelected}
              receipts={historyReceipts} events={historyLifecycle}
              onReceive={()=>setReceiveInstallmentOpen(true)}
              onReschedule={()=>setRescheduleOpen(true)}
              onReturn={()=>setAdjustmentMode('Return')}
              onSettle={()=>setAdjustmentMode('Settlement')}
              onReverseReceipt={id=>setReverseReceiptId(id)}/>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={()=>setInstallmentHistoryOpen(false)}>
              {uiText(personal.language,'Close','বন্ধ করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {activeInstallmentAgreement&&<InstallmentRescheduleDialog open={rescheduleOpen}
        agreement={activeInstallmentAgreement} receipts={activeInstallmentReceipts}
        events={activeInstallmentEvents} onClose={()=>setRescheduleOpen(false)}
        onRecorded={reloadLifecycle}/>}
      {activeInstallmentAgreement&&adjustmentMode&&<InstallmentAdjustmentDialog
        open={Boolean(adjustmentMode)} mode={adjustmentMode}
        agreement={activeInstallmentAgreement} receipts={activeInstallmentReceipts}
        events={activeInstallmentEvents} onClose={()=>setAdjustmentMode(null)}
        onRecorded={reloadLifecycle}/>}
      {activeInstallmentAgreement&&reverseReceiptId&&
        activeInstallmentReceipts.find(receipt=>receipt.id===reverseReceiptId)&&
        <InstallmentReceiptReversalDialog open={Boolean(reverseReceiptId)}
          agreement={activeInstallmentAgreement}
          receipt={activeInstallmentReceipts.find(receipt=>receipt.id===reverseReceiptId)!}
          receipts={activeInstallmentReceipts} events={activeInstallmentEvents}
          onClose={()=>setReverseReceiptId(null)}
          onRecorded={reloadLifecycle}/>}
      <Dialog open={Boolean(duplicatePhoneMatch)} onOpenChange={(open) => !open && setDuplicatePhoneMatch(null)}>
        <DialogContent data-testid="pos-duplicate-phone-dialog" closeLabel={text('Close', 'বন্ধ করুন')} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Existing party found', 'একই নম্বরে পার্টি পাওয়া গেছে')}</DialogTitle>
            <DialogDescription>
              {duplicatePhoneMatch && text(
                `${duplicatePhoneMatch.displayName} (${duplicatePhoneMatch.phone}) already exists in Parties.${duplicatePhoneMatch.willAddCustomerRole ? ' Linking will automatically add the Customer role to this party.' : ''}`,
                `${duplicatePhoneMatch.displayName} (${duplicatePhoneMatch.phone}) আগেই পার্টি তালিকায় আছে।${duplicatePhoneMatch.willAddCustomerRole ? ' লিংক করলে স্বয়ংক্রিয়ভাবে ক্রেতা রোল যুক্ত হবে।' : ''}`,
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setDuplicatePhoneMatch(null)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-testid="pos-duplicate-phone-link-btn"
              onClick={() => {
                const match = duplicatePhoneMatch;
                if (!match) return;
                setDuplicatePhoneMatch(null);
                void complete({ linkExistingPartyId: match.partyId });
              }}
            >
              {text('Link & save sale', 'লিংক করে বিক্রি সংরক্ষণ করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(nonCashOverpaymentPrompt)} onOpenChange={(open) => !open && setNonCashOverpaymentPrompt(null)}>
        <DialogContent data-testid="pos-noncash-overpayment-dialog" closeLabel={text('Close', 'বন্ধ করুন')} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Non-cash overpayment confirmation', 'নন-ক্যাশ অতিরিক্ত পেমেন্ট নিশ্চিতকরণ')}</DialogTitle>
            <DialogDescription>
              {nonCashOverpaymentPrompt?.message}
            </DialogDescription>
          </DialogHeader>
          {nonCashOverpaymentPrompt && (
            <p className="rounded-lg bg-amber-50/80 px-3 py-2 text-xs font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              {text('Excess amount', 'অতিরিক্ত টাকা')}: <strong>{taka(nonCashOverpaymentPrompt.excessAmount)}</strong>
            </p>
          )}
          <DialogFooter className="flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setNonCashOverpaymentPrompt(null)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              variant="outline"
              data-testid="pos-noncash-keep-advance-btn"
              onClick={() => {
                setNonCashOverpaymentPrompt(null);
                setKeepExcessAsAdvance(true);
                void complete({ keepExcessAsAdvanceOverride: true });
              }}
            >
              {text('Keep as Advance', 'অগ্রিম জমা রাখুন')}
            </Button>
            <Button
              type="button"
              data-testid="pos-noncash-confirm-change-btn"
              onClick={() => {
                setNonCashOverpaymentPrompt(null);
                void complete({ confirmNonCashOverpaymentCashChange: true });
              }}
            >
              {text('Confirm Cash Change', 'নগদ ফেরত নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(closedSessionEditPrompt)} onOpenChange={(open) => !open && setClosedSessionEditPrompt(null)}>
        <DialogContent data-testid="pos-closed-session-edit-dialog" closeLabel={text('Close', 'বন্ধ করুন')} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Closed Cash Session edit reason', 'বন্ধ ক্যাশ সেশনের বিল সংশোধনের কারণ')}</DialogTitle>
            <DialogDescription>
              {closedSessionEditPrompt?.message}
            </DialogDescription>
          </DialogHeader>
          <label className="block space-y-1.5 text-xs font-medium text-ink">
            <span>{text('Audit reason (required)', 'সংশোধনের কারণ (আবশ্যক)')}</span>
            <Input
              data-testid="pos-closed-session-edit-reason-input"
              value={closedSessionEditPrompt?.reason ?? ''}
              onChange={(event) =>
                setClosedSessionEditPrompt((prev) => (prev ? { ...prev, reason: event.target.value } : null))
              }
              placeholder={text('Explain why this closed-session invoice is being edited…', 'বন্ধ সেশনের বিল সংশোধনের কারণ লিখুন…')}
            />
          </label>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setClosedSessionEditPrompt(null)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              data-testid="pos-closed-session-edit-confirm-btn"
              disabled={!closedSessionEditPrompt?.reason.trim()}
              onClick={() => {
                const reason = closedSessionEditPrompt?.reason.trim() ?? '';
                if (!reason) return;
                setClosedSessionEditPrompt(null);
                void complete({ closedSessionEditReason: reason });
              }}
            >
              {text('Confirm & save edit', 'নিশ্চিত করে সংরক্ষণ করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {(installmentHistoryOpen&&historySelected||completedInstallment) && <InstallmentReceivePaymentDialog open={receiveInstallmentOpen}
        agreement={(installmentHistoryOpen&&historySelected||completedInstallment)!}
        receipts={installmentHistoryOpen&&historySelected?historyReceipts:completedReceipts}
        events={activeInstallmentEvents}
        onClose={()=>setReceiveInstallmentOpen(false)}
        onRecorded={()=>{
          const agreement=(installmentHistoryOpen&&historySelected||completedInstallment)!;
          const receipts=listInstallmentReceipts(agreement.id);
          if(installmentHistoryOpen&&historySelected)setHistoryReceipts(receipts);
          else setCompletedReceipts(receipts);
        }}/>}
    </div>);

}
