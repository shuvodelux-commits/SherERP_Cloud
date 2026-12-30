import {recoveryRestriction} from '../../recovery/copy';
import {useRecoveryDelete} from '../../recovery/useRecoveryDelete';
import {partyDeleteReason} from '../../recovery/adapters';
import { usePartyContentTabs } from './usePartyContentTabs';
import { MotionTabList, MotionTabIndicator } from '../../motion/MotionTabList';
import { FloatingPanel } from '../layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider } from '../layout/ActionMenu';
import {matchesSearch as fuzzyMatch} from '../../utils/fuzzySearch';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Archive, ArrowLeftRight, FilePlus2, FileText, HandCoins, Banknote, MoreHorizontal, MapPin, MessageSquare, Paperclip, Phone, Receipt, Send, SlidersHorizontal, StickyNote, Pencil, Trash2, BookOpen } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../Button';
import { Input } from '../Input';
import { FormSelect } from '../FormSelect';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../Dialog';
import { PartyAvatar } from '../PartyAvatar';
import { PartyBalanceCard } from './PartyBalanceCard';
import {VendorQuickSettlementDialog, type VendorQuickSettlementMode} from './VendorQuickSettlementDialog';
import { partyFinanceActions, partyTradingActionIcons } from './partyRoleActions';
import type { FinanceTransactionType } from '../../data/financeAccounts';
import { PartySourceQuickPreview } from './PartySourceQuickPreview';
import { PartyAttachmentQuickPreview } from './PartyAttachmentQuickPreview';
import { RoleBadge } from './RoleBadge';
import { LedgerTable } from './LedgerTable';
import { PartyLedgerToolbar } from './PartyLedgerToolbar';
import { PartyStatementDialog } from './PartyStatementDialog';
import { SmsReminderDialog } from '../notifications/SmsReminderDialog';
import { readSmsReminderState, subscribeSmsReminderState } from '../../notifications/smsReminderEngine';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import {
  getHydratedSherErpSettings,
  isSherErpLiveModeActive,
  subscribeSherErpSettings,
} from '../../integration/shererp-live-store.ts';
import {useUiCopy} from '../../i18n/useUiCopy';
import { PartyPaymentDialog } from './PartyPaymentDialog';
import { PartyCreditRefundDialog } from './PartyCreditRefundDialog';
import { PartyTransactionReceiptBar } from './PartyTransactionReceiptBar';
import { printReceipt } from '../brand/printReceipt';
import type { PrintPaperSize } from '../../documents/previewSettings';
import {
  buildFinanceTransactionReceiptProps,
  buildPartyCreditRefundReceiptProps,
  buildPartyPaymentReceiptProps,
  type FinanceReceiptRole,
  type FinanceReceiptTxType,
} from '../../utils/transactionReceiptRules';
import {
  buildLedgerRowReceiptProps,
  partyHasMultipleRoles,
  resolveMoneyAccountName,
  toMultiRoleBalanceEntries,
} from '../../utils/partyReceiptHelper';
import { PartyTransactionDialog } from './PartyTransactionDialog';
import { PartyFinanceDialog } from './PartyFinanceDialog';
import { PartyOpeningDialog } from './PartyOpeningDialog';
import {
  PartyAdjustmentDialog,
  PartyArchiveDialog,
  PartyContraOffsetDialog,
  type PartyAdjustmentInput,
  type PartyContraOffsetInput,
} from './PartyLedgerRulesDialogs';
import {
  DEFAULT_COMBINED_ROLES,
  computeCombinedRoleSummary,
  type RoleBalanceInput,
} from '../../utils/partyLedgerRulesUi.ts';
import { activePartyOpening } from '../../utils/partyOpening';
import type { FinanceRole } from '../../utils/partyFinance';
import type { LedgerEntry, Party, PartyRole } from '../../types/erp';
import type { LedgerStatement, PartyLedgerRow, PartyAction, PartyBalanceSummary, PartySourceRecord, PartyPaymentPayload, PartyRefundPayload, PartyFinancePayload, PartyOpeningPayload } from '../../types/partyLedger';
import type { IsoRange } from '../../utils/dateRange';
import { taka } from '../../utils/currency';
import {projectVendorPartyLedger,type VendorPartyProfile} from '../../vendor/vendorPartyProjection';
import type {VendorSide} from '../../vendor/vendorTypes';
import type {VendorWorkTab} from '../../vendor/vendorRoute';

type Tab = 'ledger' | 'invoices' | 'payments' | 'notes' | 'attachments';

type PartyDetailProps = {
  party: Party;
  entries: LedgerEntry[];
  vendorProfile?:VendorPartyProfile;
  onOpenVendorWork?:(tab?:VendorWorkTab,sourceId?:string)=>void;
  onAddNote: (text: string) => void;
  onEditNote: (id: string, text: string) => void;
  onDeleteNote: (id: string) => void;
  relationship: PartyRole;
  onRoleChange: (role: PartyRole) => void;
  onEditParty: () => void;
  onNewInvoice: () => void;
  statement: LedgerStatement;
  balanceSummary: PartyBalanceSummary;
  visibleRows: LedgerStatement['rows'];
  flashedRowId?: string | null;
  range: IsoRange; onRange: (range: IsoRange) => void;
  kind: string; onKind: (kind: string) => void;
  ledgerQuery: string; onLedgerQuery: (query: string) => void;
  pageSize: number; onPageSize: (n: number) => void;
  onResetLedger: () => void; onStatement: () => void;
  page: number; pages: number; onPage: (n: number) => void;
  actionsForRow: (row: PartyLedgerRow) => Array<{action:PartyAction;enabled:boolean;reason?:string}>;
  onLedgerAction: (action:PartyAction,row:PartyLedgerRow) => void;
  statementOpen: boolean; onCloseStatement: () => void;
  sources: readonly PartySourceRecord[];
  onRecordPayment: (payload:PartyPaymentPayload) => void | Promise<void>;
  onRefundCredit: (payload:PartyRefundPayload) => void;
  onEditSourcePayment: (sourceId:string,payload:PartyPaymentPayload,reason:string) => void;
  onReverseSource: (sourceId:string,reason:string) => void;
  onRecordFinance: (payload:PartyFinancePayload) => void;
  onSetOpening: (payload:PartyOpeningPayload) => void;
  roleBalances?: readonly RoleBalanceInput[];
  showVoided?: boolean;
  onShowVoided?: (show: boolean) => void;
  onContraOffset?: (payload: PartyContraOffsetInput) => Promise<void> | void;
  onPartyAdjustment?: (payload: PartyAdjustmentInput) => Promise<void> | void;
  onArchiveParty?: (reason: string) => Promise<void> | void;
};

export function PartyDetail({
  party, entries, relationship, onRoleChange, onEditParty, onNewInvoice, onAddNote, onEditNote, onDeleteNote,
  statement, balanceSummary, visibleRows, flashedRowId, range, onRange, kind, onKind, ledgerQuery, onLedgerQuery,
  pageSize, onPageSize, onResetLedger, onStatement, page, pages, onPage, actionsForRow,
  onLedgerAction, statementOpen, onCloseStatement, sources, onRecordPayment, onRefundCredit,
  onEditSourcePayment, onReverseSource, onRecordFinance, onSetOpening,
  roleBalances, showVoided = false, onShowVoided, onContraOffset, onPartyAdjustment, onArchiveParty,
  vendorProfile,onOpenVendorWork
}: PartyDetailProps) {
  const {text,language}=useUiCopy();
  const {state:tenant}=useTenantSettings();
  const smsReminderState = useSyncExternalStore(
    subscribeSmsReminderState,
    readSmsReminderState,
    readSmsReminderState,
  );
 const recoveryDelete=useRecoveryDelete();
  const [tab, setTab] = useState<Tab>('ledger');
  const [vendorSide,setVendorSide]=useState<VendorSide>('payable');
  const [note, setNote] = useState('');
  const [editingNote, setEditingNote] = useState<LedgerEntry | null>(null);
  const [editText, setEditText] = useState('');
  const [deleteNote, setDeleteNote] = useState<LedgerEntry | null>(null);
  const [attachment, setAttachment] = useState<LedgerEntry | null>(null);
  const [viewedRow,setViewedRow] = useState<PartyLedgerRow|null>(null);
  const [paymentOpen,setPaymentOpen] = useState(false);
  const [vendorSettlementMode,setVendorSettlementMode]=useState<VendorQuickSettlementMode|null>(null);
  const [refundOpen,setRefundOpen] = useState(false);
  const [financeOpen,setFinanceOpen]=useState(false);
  const [financeStartType,setFinanceStartType]=useState<FinanceTransactionType|undefined>();
  const [openingOpen,setOpeningOpen]=useState(false);
  const [smsOpen,setSmsOpen]=useState(false);
  const [smsDialogMode, setSmsDialogMode] = useState<'reminder' | 'payment_received'>('reminder');
  const [receiptSmsAmount, setReceiptSmsAmount] = useState<number | null>(null);
  const liveSettings = useSyncExternalStore(subscribeSherErpSettings, getHydratedSherErpSettings);
  const multiRoleReceiptBalanceUnlocked = !isSherErpLiveModeActive() || Boolean(liveSettings?.multiRoleReceiptBalanceUnlocked);
  const [includeMultiRoleOnReceipt, setIncludeMultiRoleOnReceipt] = useState<boolean>(
    () => multiRoleReceiptBalanceUnlocked && Boolean(tenant.sections.invoices.showMultiRoleBalanceOnReceipts),
  );
  useEffect(() => {
    setIncludeMultiRoleOnReceipt(
      multiRoleReceiptBalanceUnlocked && Boolean(tenant.sections.invoices.showMultiRoleBalanceOnReceipts),
    );
  }, [multiRoleReceiptBalanceUnlocked, tenant.sections.invoices.showMultiRoleBalanceOnReceipts]);
  const [lastReceipt, setLastReceipt] = useState<{
    label: string;
    build: (includeMulti: boolean) => ReturnType<typeof buildPartyPaymentReceiptProps>;
  } | null>(null);
  const [combinedView, setCombinedView] = useState(false);
  const [selectedCombinedRoles, setSelectedCombinedRoles] = useState<string[]>(() => {
    const trading = party.roles.filter((r) => (DEFAULT_COMBINED_ROLES as readonly string[]).includes(r));
    return trading.length > 0 ? trading : [...party.roles];
  });
  const [contraOpen, setContraOpen] = useState(false);
  const [adjustmentOpen, setAdjustmentOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const existingOpening=activePartyOpening(sources,party.id,relationship);
  const [editorRow,setEditorRow]=useState<PartyLedgerRow|null>(null);
  const [editorMode,setEditorMode]=useState<'edit'|'reverse'>('edit');
  const openDueSms = () => {
    setSmsDialogMode('reminder');
    setSmsOpen(true);
  };
  const openPaymentReceiptSms = () => {
    setSmsDialogMode('payment_received');
    setSmsOpen(true);
  };
  const handleRecordPayment = async (payload: PartyPaymentPayload) => {
    const prevDue = Math.max(0, balanceSummary.due);
    const prevCredit = Math.max(0, balanceSummary.availableCredit);
    const disc = Math.max(0, payload.discount ?? 0);
    const totalCleared = Math.round((payload.amount + disc) * 100) / 100;
    const appliedToDue = Math.min(prevDue, totalCleared);
    const advanceAdded = Math.max(0, Math.round((payload.amount - Math.min(prevDue, payload.amount)) * 100) / 100);
    const nextDue = Math.max(0, Math.round((prevDue - appliedToDue) * 100) / 100);
    const nextCredit = Math.round((prevCredit + advanceAdded) * 100) / 100;
    const isAdvance = Boolean(payload.keepExcessAsAdvance) || prevDue <= 0 || advanceAdded > 0;
    await onRecordPayment(payload);
    const firstSplit = payload.splits[0];
    const receiptId = `PAY-${payload.relationship === 'Customer' ? 'C' : 'S'}-${payload.date.replace(/-/g, '')}`;
    setLastReceipt({
      label: isAdvance
        ? text(
            `${payload.relationship} advance saved (${taka(payload.amount)}). Print receipt?`,
            `${payload.relationship === 'Customer' ? 'ক্রেতার' : 'সরবরাহকারীর'} অগ্রিম জমা (${taka(payload.amount)})। রসিদ প্রিন্ট করবেন?`,
          )
        : text(
            `Payment saved (${taka(payload.amount)}). Print receipt?`,
            `পেমেন্ট সংরক্ষিত হয়েছে (${taka(payload.amount)})। রসিদ প্রিন্ট করবেন?`,
          ),
      build: (includeMulti) =>
        buildPartyPaymentReceiptProps({
          role: payload.relationship,
          kind: isAdvance ? 'advance' : 'payment',
          receiptId,
          date: payload.date,
          partyName: party.name,
          partyPhone: party.phone,
          amount: payload.amount,
          discount: disc,
          previousDue: prevDue,
          previousCredit: prevCredit,
          appliedToDue: isAdvance ? appliedToDue : undefined,
          advanceAdded: isAdvance ? (advanceAdded > 0 ? advanceAdded : payload.amount) : undefined,
          remainingDue: nextDue,
          remainingCredit: nextCredit,
          method: firstSplit?.method || 'Cash',
          account: resolveMoneyAccountName(firstSplit?.accountId),
          payments: payload.splits.map((s) => ({
            id: s.id,
            method: s.method,
            account: resolveMoneyAccountName(s.accountId),
            amount: s.amount,
          })),
          note: payload.reason,
          showMultiRoleBalance: includeMulti,
          multiRoleBalances: toMultiRoleBalanceEntries(roleBalances),
          language,
        }),
    });
    if (
      relationship === 'Customer' &&
      payload.amount > 0 &&
      readSmsReminderState().config.autoReminders.paymentReceived
    ) {
      setReceiptSmsAmount(payload.amount);
    }
  };
  const handleRefundCredit = (payload: PartyRefundPayload) => {
    const prevCredit = Math.max(0, balanceSummary.availableCredit);
    const nextCredit = Math.max(0, Math.round((prevCredit - payload.amount) * 100) / 100);
    const currentDue = Math.max(0, balanceSummary.due);
    onRefundCredit(payload);
    const firstSplit = payload.splits[0];
    setLastReceipt({
      label: text(
        `${payload.relationship} credit refund saved (${taka(payload.amount)}). Print receipt?`,
        `${payload.relationship === 'Customer' ? 'ক্রেতার' : 'সরবরাহকারীর'} অগ্রিম ফেরত (${taka(payload.amount)})। রসিদ প্রিন্ট করবেন?`,
      ),
      build: (includeMulti) =>
        buildPartyCreditRefundReceiptProps({
          role: payload.relationship,
          receiptId: `REF-${payload.relationship === 'Customer' ? 'C' : 'S'}-${payload.date.replace(/-/g, '')}`,
          date: payload.date,
          partyName: party.name,
          partyPhone: party.phone,
          amount: payload.amount,
          previousCredit: prevCredit,
          remainingCredit: nextCredit,
          currentDue,
          method: firstSplit?.method || 'Cash',
          account: resolveMoneyAccountName(firstSplit?.accountId),
          reason: payload.reason,
          showMultiRoleBalance: includeMulti,
          multiRoleBalances: toMultiRoleBalanceEntries(roleBalances),
          language,
        }),
    });
  };
  const handleRecordFinance = (payload: PartyFinancePayload) => {
    const prevNet = balanceSummary.netBalance;
    const isPayable = payload.relationship === 'Lender' || payload.relationship === 'Owner';
    const prevPrimary = isPayable ? (prevNet < 0 ? -prevNet : 0) : prevNet > 0 ? prevNet : 0;
    const delta =
      payload.financeType === 'Borrower Debit' || payload.financeType === 'Opening Borrower Loan'
        ? payload.amount
        : payload.financeType === 'Borrower Credit'
          ? -payload.amount
          : payload.financeType === 'Lender Credit' || payload.financeType === 'Opening Loan' || payload.financeType === 'Owner Credit' || payload.financeType === 'Opening Owner Capital'
            ? -payload.amount
            : payload.amount;
    const nextNet = Math.round((prevNet + delta) * 100) / 100;
    const nextPrimary = isPayable ? (nextNet < 0 ? -nextNet : 0) : nextNet > 0 ? nextNet : 0;
    const nextOpposite = isPayable ? (nextNet > 0 ? nextNet : 0) : nextNet < 0 ? -nextNet : 0;
    onRecordFinance(payload);
    const firstSplit = payload.splits[0];
    setLastReceipt({
      label: text(
        `${payload.financeType} saved (${taka(payload.amount)}). Print receipt?`,
        `${payload.financeType} সংরক্ষিত হয়েছে (${taka(payload.amount)})। রসিদ প্রিন্ট করবেন?`,
      ),
      build: (includeMulti) =>
        buildFinanceTransactionReceiptProps({
          role: payload.relationship as FinanceReceiptRole,
          txType: payload.financeType as FinanceReceiptTxType,
          receiptId: `FIN-${payload.relationship.slice(0, 1)}-${payload.date.replace(/-/g, '')}`,
          date: payload.date,
          partyName: party.name,
          partyPhone: party.phone,
          amount: payload.amount,
          previousBalance: prevPrimary,
          currentBalance: nextPrimary,
          currentOppositeBalance: nextOpposite,
          method: firstSplit?.method || 'Cash',
          account: resolveMoneyAccountName(firstSplit?.accountId),
          reference: payload.reference,
          note: payload.note,
          showMultiRoleBalance: includeMulti,
          multiRoleBalances: toMultiRoleBalanceEntries(roleBalances),
          language,
        }),
    });
  };
  const printLedgerRow = (row: PartyLedgerRow, paperOverride?: PrintPaperSize) => {
    const src = sources.find((item) => item.id === row.sourceId) ?? null;
    const props = buildLedgerRowReceiptProps({
      party,
      relationship,
      row,
      source: src,
      balanceSummary,
      roleBalances,
      showMultiRoleBalance: includeMultiRoleOnReceipt,
      language,
    });
    const paper = paperOverride ?? (tenant.sections.invoices.paper === '58 mm' || tenant.sections.invoices.paper === '80 mm' ? tenant.sections.invoices.paper : 'A4');
    if (!printReceipt(props, undefined, { paperOverride: paper })) {
      toast.error(text('Could not start print preview.', 'প্রিন্ট প্রিভিউ শুরু করা যায়নি।'));
    }
  };
  const doRowAction=(action:PartyAction,row:PartyLedgerRow)=>{
    if(vendorProfile&&action!=='view'){
     onOpenVendorWork?.(vendorSide==='payable'?'taken':'given',row.sourceId);return;
    }
    if(action==='view'){setViewedRow(row);return;}
    if(action==='print'){printLedgerRow(row);return;}
    if(row.source==='opening'){
      if(action==='edit'){setOpeningOpen(true);return;}
      if(action==='delete'||action==='reverse'){setEditorMode('reverse');setEditorRow(row);return;}
    }
    if((action==='edit'||action==='delete'||action==='reverse')&&
       /^party-(payment|refund|finance):/.test(row.sourceId??'')){
      setEditorMode(action==='edit'?'edit':'reverse');setEditorRow(row);return;
    }
    onLedgerAction(action,row);
  };

  const openLedgerAttachment = (row: PartyLedgerRow) => {
    const match = entries.find(entry => entry.attachment &&
      (entry.id === row.sourceId || (row.reference && entry.ref === row.reference)));
    if (match) { setAttachment(match); return; }
    if (row.attachment) setAttachment({
      id: row.id, partyId: row.partyId, date: row.date,
      type: row.source === 'purchase' ? 'purchase' : row.source === 'sale' ? 'invoice' : 'payment',
      ref: row.reference, description: row.description, debit: row.debit, credit: row.credit,
      attachment: row.attachment
    });
  };

  const invoices = entries.filter((e) => e.type === 'invoice' || e.type === 'purchase');
  const payments = entries.filter((e) => e.type === 'payment' || e.type === 'return');
  const notes = entries.filter((e) => e.type === 'note');
  const attachments = entries.filter((e) => e.attachment);
  const shownStatement=vendorProfile?projectVendorPartyLedger(vendorProfile,vendorSide):statement;
  const shownFiltered=vendorProfile?shownStatement.rows.filter(r=>
    fuzzyMatch(ledgerQuery,[r.reference,r.description])):[];
  const shownRows=vendorProfile?shownFiltered.slice(Math.max(0,(page-1)*pageSize),page*pageSize):visibleRows;
  const shownPages=vendorProfile?Math.max(1,Math.ceil(shownFiltered.length/pageSize)):pages;
  const shownActions=(r:PartyLedgerRow)=>vendorProfile?
   [{action:'view' as const,enabled:true},{action:'source' as const,enabled:true}]:actionsForRow(r);

  const tabs: {id: Tab;label: string;count?: number;}[] = [
  { id: 'ledger', label: text('Ledger','খাতা'), count: shownStatement.rows.length },
  { id: 'invoices', label:vendorProfile?text('Bills & Memos','বিল ও মেমো'):text('Invoices','বিল'), count:vendorProfile?vendorProfile.documents.length:invoices.length },
  { id: 'payments', label: text('Payments','পেমেন্ট'), count:vendorProfile?vendorProfile.payments.length:payments.length },
  { id: 'notes', label: text('Notes','মন্তব্য'), count: notes.length },
  { id: 'attachments', label: text('Attachments','ফাইল'), count: attachments.length }];


  const {tabId,panelId,tabProps}=usePartyContentTabs(tab,setTab,tabs);

  const openRoleFinance=(type?:FinanceTransactionType)=>{setFinanceStartType(type);setFinanceOpen(true);};
  const financeActions=partyFinanceActions(relationship);
  const currentBalance=balanceSummary.netBalance;
  const payable = ['Supplier','Lender','Owner','Payee','Vendor'].includes(relationship);
  const biz = tenant.sections.business;
  const shopName = language === 'Bangla' ? (biz.nameBn || biz.name || 'HisabIQ') : (biz.name || 'HisabIQ');
  const shopPhone = biz.phone || '';
  const smsAmount = vendorProfile
    ? (vendorSide === 'payable' ? vendorProfile.summary.takenDuePaisa / 100 : vendorProfile.summary.givenDuePaisa / 100)
    : currentBalance;
  const effectiveRoleBalances: readonly RoleBalanceInput[] =
    roleBalances && roleBalances.length > 0
      ? roleBalances
      : [{
          role: relationship,
          receivablePaisa: currentBalance > 0 ? Math.round(currentBalance * 100) : 0,
          payablePaisa: currentBalance < 0 ? Math.round(-currentBalance * 100) : 0,
        }];
  const combinedSummary = computeCombinedRoleSummary(effectiveRoleBalances, selectedCombinedRoles);
  const toggleCombinedRole = (roleKey: string) => {
    setSelectedCombinedRoles((prev) =>
      prev.includes(roleKey)
        ? (prev.length > 1 ? prev.filter((r) => r !== roleKey) : prev)
        : [...prev, roleKey],
    );
  };

  return (
    <div style={{fontFeatureSettings:'normal',fontVariantNumeric:'proportional-nums'}} className="min-w-0 rounded-xl border border-border bg-card shadow-card">
      <div className="flex flex-wrap items-start gap-4 border-b border-border p-4">
        <PartyAvatar name={party.name} color={party.avatarColor} image={party.image} size={52} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight text-ink">{party.name}</h2>
            {party.nameBn && <span className="font-bn text-sm text-ink-500">{party.nameBn}</span>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {party.roles.length>1 && <div className="min-w-32"><FormSelect title={text("Relationship","সম্পর্কের ধরন")} value={relationship} options={party.roles} onChange={event=>onRoleChange(event.target.value as PartyRole)}/></div>}
            <Button
              size="sm"
              variant={combinedView ? 'default' : 'outline'}
              data-testid="party-combined-view-toggle"
              aria-pressed={combinedView}
              onClick={() => setCombinedView((v) => !v)}
              className="h-7 px-2.5 text-xs"
            >
              <ArrowLeftRight className="size-3.5" />
              {text('Combined View', 'সম্মিলিত হিসাব')}
            </Button>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500">
            <span className="flex gap-1">{party.roles.map((r) => <RoleBadge key={r} role={r} />)}</span>
            <span className="flex items-center gap-1"><Phone className="size-3" /> {party.phone}</span>
            <span className="flex items-center gap-1"><MapPin className="size-3" /> {party.area}</span>
            <span>{text('Last activity','শেষ লেনদেন')} {party.lastActivity}</span>
          </div>
        </div>
        {vendorProfile ?
          <div className="flex flex-wrap gap-2">
            <PartyBalanceCard compact amount={vendorProfile.summary.takenDuePaisa/100}
              copy={{title:['Vendor payable','ভেন্ডরকে দেনা'],
                hint:['You owe vendor','ভেন্ডরকে দেনা'],tone:'payable'}} />
            <PartyBalanceCard compact amount={vendorProfile.summary.givenDuePaisa/100}
              copy={{title:['Vendor receivable','ভেন্ডরের কাছে পাওনা'],
                hint:['Vendor owes you','ভেন্ডরের কাছে পাওনা'],tone:'receivable'}}
              extra={vendorProfile.summary.priceNotSetBaseQty>0 ?
                <p className="mt-1 text-[11px] text-warning">
                  {vendorProfile.summary.priceNotSetBaseQty} {text('units · Price not set','একক · দাম ঠিক হয়নি')}
                </p> : undefined}/>
          </div>
          : <PartyBalanceCard compact relationship={relationship} amount={currentBalance}/>}
      </div>

      {combinedView && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-ink-50/60 px-4 py-2.5 text-xs">
          <div data-testid="party-combined-role-chips" className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-ink-600">{text('Roles included:', 'অন্তর্ভুক্ত ভূমিকা:')}</span>
            {party.roles.map((roleKey) => {
              const active = selectedCombinedRoles.includes(roleKey);
              return (
                <label
                  key={roleKey}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-teal-500 bg-teal-50 text-teal-800 dark:bg-teal-950/60 dark:text-teal-200'
                      : 'border-border bg-card text-ink-500'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={() => toggleCombinedRole(roleKey)}
                    className="size-3 accent-teal-600"
                  />
                  <span>{roleKey}</span>
                </label>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="party-combined-direction-badge"
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                combinedSummary.direction === 'receivable'
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : combinedSummary.direction === 'payable'
                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                    : 'bg-ink-100 text-ink-700'
              }`}
            >
              {language === 'Bangla' ? combinedSummary.labelBn : combinedSummary.labelEn}
            </span>
            <span className="text-[11px] text-ink-500">
              {text('Rec', 'পাওনা')} {taka(combinedSummary.totalReceivablePaisa / 100)} − {text('Pay', 'দেনা')} {taka(combinedSummary.totalPayablePaisa / 100)}
            </span>
            {combinedSummary.includesEquityOrExpenseRole && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-900">
                {text('Includes Owner/Payee', 'মালিক/পেয়ি যুক্ত')}
              </span>
            )}
          </div>
        </div>
      )}

      {vendorProfile?<div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        <Button size="sm" onClick={()=>setVendorSettlementMode('pay')}><Banknote className="size-4"/>{text('Pay Vendor','ভেন্ডরকে টাকা দিন')}</Button>
        <Button size="sm" variant="outline" onClick={()=>setVendorSettlementMode('receive-money')}><HandCoins className="size-4"/>{text('Receive Money','টাকা নিন')}</Button>
        <Button size="sm" variant="outline" onClick={()=>onOpenVendorWork?.('taken')}>{text('Open Vendor Work','ভেন্ডরের কাজ খুলুন')}</Button>
        <Button size="sm" variant="outline" data-testid="party-detail-sms-btn" onClick={openDueSms}>
          <Send className="size-4" />{text('SMS Reminder','SMS রিমাইন্ডার')}
        </Button>
        <Button size="sm" variant="ghost" onClick={()=>setTab('notes')}><StickyNote className="size-4"/> {text('Add note','নোট যোগ করুন')}</Button>
        <FloatingPanel width={260} align="right" label={text('More actions','আরও কাজ')}
          trigger={({toggle,open})=><Button size="sm" variant="outline" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
            <MoreHorizontal className="size-4"/>{text('More','আরও')}
          </Button>}>
          {close=><ActionMenuList role="menu" aria-label={text('More actions','আরও কাজ')}>
            <ActionMenuItem role="menuitem" icon={Pencil} onClick={()=>{close();onEditParty();}}>
              {text('Edit party','পার্টির তথ্য বদলান')}
            </ActionMenuItem>
            <ActionMenuDivider />
            <ActionMenuItem role="menuitem" icon={BookOpen} onClick={()=>{close();onOpenVendorWork?.('ledger');}}>
              {text('Opening balance','শুরুর জের')}
            </ActionMenuItem>
            <ActionMenuItem role="menuitem" icon={Send} onClick={()=>{close();openDueSms();}}>
              {text('SMS Reminder','SMS রিমাইন্ডার')}
            </ActionMenuItem>
            <ActionMenuItem role="menuitem" icon={ArrowLeftRight} onClick={()=>{close();setContraOpen(true);}}>
              {text('Contra / Offset','কন্ট্রা সমন্বয়')}
            </ActionMenuItem>
            <ActionMenuItem role="menuitem" icon={SlidersHorizontal} onClick={()=>{close();setAdjustmentOpen(true);}}>
              {text('Adjustment / Bad Debt','সমন্বয় / অনাদায়ী ঋণ')}
            </ActionMenuItem>
            <ActionMenuItem role="menuitem" icon={Archive} onClick={()=>{close();setArchiveOpen(true);}}>
              {text('Archive party','পার্টি আর্কাইভ')}
            </ActionMenuItem>
          <ActionMenuDivider/><ActionMenuItem icon={Trash2} tone="destructive" disabled={!!recoveryRestriction(partyDeleteReason(party.id),text)} onClick={()=>{close();recoveryDelete.request({kind:'party',id:party.id,label:party.name,revision:JSON.stringify(party)});}}>{text('Delete party','পার্টি মুছুন')}</ActionMenuItem>{recoveryRestriction(partyDeleteReason(party.id),text)&&<p className="px-3 py-2 text-xs text-helper">{recoveryRestriction(partyDeleteReason(party.id),text)}</p>}</ActionMenuList>}
        </FloatingPanel>
       </div>:<>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
        {(relationship==='Customer'||relationship==='Supplier')&&
          <Button size="sm" title={text('Record payment','টাকা নেওয়া-দেওয়ার হিসাব রাখুন')}
            onClick={()=>setPaymentOpen(true)}>
            {(() => {const Icon=partyTradingActionIcons[relationship];return <Icon className="size-4"/>;})()}
            {payable ? text('Make payment','টাকা দিন') : text('Receive payment','টাকা নিন')}
          </Button>}
        {(relationship==='Customer'||relationship==='Supplier')&&
          <Button size="sm" variant="outline" disabled={balanceSummary.refundableCredit<=0}
            title={balanceSummary.refundableCredit>0?text('Refund verified credit as of the selected date','নির্বাচিত তারিখ পর্যন্ত নিশ্চিত জমা টাকা ফেরত দিন'):text('No verified refundable credit yet','ফেরত দেওয়ার মতো নিশ্চিত জমা টাকা নেই')}
            onClick={()=>setRefundOpen(true)}>
            {text('Refund credit','জমা টাকা ফেরত')}
          </Button>}
        {relationship==='Customer'&&
          <Button size="sm" variant="outline" disabled={party.status==='Inactive'} onClick={onNewInvoice}>
            <FilePlus2 className="size-4" />{text('New invoice','নতুন বিল')}
          </Button>}
        {financeActions&&financeActions.map((action,i)=>{const Icon=action.Icon;return <Button size="sm"
          key={action.id} variant={i===0?'default':'outline'}
          onClick={()=>openRoleFinance(action.financeType)}>
            <Icon className="size-4"/>{text(action.label,action.bangla)}
          </Button>;})}
        <Button size="sm" variant="outline" data-testid="party-detail-sms-btn" onClick={openDueSms}>
          <Send className="size-4" />{text('SMS Reminder','SMS রিমাইন্ডার')}
        </Button>
        {party.roles.length>1&&
          <Button size="sm" variant="outline" data-testid="party-contra-offset-btn" onClick={()=>setContraOpen(true)}>
            <ArrowLeftRight className="size-4" />{text('Contra Offset','কন্ট্রা সমন্বয়')}
          </Button>}
        <Button size="sm" variant="outline" data-testid="party-adjustment-btn" onClick={()=>setAdjustmentOpen(true)}>
          <SlidersHorizontal className="size-4" />{text('Adjustment','সমন্বয়')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setTab('notes')}>
          <StickyNote className="size-4" /> {text('Add note','নোট যোগ করুন')}
        </Button>
        <FloatingPanel width={260} align="right" label={text('More actions','আরও কাজ')}
          trigger={({toggle,open})=><Button size="sm" variant="outline" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
            <MoreHorizontal className="size-4"/>{text('More','আরও')}
          </Button>}>
          {close=><ActionMenuList role="menu" aria-label={text('More actions','আরও কাজ')}>
            <ActionMenuItem role="menuitem" icon={Pencil} onClick={()=>{close();onEditParty();}}>
              {text('Edit party','পার্টির তথ্য বদলান')}
            </ActionMenuItem>
            <ActionMenuDivider />
            <ActionMenuItem role="menuitem" icon={BookOpen} onClick={()=>{close();setOpeningOpen(true);}}>
              {existingOpening?text('Edit opening balance','শুরুর জের বদলান'):text('Opening balance','শুরুর জের')}
            </ActionMenuItem>
            <ActionMenuItem role="menuitem" icon={Send} onClick={()=>{close();openDueSms();}}>
              {text('SMS Reminder','SMS রিমাইন্ডার')}
            </ActionMenuItem>
            <ActionMenuItem role="menuitem" icon={Archive} data-testid="party-archive-btn" onClick={()=>{close();setArchiveOpen(true);}}>
              {text('Archive party','পার্টি আর্কাইভ')}
            </ActionMenuItem>
          <ActionMenuDivider/><ActionMenuItem icon={Trash2} tone="destructive" disabled={!!recoveryRestriction(partyDeleteReason(party.id),text)} onClick={()=>{close();recoveryDelete.request({kind:'party',id:party.id,label:party.name,revision:JSON.stringify(party)});}}>{text('Delete party','পার্টি মুছুন')}</ActionMenuItem>{recoveryRestriction(partyDeleteReason(party.id),text)&&<p className="px-3 py-2 text-xs text-helper">{recoveryRestriction(partyDeleteReason(party.id),text)}</p>}</ActionMenuList>}
        </FloatingPanel>
      </div>
       </>}

      {lastReceipt && (
        <PartyTransactionReceiptBar
          label={lastReceipt.label}
          hasMultiRoles={partyHasMultipleRoles(party)}
          includeMultiRole={multiRoleReceiptBalanceUnlocked && includeMultiRoleOnReceipt}
          multiRoleUnlocked={multiRoleReceiptBalanceUnlocked}
          onToggleMultiRole={setIncludeMultiRoleOnReceipt}
          onPrint={(paper) => {
            if (!printReceipt(lastReceipt.build(multiRoleReceiptBalanceUnlocked && includeMultiRoleOnReceipt), undefined, { paperOverride: paper })) {
              toast.error(text('Could not start print preview.', 'প্রিন্ট প্রিভিউ শুরু করা যায়নি।'));
            }
          }}
          onDismiss={() => setLastReceipt(null)}
        />
      )}

      {relationship === 'Customer' && receiptSmsAmount !== null && receiptSmsAmount > 0 && smsReminderState.config.autoReminders.paymentReceived && (
        <div
          data-testid="party-payment-receipt-sms-banner"
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-200 bg-teal-50/70 px-4 py-2 text-xs text-teal-900 dark:border-teal-900/60 dark:bg-teal-950/40 dark:text-teal-100"
        >
          <span className="font-medium">
            {text(
              `Payment received (${taka(receiptSmsAmount)}). Send SMS receipt to ${party.name}?`,
              `পেমেন্ট জমা হয়েছে (${taka(receiptSmsAmount)})। ${party.name}-কে SMS রসিদ পাঠাবেন?`,
            )}
          </span>
          <div className="flex items-center gap-1.5">
            <Button size="sm" data-testid="party-payment-receipt-sms-btn" onClick={openPaymentReceiptSms}>
              <Send className="size-3.5" />
              {text('Send Payment Receipt SMS', 'পেমেন্ট রসিদ SMS পাঠান')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReceiptSmsAmount(null)}>
              {text('Dismiss', 'বাদ দিন')}
            </Button>
          </div>
        </div>
      )}

      <MotionTabList className="flex gap-1 overflow-x-auto border-b border-border px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
        {tabs.map((t) =>
        <button
          key={t.id}
          role="tab"
          {...tabProps(t.id)}
          aria-selected={tab === t.id}
          onClick={() => setTab(t.id)}
          className={`flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
          tab === t.id ? 'text-ink' : 'text-ink-500 hover:text-ink'}`
          }>
          
            {t.label}
            {t.count !== undefined &&
          <span data-testid="party-tab-count" className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors ${tab===t.id ? 'bg-teal-50 text-teal-800' : 'bg-ink-50 text-ink-500'}`}>{t.count}</span>
          }
          <MotionTabIndicator active={tab === t.id} /></button>
        )}
      </MotionTabList>

      {tabs.filter(item=>item.id!==tab).map(item=><div key={item.id} id={panelId(item.id)} role="tabpanel" aria-labelledby={tabId(item.id)} hidden />)}
      <div id={panelId(tab)} role="tabpanel" aria-labelledby={tabId(tab)} tabIndex={0} className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      {(vendorProfile?(!vendorProfile.documents.length&&!vendorProfile.payments.length&&!notes.length):entries.length===0) && tab !== 'notes' && tab !== 'ledger' ?
      <div className="px-4 py-14 text-center">
          <Receipt className="mx-auto size-8 text-helper" />
          <p className="mt-2 font-medium text-ink">{text('No transactions in this period','এই সময়ে কোনো লেনদেন নেই')}</p>
          <p className="mt-1 text-sm text-ink-500">{text('Invoices, payments and notes for','বিল, পেমেন্ট ও মন্তব্য দেখাবে:')} {party.name}</p>
        </div> :

      <div>
          {tab === 'ledger' && <>
            {vendorProfile&&<div className="flex flex-wrap items-center gap-2 border-b border-border bg-ink-50 px-3 py-2 text-xs">
              <span>{text('Account · কোন হিসাব?','কোন হিসাব?')}</span>
              <Button size="sm" variant={vendorSide==='payable'?'default':'outline'}
               onClick={()=>{setVendorSide('payable');onPage(1);}}>{text('Taken · You owe','নিয়েছেন · দেনা')}</Button>
              <Button size="sm" variant={vendorSide==='receivable'?'default':'outline'}
               onClick={()=>{setVendorSide('receivable');onPage(1);}}>{text('Given · Vendor owes','দিয়েছেন · পাওনা')}</Button>
              <span className="ml-auto text-ink-500">{text('Separate running balances','আলাদা চলতি জের')}</span>
             </div>}
            <PartyLedgerToolbar range={range} onRange={onRange} kind={kind} onKind={onKind}
              query={ledgerQuery} onQuery={onLedgerQuery} pageSize={pageSize} onPageSize={onPageSize}
              showVoided={showVoided} onShowVoided={onShowVoided}
              onStatement={onStatement} onReset={onResetLedger}/>
            <LedgerTable statement={shownStatement} visibleRows={shownRows} flashedRowId={flashedRowId} actionsForRow={shownActions}
              onAction={doRowAction} onOpenAttachment={openLedgerAttachment}/>
            <div className="flex items-center justify-between gap-2 px-4 py-2 text-xs text-ink-500">
              <span>{text('Page','পাতা')} {page} {text('of','মোট')} {shownPages} · {shownFiltered.length||shownStatement.rows.length} {text('dated transactions','টি তারিখসহ লেনদেন')}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page<=1} onClick={()=>onPage(page-1)}>{text('Previous','আগের')}</Button>
                <Button size="sm" variant="outline" disabled={page>=shownPages} onClick={()=>onPage(page+1)}>{text('Next','পরের')}</Button>
              </div>
            </div>
            {vendorProfile&&vendorSide==='payable'&&vendorProfile.takenStatement.unpricedSources.length>0&&
             <p className="px-4 py-2 text-xs text-ink-500">{text('Price not set · দাম ঠিক হয়নি','দাম ঠিক হয়নি')} — {vendorProfile.takenStatement.unpricedSources.length} {text('taken record(s). No money amount assigned.','টি নেওয়া পণ্য। এখনো কোনো টাকা ধরা হয়নি।')}</p>}
          </>}
          {(tab === 'invoices' || tab === 'payments') && vendorProfile&&
           <ul className="divide-y divide-border">
            {(tab==='invoices'?vendorProfile.documents:vendorProfile.payments).map(item=>
             <li key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-xs">
              <span className="min-w-0 flex-1"><strong className="text-ink">{item.reference}</strong>
               <span className="ml-2 text-ink-400">{item.date}</span>
               <p className="mt-1 text-ink-500">{item.description}</p></span>
              <strong className="text-ink">{item.moneyPaisa===null?text('Price not set','দাম ঠিক হয়নি'):taka(Math.abs(item.moneyPaisa)/100)}</strong>
              <Button size="sm" variant="ghost" onClick={()=>onOpenVendorWork?.(
                item.bucket==='vendor-receivable'?'given':item.bucket==='supplier-purchase'?'purchases':'taken',
                item.sourceEventId)}>{text('View','দেখুন')}</Button>
             </li>)}
            {!(tab==='invoices'?vendorProfile.documents:vendorProfile.payments).length&&
             <li className="p-8 text-center text-xs text-ink-500">{text('No records yet.','এখনো কোনো রেকর্ড নেই।')}</li>}
           </ul>}
          {(tab === 'invoices' || tab === 'payments') && !vendorProfile &&
        <ul className="divide-y divide-border">
              {(tab === 'invoices' ? invoices : payments).map((e) =>
          <li key={e.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-ink-50 text-ink-500">
                    {tab === 'invoices' ? <FileText className="size-4" /> : <HandCoins className="size-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{e.ref ?? text('Entry','এন্ট্রি')} <span className="font-normal text-ink-400">· {e.date}</span></p>
                    <p className="truncate text-xs text-ink-500">{e.description}</p>
                  </div>
                  <span className="font-semibold text-ink">{taka(e.debit || e.credit)}</span>
                </li>
          )}
              {(tab === 'invoices' ? invoices : payments).length === 0 &&
          <li className="px-4 py-10 text-center text-sm text-ink-500">{text('Nothing here yet.','এখনো কিছু নেই।')}</li>
          }
            </ul>
        }
          {tab === 'attachments' &&
        <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-4">
              {attachments.map((e) =>
          <button key={e.id} onClick={() => setAttachment(e)} className="overflow-hidden rounded-lg border border-border text-left hover:border-teal-300">
                  <div className="flex aspect-[4/3] items-center justify-center bg-ink-50">
                    {e.attachment?.url ?
              <img src={e.attachment.url} alt="" className="h-full w-full object-cover" /> :

              <Paperclip className="size-6 text-helper" />
              }
                  </div>
                  <div className="px-2.5 py-1.5">
                    <p className="truncate text-xs font-medium text-ink">{e.attachment?.name}</p>
                    <p className="text-[11px] text-ink-500">{e.ref} · {e.date}</p>
                  </div>
                </button>
          )}
              {attachments.length === 0 && <p className="col-span-full py-8 text-center text-sm text-ink-500">{text('No attachments.','কোনো ফাইল নেই।')}</p>}
            </div>
        }
        </div>
      }

      {tab === 'notes' &&
      <div className="space-y-3 p-4">
          <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!note.trim()) return;
            onAddNote(note.trim());
            setNote('');
            toast.success(text('Note added','নোট যোগ হয়েছে'));
          }}>
          
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={text("Write a note… e.g. Promised payment on Sunday","নোট লিখুন… যেমন রবিবার টাকা দেবেন")} aria-label={text("New note","নতুন নোট")} />
            <Button type="submit" size="sm" className="h-9">
              <MessageSquare className="size-4" /> {text('Add note','নোট যোগ করুন')}
            </Button>
          </form>
          <ul className="space-y-2">
            {notes.map((n) =>
          <li key={n.id} className="rounded-lg border border-warning/20 bg-warning-bg/50 px-3 py-2 text-[13px] text-ink-700">
                <div className="flex items-start justify-between gap-2">
                  <span className="break-words">{n.description}</span>
                  <span className="flex shrink-0 gap-2">
                    <Button type="button" size="icon" variant="ghost" aria-label={`${text('Edit note','নোট বদলান')} ${n.description}`} className="shrink-0 text-ink-500 hover:bg-ink-100" onClick={()=>{setEditingNote(n);setEditText(n.description);}}><Pencil className="size-4"/></Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={`${text('Delete note','নোট মুছুন')} ${n.description}`} className="shrink-0 text-danger hover:bg-danger-bg" onClick={()=>setDeleteNote(n)}><Trash2 className="size-4"/></Button>
                  </span>
                </div>
                <span className="mt-0.5 block text-[11px] text-ink-400">{n.date} · {text('Note','নোট')}</span>
              </li>
          )}
            {notes.length === 0 && <li className="py-6 text-center text-sm text-ink-500">{text('No notes yet.','এখনো কোনো নোট নেই।')}</li>}
          </ul>
        </div>
      }

      </div>

      <PartyOpeningDialog open={openingOpen} onClose={()=>setOpeningOpen(false)}
        party={party} relationship={relationship} existing={existingOpening} onSubmit={onSetOpening}/>
      {vendorProfile && vendorSettlementMode && <VendorQuickSettlementDialog
        open partyId={party.id} partyName={party.name} mode={vendorSettlementMode}
        onClose={()=>setVendorSettlementMode(null)}/>}
      {recoveryDelete.dialog}
      <PartyStatementDialog
        open={statementOpen}
        onClose={onCloseStatement}
        party={party}
        statement={shownStatement}
        selectedRoles={combinedView && selectedCombinedRoles.length > 0 ? selectedCombinedRoles : [relationship]}
      />
      <PartyContraOffsetDialog
        open={contraOpen}
        onClose={() => setContraOpen(false)}
        party={party}
        onSubmit={onContraOffset}
      />
      <PartyAdjustmentDialog
        open={adjustmentOpen}
        onClose={() => setAdjustmentOpen(false)}
        party={party}
        relationship={relationship}
        onSubmit={onPartyAdjustment}
      />
      <PartyArchiveDialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        party={party}
        roleBalances={effectiveRoleBalances}
        onSubmit={onArchiveParty}
      />
      <SmsReminderDialog
        open={smsOpen}
        onClose={() => setSmsOpen(false)}
        businessName={shopName}
        businessPhone={shopPhone}
        partyId={party.id}
        partyName={party.name}
        partyPhone={party.phone}
        role={relationship}
        amount={smsDialogMode === 'payment_received' && receiptSmsAmount !== null ? receiptSmsAmount : smsAmount}
        initialAlertType={smsDialogMode === 'payment_received' ? 'payment_received' : undefined}
        initialLanguage={language === 'Bangla' ? 'bn' : 'en'}
        onRecorded={() => {
          if (smsDialogMode === 'payment_received') setReceiptSmsAmount(null);
        }}
      />
      {(relationship==='Customer'||relationship==='Supplier')&&<>
        <PartyPaymentDialog open={paymentOpen} party={party} relationship={relationship} sources={sources}
          onClose={()=>setPaymentOpen(false)} onSubmit={handleRecordPayment}/>
        <PartyCreditRefundDialog open={refundOpen} party={party} relationship={relationship} sources={sources}
          onClose={()=>setRefundOpen(false)} onSubmit={handleRefundCredit}/>
      </>}
      {(['Owner','Lender','Borrower'] as PartyRole[]).includes(relationship)&&
        <PartyFinanceDialog open={financeOpen} party={party} relationship={relationship as FinanceRole} initialType={financeStartType}
          onClose={()=>setFinanceOpen(false)} onSubmit={handleRecordFinance}/>}
      <PartyTransactionDialog row={editorRow} mode={editorMode}
        source={sources.find(item=>item.id===editorRow?.sourceId)??null}
        onClose={()=>setEditorRow(null)} onEdit={onEditSourcePayment} onReverse={onReverseSource}/>
      <PartySourceQuickPreview row={viewedRow}
        source={sources.find(item => item.id === viewedRow?.sourceId) ?? null}
        onClose={() => setViewedRow(null)}
        onOpenSource={row => onLedgerAction('source', row)}
        onPrint={printLedgerRow} />
      <Dialog open={!!editingNote} onOpenChange={(open)=>!open&&setEditingNote(null)}>
        <DialogContent role="dialog" aria-modal="true" aria-label={text("Edit party note","পার্টির নোট বদলান")} className="sm:max-w-md">
          <DialogHeader><DialogTitle>{text('Edit note','নোট বদলান')}</DialogTitle><DialogDescription>{text("Update this party's saved note.",'এই পার্টির নোট হালনাগাদ করুন।')}</DialogDescription></DialogHeader>
          <Input aria-label={text("Edit note","নোট বদলান")} value={editText} onChange={event=>setEditText(event.target.value)}/>
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={()=>setEditingNote(null)} >{text('Cancel','বাতিল')}</Button><Button onClick={()=>{if(editingNote&&editText.trim()){onEditNote(editingNote.id,editText.trim());setEditingNote(null);toast.success(text('Note updated','নোট বদলানো হয়েছে'));}}} >{text('Save note','নোট রাখুন')}</Button></div>
        </DialogContent>
      </Dialog>
      <Dialog open={!!deleteNote} onOpenChange={(open)=>!open&&setDeleteNote(null)}>
        <DialogContent role="dialog" aria-modal="true" aria-label={text("Delete party note","পার্টির নোট মুছুন")} className="sm:max-w-md">
          <DialogHeader><DialogTitle>{text('Delete note?','নোট মুছবেন?')}</DialogTitle><DialogDescription>{text('This removes the note and keeps a record in the activity history.','নোটটি মুছে যাবে এবং পরিবর্তনের ইতিহাস সংরক্ষিত থাকবে।')}</DialogDescription></DialogHeader>
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={()=>setDeleteNote(null)} >{text('Keep note','নোট রাখুন')}</Button><Button onClick={()=>{if(deleteNote){onDeleteNote(deleteNote.id);setDeleteNote(null);toast.success(text('Note deleted','নোট মুছে গেছে'));}}} >{text('Confirm delete','নিশ্চিত মুছুন')}</Button></div>
        </DialogContent>
      </Dialog>
      <PartyAttachmentQuickPreview attachment={attachment?.attachment ? {
        name: attachment.attachment.name, url: attachment.attachment.url,
        reference: attachment.ref, date: attachment.date
      } : null} onClose={() => setAttachment(null)} />
    </div>);

}
