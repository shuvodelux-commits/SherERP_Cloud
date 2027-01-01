import {sourceDeleteErrorCopy} from '../deletion/errorCopy';
import {useRecoveryDelete} from '../recovery/useRecoveryDelete';
import {partyDeleteReason} from '../recovery/adapters';
import {useTenantSettings} from '../settings/TenantSettingsProvider';
import {sourceDeleteAuthority} from '../deletion/authority';
import {SourceDeleteAction} from '../deletion/SourceDeleteAction';
import { MotionTabList, MotionTabIndicator } from '../motion/MotionTabList';
import {matchesSearch as fuzzyMatch} from '../utils/fuzzySearch';
import { FeedbackState } from '../components/FeedbackState';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownToLine,
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Paperclip,
  Plus,
  Printer,
  Search,
  Filter,
  RotateCcw,
  Settings2
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { PartyActionSheet } from '../components/parties/PartyActionSheet';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useActionFeedback } from '../hooks/useActionFeedback';
import { useRowFlash } from '../hooks/useRowFlash';
import { AnimatedAdvancedFilters } from '../components/layout/AnimatedAdvancedFilters';
import { FormSelect } from '../components/FormSelect';
import { AppDateRangePicker } from '../components/AppDateRangePicker';
import { datePreset, expenseDateIso, formatRange, type IsoRange } from '../utils/dateRange';
import { Input } from '../components/Input';
import { PageHeader } from '../components/PageHeader';
import {useUiCopy} from '../i18n/useUiCopy';
import {documentLabel,documentMethod} from '../i18n/documentCopy';
import { StatusBadge } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { BillDialog } from '../components/purchases/BillDialog';
import { BillDetailDialog, type BillDetail } from '../components/purchases/BillDetailDialog';
import { FinancePaymentSplitEditor, type FinancePaymentDraft } from '../components/finance/FinancePaymentSplitEditor';
import { useMoneyAccounts } from '../components/common/MoneyAccountPicker';
import { CASH_DRAWER_ID, invalidateSherErpDomains } from '../data/moneyAccountsStore';
import type { FinanceAccount } from '../data/financeAccounts';
import { expensePaymentMethods, getExpensePreviewSnapshot, subscribeExpensePreview, savePreviewExpense, cancelPreviewExpense, attachPreviewExpenseReceipt } from '../data/expensePreviewStore';
import { getPartyPreviewSnapshot, subscribePartyPreview, dispatchPartyPreview } from '../data/partyPreviewStore';
import { computePartyBalanceSummary } from '../utils/partyLedger';
import { PartyEditorDialog } from '../components/parties/PartyEditorDialog';
import { FloatingPanel } from '../components/layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider, ActionMenuTrigger } from '../components/layout/ActionMenu';
import { Eye, Pencil, Ban, Banknote, AlertTriangle } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../components/Dialog';
import { printReport, downloadReport } from '../utils/reportOutput';
import { availableParties, expenseCategoryRecords, createPreviewExpenseCategory, renamePreviewExpenseCategory, setPreviewExpenseCategoryActive } from '../data/erpDemoStore';
import {
  createSherErpExpenseCategory,
  createSherErpExpensePayee,
  deleteSherErpRecordByModule,
  getHydratedSherErpExpenseSettings,
  isSherErpLiveModeActive,
  persistSherErpExpense,
  persistSherErpExpenseCreate,
  persistSherErpExpensePayDue,
  persistSherErpExpenseUpdate,
  setSherErpExpenseCategoryStatus,
  updateSherErpExpenseCategory,
  updateSherErpExpensePayee,
  withSuppressedLiveWriteHooks,
} from '../integration/shererp-live-store.ts';
import type { Expense, Party } from '../types/erp';
import { taka } from '../utils/currency';

type Tab = 'expenses' | 'categories' | 'payees' | 'reports';

const reportPaymentMethods = expensePaymentMethods;

function paymentsFor(expense: Expense) {
  if (expense.payments?.length) return expense.payments;
  if (expense.paid <= 0) return [];
  return [{ id: `legacy-${expense.id}`, method: expense.method, amount: expense.paid }];
}

function paymentLabel(expense: Expense) {
  const payments = paymentsFor(expense);
  if (payments.length > 1) return 'Multiple';
  return payments[0]?.method ?? expense.method;
}

const payeesForPreview = () => availableParties()
  .filter((party) => party.roles.some((role) => role === 'Payee' || role === 'Vendor'))
  .map((party) => ({
    id: party.id,
    name: party.name,
    phone: party.phone,
    active: party.status !== 'Inactive',
    lastUsed: party.lastActivity
  }));

function ReceiptThumb({ src, onClick }: { src?: string; onClick: () => void }) {
  const {text}=useUiCopy();
  if (!src) return <span className="text-xs text-helper">—</span>;
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="group relative block size-8 overflow-hidden rounded-md border border-border"
      aria-label={text("View receipt","রসিদ দেখুন")}>
      <img src={src} alt="" className="h-full w-full object-cover" />
      <span className="absolute inset-0 flex items-center justify-center bg-inverse/40 opacity-0 transition-opacity group-hover:opacity-100">
        <Paperclip className="size-3 text-white" />
      </span>
    </button>
  );
}

export function Expenses() {
  const {currentAuthority}=useTenantSettings();
  const recoveryDelete=useRecoveryDelete();
  const {text,language,showHelper}=useUiCopy();
  const liveMode = isSherErpLiveModeActive();
  const isMobile = useMediaQuery('(max-width: 639px)');
  const [mobileMenuExpense, setMobileMenuExpense] = useState<Expense | null>(null);
  const [tab, setTab] = useState<Tab>('expenses');
  const { expenses, audit } = useSyncExternalStore(subscribeExpensePreview, getExpensePreviewSnapshot);
  useSyncExternalStore(subscribePartyPreview, getPartyPreviewSnapshot);
  const payees = payeesForPreview();
  const [, refreshCategories] = useState(0);
  const categories = expenseCategoryRecords();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = expenses.find(item => item.id === selectedId);
  const selectedPayee = selected?.payeeId ? payees.find((p) => p.id === selected.payeeId) : undefined;
  const selectedPayeeSummary = selectedPayee
    ? computePartyBalanceSummary(getPartyPreviewSnapshot(), selectedPayee.id, 'Payee')
    : null;
  const detail: BillDetail | null = selected ? {
    billKind: 'expense',
    ref: selected.ref,
    date: selected.date,
    party: selected.payee,
    partyId: selected.payeeId,
    partyPhone: selectedPayee?.phone,
    category: selected.category,
    description: selected.note,
    total: selected.amount,
    paid: selected.paid,
    payments: selected.payments,
    receipt: selected.receipt,
    cancelled: selected.recordStatus === 'Deleted',
    payeePayable: selectedPayeeSummary && selectedPayeeSummary.netBalance < 0 ? -selectedPayeeSummary.netBalance : 0,
    payeeAdvance: selectedPayeeSummary && selectedPayeeSummary.netBalance > 0 ? selectedPayeeSummary.netBalance : 0,
  } : null;
  const [editing, setEditing] = useState<Expense | null>(null);
  const [categoryFilter, setCategoryFilter] = useState('All categories');
  const [payeeFilter, setPayeeFilter] = useState('All payees');
  const [methodFilter, setMethodFilter] = useState('All payment methods');
  const [statusFilter, setStatusFilter] = useState('Active');
  const [showFilters, setShowFilters] = useState(false);
  const [categoryEditor, setCategoryEditor] = useState<{ previous?: string; name: string } | null>(null);
  const [payeeEditor, setPayeeEditor] = useState<{ party?: Party } | null>(null);
  const [cancelling, setCancelling] = useState<Expense | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [payDueTarget, setPayDueTarget] = useState<Expense | null>(null);
  const [payDueSplits, setPayDueSplits] = useState<FinancePaymentDraft[]>([
    { id: 'exp-paydue-0', method: 'Cash', accountId: CASH_DRAWER_ID, amount: '' },
  ]);
  const [payDueNotes, setPayDueNotes] = useState('');
  const [payDueBusy, setPayDueBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const moneySnap = useMoneyAccounts();
  const { flashRow, rowProps } = useRowFlash();
  const {
    state: categoryFeedbackState,
    reset: resetCategoryFeedback,
    triggerSuccess: triggerCategorySuccess,
    triggerError: triggerCategoryError,
  } = useActionFeedback();
  const activeExpenses = expenses.filter(item => item.recordStatus !== 'Deleted');
  const activeFilterCount = [categoryFilter !== 'All categories', payeeFilter !== 'All payees', methodFilter !== 'All payment methods', statusFilter !== 'Active'].filter(Boolean).length;
  const resetFilters = () => { setQuery(''); setCategoryFilter('All categories'); setPayeeFilter('All payees'); setMethodFilter('All payment methods'); setStatusFilter('Active'); };
  const reportFor = (items: Expense[], title = 'Expense list') => ({ title, subtitle: 'Expense source preview', headers: ['Reference', 'Date', 'Category', 'Payee', 'Details', 'Amount', 'Paid', 'Due', 'Status'], rows: items.map(e => [e.ref, e.date, e.category, e.payee, e.note, e.amount, e.paid, e.amount - e.paid, e.recordStatus === 'Deleted' ? 'Cancelled' : 'Active']) });
  const printExpenses = (items: Expense[], title?: string) => { const report=reportFor(items,title); if (!printReport({...report,language,subtitle:documentLabel(language,report.subtitle),headers:report.headers.map(h=>documentLabel(language,h)),rows:report.rows.map(row=>row.map((value,index)=>index===8?documentLabel(language,String(value)):value))})) toast.error(text('Allow the print popup and try again.','প্রিন্টের উইন্ডো খুলতে দিন, তারপর আবার চেষ্টা করুন।')); };
  const exportExpenses = (items: Expense[], filename: string) => { const report = reportFor(items); downloadReport(filename, report.headers, report.rows); };
  const openCorrection = (expense: Expense) => { setSelectedId(null); setEditing(expense); setDialogOpen(true); };
  const [query, setQuery] = useState('');
  const [reportRange, setReportRange] = useState<IsoRange>(() => datePreset('This month'));
  const reportExpenses = useMemo(() => expenses.filter((expense) => {
    if (expense.recordStatus === 'Deleted') return false;
    const day = expenseDateIso(expense.date);
    return !!day && (!reportRange.from || day >= reportRange.from) && (!reportRange.to || day <= reportRange.to);
  }), [expenses, reportRange.from, reportRange.to]);
  const reportPeriod = formatRange(reportRange);


  const filteredExpenses = useMemo(() => expenses.filter(expense => {
    const q = query.trim().toLocaleLowerCase();
    const active = expense.recordStatus !== 'Deleted';
    const dueAmt = Math.max(0, Math.round((expense.amount - expense.paid) * 100) / 100);
    const statusOk =
      statusFilter === 'All status'
        ? true
        : statusFilter === 'Due'
          ? active && dueAmt > 0
          : active === (statusFilter === 'Active');
    return statusOk
      && (categoryFilter === 'All categories' || expense.category === categoryFilter)
      && (payeeFilter === 'All payees' || expense.payee === payeeFilter)
      && (methodFilter === 'All payment methods' || paymentsFor(expense).some(payment => payment.method === methodFilter))
      && fuzzyMatch(q,[expense.ref,expense.category,expense.payee,expense.note,paymentLabel(expense),expense.date]);
  }), [expenses, query, categoryFilter, payeeFilter, methodFilter, statusFilter]);
  const total = activeExpenses.reduce((sum, expense) => sum + expense.amount, 0);
  const cash = activeExpenses.reduce((sum, expense) => sum + paymentsFor(expense).filter(p => p.method === 'Cash').reduce((paid, p) => paid + p.amount, 0), 0);
  const bankAndMfs = activeExpenses.reduce((sum, expense) => sum + paymentsFor(expense).filter(p => p.method !== 'Cash').reduce((paid, p) => paid + p.amount, 0), 0);
  const categoryCount = new Set(activeExpenses.map(expense => expense.category)).size;

  const tabs: Array<[Tab, string, string]> = [
    ['expenses', text('Expense list','খরচের তালিকা'), text('History, filters, edit and cancel','খরচের ইতিহাস, খোঁজ ও সংশোধন')],
    ['categories', text('Categories','খরচের ধরন'), text('Expense category settings','খরচের ধরন পরিচালনা')],
    ['payees', text('Payees','টাকা প্রাপক'), text('People and businesses paid','যাদের টাকা দেওয়া হয়')],
    ['reports', text('Reports','রিপোর্ট'), text('Category, payee and payment method analysis','খরচের ধরন ও টাকা দেওয়ার মাধ্যম')]
  ];

  const summary = [
    { label: text('Active expenses','চালু খরচ'), value: taka(total), sub: `${activeExpenses.length} ${text('active entries','টি চালু খরচ')}` },
    { label: text('Cash expenses','নগদ খরচ'), value: taka(cash), sub: text('Paid from cash','নগদে দেওয়া হয়েছে') },
    { label: text('Bank & mobile','ব্যাংক ও মোবাইল'), value: taka(bankAndMfs), sub: text('Bank, bKash, Nagad & card','ব্যাংক, বিকাশ, নগদ ও কার্ড') },
    { label: text('Categories used','খরচের ধরন'), value: String(categoryCount), sub: text('Used in active entries','চালু খরচে ব্যবহার হয়েছে') }
  ];

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title="Expenses"
        titleBn="খরচ"
        description="Record operating expenses, manage categories and payees, and review expense reports."
        descriptionBn="খরচ লিখুন, প্রাপক ও খরচের ধরন দেখুন।"
        actions={
          <Button size="sm" onClick={() => { setEditing(null); setDialogOpen(true); }}>
            <Plus className="size-4" /> {text('Add expense','খরচ যোগ করুন')}
          </Button>
        }
      />

      {!isSherErpLiveModeActive() && <p className="text-xs text-ink-500">{text('UI preview · changes stay in this browser session. Cash and ledger posting require backend integration.','শুধু প্রিভিউ। এই ব্রাউজারেই পরিবর্তন থাকবে; আসল ক্যাশ ও খাতায় লেনদেনের জন্য সার্ভার সংযোগ দরকার।')}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {summary.map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
            <p className="text-[12.5px] text-ink-500">{item.label}</p>
            <p className="mt-0.5 text-lg font-semibold text-ink">{item.value}</p>
            <p className="font-bn text-[11px] text-ink-400">{item.sub}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card shadow-card">
        <MotionTabList className="flex flex-nowrap gap-0 overflow-x-auto border-b border-border px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-1 sm:px-3" role="tablist" aria-label={text('Expense sections','খরচের বিভাগ')}>
          {tabs.map(([id, label, helper]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
              onKeyDown={event => {
                const current = tabs.findIndex(([value]) => value === id);
                const index = event.key === 'Home' ? 0
                  : event.key === 'End' ? tabs.length - 1
                  : event.key === 'ArrowRight' ? (current + 1) % tabs.length
                  : event.key === 'ArrowLeft' ? (current - 1 + tabs.length) % tabs.length
                  : -1;
                if (index < 0) return;
                event.preventDefault();
                setTab(tabs[index][0]);
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
              }}
              title={helper}
              className={`relative flex shrink-0 items-center gap-1 whitespace-nowrap px-1 py-2.5 text-[13px] font-medium sm:gap-1.5 sm:px-2.5 ${
                tab === id ? 'text-ink' : 'text-ink-500 hover:text-ink'
              }`}>
              {label}
              {id === 'expenses' && (
                <span className="hidden rounded bg-ink-50 px-1.5 text-[10.5px] text-ink-500 sm:inline-flex">{expenses.length}</span>
              )}
            <MotionTabIndicator active={tab === id} /></button>
          ))}
        </MotionTabList>

        {tab === 'expenses' && (
          <>
            <div data-expenses-filter-toolbar="" data-erp-one-line-toolbar="" className="border-b border-border p-3">
              <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute z-10 left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-400" />
                  <Input
                    aria-label={text("Search expense, payee, category or reference","খরচ, প্রাপক, ধরন বা রেফারেন্স খুঁজুন")}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="pl-8"
                    placeholder={text("Search expense, payee, category or reference","খরচ, প্রাপক, ধরন বা রেফারেন্স খুঁজুন")}
                  />
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button type="button" variant="outline" size="icon"
                    aria-label={text('Advanced filters','আরও ফিল্টার') + (activeFilterCount ? ' (' + activeFilterCount + ')' : '')}
                    aria-controls="expenses-advanced-filters" aria-expanded={showFilters}
                    onClick={() => setShowFilters(open => !open)}
                    className={'relative size-9 shrink-0 rounded-md ' + (activeFilterCount ? 'border-teal-500 text-teal-700' : 'text-ink-500')}>
                    <Filter className="size-4" aria-hidden="true" />
                    {activeFilterCount > 0 && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-teal-500" />}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => exportExpenses(filteredExpenses, 'hisabiq-expenses.csv')}>
                    <ArrowDownToLine className="size-4" /> {text('Export','ডাউনলোড')}
                  </Button>
                </div>
              </div>
              <AnimatedAdvancedFilters id="expenses-advanced-filters" open={showFilters} collapsibleOnDesktop
                className="mt-2 grid grid-cols-1 gap-2 border-t border-border pt-2 min-[360px]:grid-cols-2 lg:grid-cols-4">
                <FormSelect aria-label={text("Expense category filter","খরচের ধরন বাছুন")} className="min-w-0 w-full" value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)} options={[{value:'All categories',label:text('All categories','সব ধরন')},...new Set([...categories.map(c => c.name), ...expenses.map(e => e.category)])]} />
                <FormSelect aria-label={text("Expense payee filter","টাকা প্রাপক বাছুন")} className="min-w-0 w-full" value={payeeFilter} onChange={e => setPayeeFilter(e.target.value)} options={[{value:'All payees',label:text('All payees','সব প্রাপক')},...new Set([...payees.map(p => p.name), ...expenses.map(e => e.payee)])]} />
                <FormSelect aria-label={text("Expense payment filter","খরচের মাধ্যম বাছুন")} className="min-w-0 w-full" value={methodFilter} onChange={e => setMethodFilter(e.target.value)} options={['All payment methods', ...expensePaymentMethods].map(v=>({value:v,label:text(v,v==='All payment methods'?'সব মাধ্যম':v==='Cash'?'ক্যাশ':v==='Bank'?'ব্যাংক':v==='Card'?'কার্ড':v==='Mobile Banking'?'মোবাইল ব্যাংকিং':v)}))} />
                <div className="flex min-w-0 items-center gap-2">
                  <FormSelect aria-label={text("Expense status filter","খরচের অবস্থা বাছুন")} className="min-w-0 flex-1" value={statusFilter} onChange={e => setStatusFilter(e.target.value)} options={['All status', 'Active', 'Due', 'Cancelled'].map(v=>({value:v,label:text(v,v==='All status'?'সব অবস্থা':v==='Active'?'চালু':v==='Due'?'বকেয়া':'বাতিল')}))} />
                  <Button type="button" variant="outline" size="icon" className="size-9 shrink-0 rounded-md text-ink-500"
                    aria-label={text('Reset filters','ফিল্টার মুছুন')}
                    title={text('Reset all filters','সব ফিল্টার মুছুন')}
                    onClick={resetFilters}>
                    <RotateCcw className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              </AnimatedAdvancedFilters>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px] text-ink-500">
              <span role="status">{text(`Showing ${filteredExpenses.length} of ${expenses.length} expenses`, `মোট ${expenses.length}টির মধ্যে ${filteredExpenses.length}টি খরচ`)}</span>
              <span className="sm:hidden">{text('Swipe sideways for details','বিস্তারিত দেখতে পাশে সরান')}</span>
            </div>
            <div className="overflow-x-auto">
              <Table className="min-w-[940px]" scrollRegionLabel={text("Expense records, swipe for more details","বিস্তারিত দেখতে পাশে সরান")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-4 text-xs">{text('Expense','খরচ')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Category','ধরন')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Payee','প্রাপক')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Receipt','রসিদ')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Method','মাধ্যম')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Reference','রেফারেন্স')}</TableHead>
                  <TableHead className="h-9 text-right text-xs">{text('Amount','টাকা')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Status','অবস্থা')}</TableHead>
                  <TableHead className="sticky right-0 z-10 h-9 w-14 min-w-14 border-l border-border bg-card px-2 text-right text-xs">{text('Action','কাজ')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredExpenses.map((expense) => {
                  const open = () => setSelectedId(expense.id);
                  return (
                    <TableRow key={expense.id} {...rowProps(expense.id)} className="cursor-pointer text-[13px]" onClick={open}>
                      <TableCell className="py-2 pl-4">
                        <span className="font-medium text-ink">{expense.ref}</span>
                        <span data-table-helper="" className="block text-[11px] text-ink-400">{expense.date}</span>
                      </TableCell>
                      <TableCell className="py-2"><StatusBadge tone="neutral">{expense.category}</StatusBadge></TableCell>
                      <TableCell className="py-2">
                        {expense.payeeId ? (
                          <Link
                            to={`/app/parties?id=${expense.payeeId}`}
                            onClick={(event) => event.stopPropagation()}
                            className="font-medium text-teal-700 hover:underline">
                            {expense.payee}
                          </Link>
                        ) : (
                          <span className="text-ink-700">{expense.payee}</span>
                        )}
                        <span data-table-helper="" className="block max-w-[220px] truncate text-[11px] text-ink-400">{expense.note}</span>
                      </TableCell>
                      <TableCell className="py-2"><ReceiptThumb src={expense.receipt} onClick={open} /></TableCell>
                      <TableCell className="py-2 text-ink-600">
                        {paymentLabel(expense) === 'Multiple' ? text('Multiple','একাধিক') : documentMethod(language,paymentLabel(expense))}
                        {expense.payments && expense.payments.length > 1 && (
                          <span data-table-helper="" className="block text-[10.5px] text-ink-400">
                            {expense.payments.map((payment) => payment.method).join(' + ')}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="py-2 text-ink-500">—</TableCell>
                      <TableCell className="py-2 text-right font-medium">
                        <span>{taka(expense.amount)}</span>
                        {expense.recordStatus !== 'Deleted' && Math.round((expense.amount - expense.paid) * 100) > 0 && (
                          <span className="block text-[11px] font-medium text-danger">
                            {text('Due', 'বাকি')}: {taka(Math.max(0, expense.amount - expense.paid))}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="py-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge tone={expense.recordStatus === 'Deleted' ? 'neutral' : (expense.amount - expense.paid > 0.005 ? 'warning' : 'success')} dot>
                            {expense.recordStatus === 'Deleted'
                              ? text('Cancelled','বাতিল')
                              : expense.amount - expense.paid > 0.005
                                ? text('Due','বকেয়া')
                                : text('Active','চালু')}
                          </StatusBadge>
                          {expense.recordStatus !== 'Deleted' && Math.round((expense.amount - expense.paid) * 100) > 0 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid="expense-row-pay-due-btn"
                              className="h-6 px-2 text-[11px]"
                              onClick={(event) => {
                                event.stopPropagation();
                                const dueRem = Math.max(0, Math.round((expense.amount - expense.paid) * 100) / 100);
                                setPayDueTarget(expense);
                                setPayDueSplits([{ id: `exp-paydue-${Date.now()}`, method: 'Cash', accountId: CASH_DRAWER_ID, amount: String(dueRem) }]);
                                setPayDueNotes('');
                                setActionError('');
                              }}
                            >
                              <Banknote className="size-3" /> {text('Pay Due', 'বাকি পরিশোধ')}
                            </Button>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="sticky right-0 z-10 w-14 min-w-14 border-l border-border bg-card px-2 py-1.5 text-right">
                        <div onClick={event => event.stopPropagation()}>
                          {isMobile ? (
                            <ActionMenuTrigger
                              onClick={() => setMobileMenuExpense(expense)}
                              expanded={mobileMenuExpense?.id === expense.id}
                              label={`${text('Actions for','কাজের তালিকা:')} ${expense.ref}`}
                            />
                          ) : (
                            <FloatingPanel label={`${text('Actions for','কাজের তালিকা:')} ${expense.ref}`} width={190} trigger={({toggle,open:expanded}) => <ActionMenuTrigger onClick={toggle} expanded={expanded} label={`${text('Actions for','কাজের তালিকা:')} ${expense.ref}`} />}>
                              {close => <ActionMenuList>
                                <ActionMenuItem icon={Eye} onClick={() => { close(); open(); }}>{text('View','দেখুন')}</ActionMenuItem>
                                <ActionMenuItem icon={Pencil} disabled={expense.recordStatus === 'Deleted'} onClick={() => { close(); openCorrection(expense); }}>{text('Correct','সংশোধন')}</ActionMenuItem>
                                <ActionMenuItem icon={Printer} onClick={() => { close(); printExpenses([expense], expense.ref); }}>{text('Print','প্রিন্ট')}</ActionMenuItem>
                                <ActionMenuDivider />
                                <ActionMenuItem icon={Ban} tone="destructive" disabled={expense.recordStatus === 'Deleted'} onClick={() => { close(); setCancelling(expense); setCancelReason(''); setActionError(''); }}>{text('Cancel expense','খরচ বাতিল')}</ActionMenuItem>
                                {!liveMode && <SourceDeleteAction onReview={expense.recordStatus !== 'Deleted' ? () => {close();setCancelling(expense);setCancelReason('');setActionError('');} : undefined} reason="The expense is already cancelled; its history is retained."/>}
                              </ActionMenuList>}
                            </FloatingPanel>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {!filteredExpenses.length && (
                  <TableRow>
                    <TableCell colSpan={9} className="p-0">
                      <FeedbackState
                        compact
                        kind={expenses.length === 0 ? 'empty' : 'no-results'}
                        title={expenses.length === 0 ? text('No expenses yet', 'এখনো কোনো খরচ নেই') : text('No expenses match', 'কোনো খরচ মেলেনি')}
                        titleBn={expenses.length === 0 ? 'দোকানের দৈনন্দিন খরচ যোগ করলে এখানে দেখাবে।' : 'অন্য তারিখ বা ফিল্টার দিয়ে খুঁজুন।'}
                        action={expenses.length === 0
                          ? { label: text('Add expense', 'খরচ যোগ করুন'), onClick: () => { setEditing(null); setDialogOpen(true); } }
                          : { label: text('Reset filters', 'ফিল্টার মুছুন'), onClick: resetFilters }}
                      />
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
              </Table>
            </div>
          </>
        )}

        {tab === 'categories' && (
          <div>
            <div className="flex items-center justify-between gap-3 border-b border-border p-3">
              <div>
                <p className="text-[13px] font-medium text-ink">{text("Expense categories","খরচের ধরনসমূহ")}</p>
                <p className="text-[11px] text-ink-500">{text("Manage categories for new entries. Renaming keeps historical expense labels.","নতুন খরচের ধরন যোগ বা বদলান। আগের খরচের তথ্য বদলাবে না।")}</p>
              </div>
              <Button size="sm" onClick={() => { setCategoryEditor({name: ''}); setActionError(''); }}>
                <Plus className="size-4" /> {text("Add category","ধরন যোগ করুন")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px] text-ink-500">
              <span role="status">{text(`${categories.length} categories`, `${categories.length}টি ধরন`)}</span>
              <span className="sm:hidden">{text('Swipe sideways for details','বিস্তারিত দেখতে পাশে সরান')}</span>
            </div>
            <div className="overflow-x-auto">
              <Table className="min-w-[680px]" scrollRegionLabel={text("Expense categories, swipe for more details","বিস্তারিত দেখতে পাশে সরান")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-4 text-xs" >{text('Category','ধরন')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Description','বিবরণ')}</TableHead>
                  <TableHead className="h-9 text-right text-xs">{text('Active total','চালু খরচের মোট')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Status','অবস্থা')}</TableHead>
                  <TableHead className="sticky right-0 z-10 h-9 w-14 min-w-14 border-l border-border bg-card px-2 text-right text-xs">{text('Action','কাজ')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {categories.map(({name: category, active}) => {
                  const amount = activeExpenses.filter((expense) => expense.category === category).reduce((sum, expense) => sum + expense.amount, 0);
                  return (
                    <TableRow key={category} className="text-[13px]">
                      <TableCell className="py-2 pl-4 font-medium text-ink">{category}</TableCell>
                      <TableCell className="py-2 text-ink-500">{text("Operating expense category","দোকানের খরচের ধরন")}</TableCell>
                      <TableCell className="py-2 text-right">{amount ? taka(amount) : '—'}</TableCell>
                      <TableCell className="py-2"><StatusBadge tone={active ? 'success' : 'neutral'} dot>{text(active ? 'Active' : 'Inactive',active ? 'চালু' : 'বন্ধ')}</StatusBadge></TableCell>
                      <TableCell className="sticky right-0 z-10 w-14 min-w-14 border-l border-border bg-card px-2 py-1.5 text-right">
                        <FloatingPanel label={text('Actions for category','খরচের ধরন পরিচালনা:') + ' ' + category} width={190}
                          trigger={({toggle,open:expanded}) => <ActionMenuTrigger expanded={expanded} onClick={toggle} label={text('Actions for category','খরচের ধরন পরিচালনা:') + ' ' + category} />}>
                          {close => <ActionMenuList>
                            <ActionMenuItem icon={Pencil} onClick={() => { close(); setCategoryEditor({previous: category, name: category}); setActionError(''); }}>{text("Edit","সম্পাদনা")}</ActionMenuItem>
                            <ActionMenuDivider />
                            <ActionMenuItem icon={active ? Ban : CheckCircle2} tone={active ? 'destructive' : 'neutral'} onClick={() => {
                              close();
                              const nextActive = !active;
                              setPreviewExpenseCategoryActive(category, nextActive);
                              if (isSherErpLiveModeActive()) {
                                const match = getHydratedSherErpExpenseSettings().categories.find(c => c.name.toLowerCase() === category.toLowerCase());
                                if (match) {
                                  void setSherErpExpenseCategoryStatus(match.id, nextActive ? 'Active' : 'Inactive');
                                }
                              }
                              refreshCategories(n => n + 1);
                            }}>{text(active ? 'Deactivate' : 'Activate',active ? 'বন্ধ করুন' : 'চালু করুন')}</ActionMenuItem><SourceDeleteAction kind="setup"/>
                          </ActionMenuList>}
                        </FloatingPanel>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
              </Table>
            </div>
          </div>
        )}

        {tab === 'payees' && (
          <div>
            <div className="flex items-center justify-between gap-3 border-b border-border p-3">
              <div>
                <p className="text-[13px] font-medium text-ink">{text("Expense payees","টাকা প্রাপকদের তালিকা")}</p>
                <p className="text-[11px] text-ink-500">{text("Reusable payees. Payees with linked transactions cannot be deactivated.","প্রাপকের নাম আবার ব্যবহার করা যাবে। আগের লেনদেন থাকলে বন্ধ করা যাবে না।")}</p>
              </div>
              <Button size="sm" onClick={() => setPayeeEditor({})}>
                <Plus className="size-4" /> {text("Add payee","প্রাপক যোগ করুন")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5 text-[11px] text-ink-500">
              <span role="status">{text(`${payees.length} payees`, `${payees.length}জন প্রাপক`)}</span>
              <span className="sm:hidden">{text('Swipe sideways for details','বিস্তারিত দেখতে পাশে সরান')}</span>
            </div>
            <div className="overflow-x-auto">
              <Table className="min-w-[760px]" scrollRegionLabel={text("Expense payees, swipe for more details","বিস্তারিত দেখতে পাশে সরান")}>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="h-9 pl-4 text-xs" >{text('Payee','প্রাপক')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Phone','ফোন')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Last used','শেষ ব্যবহার')}</TableHead>
                  <TableHead className="h-9 text-right text-xs">{text('Total paid','মোট দেওয়া')}</TableHead>
                  <TableHead className="h-9 text-xs" >{text('Status','অবস্থা')}</TableHead>
                  <TableHead className="sticky right-0 z-10 h-9 w-14 min-w-14 border-l border-border bg-card px-2 text-right text-xs">{text('Action','কাজ')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payees.map((payee) => {
                  const paid = activeExpenses.filter((expense) => expense.payeeId === payee.id).reduce((sum, expense) => sum + expense.paid, 0);
                  return (
                    <TableRow key={payee.id} className="text-[13px]">
                      <TableCell className="py-2 pl-4">
                        <Link to={`/app/parties?id=${payee.id}`} className="font-medium text-teal-700 hover:underline">{payee.name}</Link>
                      </TableCell>
                      <TableCell className="py-2 text-ink-600">{payee.phone || '—'}</TableCell>
                      <TableCell className="py-2 text-ink-500">{payee.lastUsed}</TableCell>
                      <TableCell className="py-2 text-right">{paid ? taka(paid) : '—'}</TableCell>
                      <TableCell className="py-2"><StatusBadge tone={payee.active ? 'success' : 'neutral'} dot>{text(payee.active ? 'Active' : 'Inactive',payee.active ? 'চালু' : 'বন্ধ')}</StatusBadge></TableCell>
                      <TableCell className="sticky right-0 z-10 w-14 min-w-14 border-l border-border bg-card px-2 py-1.5 text-right">
                        <FloatingPanel label={text('Actions for payee','প্রাপকের কাজের তালিকা:') + ' ' + payee.name} width={190}
                          trigger={({toggle,open:expanded}) => <ActionMenuTrigger expanded={expanded} onClick={toggle} label={text('Actions for payee','প্রাপকের কাজের তালিকা:') + ' ' + payee.name} />}>
                          {close => <ActionMenuList>
                            <ActionMenuItem icon={Pencil} onClick={() => { close(); setPayeeEditor({party: availableParties().find(p => p.id === payee.id)}); }}>{text("Edit","সম্পাদনা")}</ActionMenuItem>
                            <ActionMenuDivider />
                            <ActionMenuItem icon={Ban} tone="destructive"
                              disabled={!payee.active || expenses.some(e => e.payeeId === payee.id) || getPartyPreviewSnapshot().sources.some(s => s.partyId === payee.id && s.status === 'Active' && s.kind !== 'note')}
                              title={text("Linked transaction history is retained; linked payees cannot be deactivated.","আগের লেনদেন থাকবে। লেনদেন থাকা প্রাপককে বন্ধ করা যাবে না।")}
                              onClick={() => { close(); try { dispatchPartyPreview({type: 'deactivate-party', id: payee.id}); } catch(e) { toast.error(e instanceof Error ? e.message : text('Could not deactivate payee.','প্রাপক বন্ধ করা যায়নি।')); } }}>{text("Deactivate","বন্ধ করুন")}</ActionMenuItem><SourceDeleteAction module="business" kind="master" reason={partyDeleteReason(payee.id)} onReview={!partyDeleteReason(payee.id)?()=>{close();const p=availableParties().find(p=>p.id===payee.id);if(p)recoveryDelete.request({kind:'party',id:p.id,label:p.name,revision:JSON.stringify(p)});}:undefined}/>
                          </ActionMenuList>}
                        </FloatingPanel>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
              </Table>
            </div>
          </div>
        )}

        {tab === 'reports' && (
          <div className="p-4">
            <div className="mb-4 flex flex-col gap-2 rounded-xl border border-border bg-ink-50/50 p-3 sm:flex-row sm:items-end">
              <div className="w-full sm:w-auto">
                <p className="mb-1 text-[12px] font-medium text-ink">{text("Date range","সময়কাল")} {showHelper&&<span className="font-bn text-ink-400">· সময়কাল</span>}</p>
                <AppDateRangePicker label={text("Expense report date range","খরচের রিপোর্টের তারিখ")} className="w-full sm:w-[280px]"
                  value={reportRange} onChange={setReportRange} />
              </div>

              <div className="flex-1" />
              <Button variant="outline" size="sm" onClick={() => printExpenses(reportExpenses, text('Expense report · ','খরচের রিপোর্ট · ') + reportPeriod)}>
                <Printer className="size-4" /> {text("Print","প্রিন্ট")}
              </Button>
            </div>

            <div className="grid gap-4 xl:grid-cols-3">
              {[
                {
                  title: text('By category','খরচের ধরন অনুযায়ী'),
                  icon: Settings2,
                  rows: Array.from(new Set(reportExpenses.map(e => e.category))).map((category) => ({
                    label: category,
                    value: reportExpenses.filter((expense) => expense.category === category).reduce((sum, expense) => sum + expense.amount, 0)
                  })).filter((row) => row.value > 0)
                },
                {
                  title: text('By payee','প্রাপক অনুযায়ী'),
                  icon: Search,
                  rows: Array.from(new Set(reportExpenses.map((expense) => expense.payee))).map((payee) => ({
                    label: payee,
                    value: reportExpenses.filter((expense) => expense.payee === payee).reduce((sum, expense) => sum + expense.amount, 0)
                  })).sort((a, b) => b.value - a.value).slice(0, 6)
                },
                {
                  title: text('By payment method','পেমেন্টের মাধ্যম অনুযায়ী'),
                  icon: BarChart3,
                  rows: reportPaymentMethods.map((method) => ({
                    label: documentMethod(language,method),
                    value: reportExpenses.reduce((sum, expense) =>
                      sum + paymentsFor(expense)
                        .filter((payment) => payment.method === method)
                        .reduce((paymentSum, payment) => paymentSum + payment.amount, 0), 0)
                  })).filter((row) => row.value > 0).sort((a, b) => b.value - a.value)
                }
              ].map((group) => {
                const max = Math.max(...group.rows.map((row) => row.value), 1);
                const Icon = group.icon;
                return (
                  <div key={group.title} className="rounded-xl border border-border bg-card p-4">
                    <div className="mb-4 flex items-center gap-2">
                      <span className="flex size-8 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
                        <Icon className="size-4" />
                      </span>
                      <div>
                        <p className="text-sm font-semibold text-ink">{group.title}</p>
                        <p className="text-[11px] text-ink-500">{reportPeriod}</p>
                      </div>
                    </div>
                    <div className="space-y-3">
                      {!group.rows.length && <p className="text-xs text-ink-500">{text("No expenses in this date range.","এই সময়ে কোনো খরচ নেই।")}</p>}
                      {group.rows.map((row) => (
                        <div key={row.label}>
                          <div className="mb-1 flex items-center justify-between gap-3 text-xs">
                            <span className="truncate text-ink-600">{documentMethod(language,row.label)}</span>
                            <span className="font-medium text-ink">{taka(row.value)}</span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-ink-50">
                            <div className="h-full rounded-full bg-teal-500" style={{ width: `${Math.max((row.value / max) * 100, 4)}%` }} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <BillDialog mode="expense" open={dialogOpen} expense={editing}
        onOpenChange={open => { setDialogOpen(open); if (!open) setEditing(null); }}
        nextRef={`EXP-${String(Math.max(61, ...expenses.map(e => Number(e.ref.replace('EXP-', '')) || 0)) + 1).padStart(6, '0')}`}
        onSavePurchase={() => undefined}
        onSaveExpenseVoucher={liveMode ? async (voucher) => {
          const res = await persistSherErpExpense(voucher);
          if (!res.ok) {
            const msg = res.message || text('Could not save expense on server.', 'সার্ভারে খরচ সংরক্ষণ করা যায়নি।');
            toast.error(msg);
            throw new Error(msg);
          }
          await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
          const realId = res.data?.expenseId || res.data?.id || '';
          setDialogOpen(false); setEditing(null); setTab('expenses'); resetFilters();
          if (realId) flashRow(realId);
          toast.success(`${realId || text('Expense', 'খরচ')} ${text('saved', 'সংরক্ষিত হয়েছে')}`);
        } : undefined}
        onSaveExpense={async expense => {
          if (isSherErpLiveModeActive()) {
            const res = await persistSherErpExpenseCreate(expense);
            if (!res.ok) {
              const msg = res.message || text('Could not save expense on server.', 'সার্ভারে খরচ সংরক্ষণ করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            const realId = res.data?.expenseId || res.data?.id || expense.id;
            const confirmed = { ...expense, id: realId, ref: realId };
            withSuppressedLiveWriteHooks(() => savePreviewExpense(confirmed));
            await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
            setDialogOpen(false); setEditing(null); setTab('expenses'); resetFilters(); flashRow(confirmed.id);
            toast.success(`${confirmed.ref} ${text('saved','সংরক্ষিত হয়েছে')}`);
            return;
          }
          savePreviewExpense(expense); setDialogOpen(false); setEditing(null); setTab('expenses'); resetFilters(); flashRow(expense.id);
          toast.success(text(`${expense.ref} saved in preview`, `${expense.ref} প্রিভিউতে রাখা হয়েছে`));
        }}
        onSaveCorrection={async (expense, reason) => {
          if (isSherErpLiveModeActive()) {
            const res = await persistSherErpExpenseUpdate(expense, reason);
            if (!res.ok) {
              const msg = res.message || text('Could not update expense on server.', 'সার্ভারে খরচ হালনাগাদ করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            withSuppressedLiveWriteHooks(() => savePreviewExpense(expense, reason));
            await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
            setDialogOpen(false); setEditing(null); setSelectedId(expense.id); flashRow(expense.id);
            toast.success(text('Expense updated','খরচ হালনাগাদ হয়েছে'));
            return;
          }
          savePreviewExpense(expense, reason); setDialogOpen(false); setEditing(null); setSelectedId(expense.id); flashRow(expense.id);
          toast.success(text('Expense preview corrected','প্রিভিউ খরচ সংশোধন হয়েছে'));
        }} />
      <BillDetailDialog bill={detail} onClose={() => setSelectedId(null)}
        onEdit={selected && selected.recordStatus !== 'Deleted' ? () => openCorrection(selected) : undefined}
        onPay={selected && selected.recordStatus !== 'Deleted' ? () => openCorrection(selected) : undefined}
        onReceiptChange={selected && selected.recordStatus !== 'Deleted' ? receipt => attachPreviewExpenseReceipt(selected.id, receipt) : undefined}
        history={audit.filter(e => e.expenseId === selectedId).map(e => `${e.action} · ${e.actorId??''} · ${e.reason || text('New expense','নতুন খরচ')} · ${new Date(e.at).toLocaleString('en-GB', {timeZone: 'Asia/Dhaka'})}`)} />
      <Dialog open={!!categoryEditor} onOpenChange={open => { if (!open) { setCategoryEditor(null); resetCategoryFeedback(); } }}>
        <DialogContent role="dialog" aria-label={text("Expense category editor","খরচের ধরন বদলান")} className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader><DialogTitle>{categoryEditor?.previous ? text('Edit category','ধরন বদলান') : text('Add category','ধরন যোগ করুন')}</DialogTitle><DialogDescription>{text('Choose a short name · খরচের ধরন','সহজ ছোট নাম দিন।')}</DialogDescription></DialogHeader>
          <form onSubmit={event => {
            event.preventDefault();
            if (!categoryEditor) return;
            try {
              const nextName = categoryEditor.name.trim();
              if (categoryEditor.previous) {
                renamePreviewExpenseCategory(categoryEditor.previous, nextName);
                if (isSherErpLiveModeActive()) {
                  const match = getHydratedSherErpExpenseSettings().categories.find(c => c.name.toLowerCase() === categoryEditor.previous!.toLowerCase());
                  if (match) void updateSherErpExpenseCategory(match.id, { name: nextName });
                }
              } else {
                createPreviewExpenseCategory(nextName);
                if (isSherErpLiveModeActive()) {
                  void createSherErpExpenseCategory({ name: nextName });
                }
              }
              triggerCategorySuccess();
              refreshCategories(n => n + 1);
              setCategoryEditor(null);
            } catch(e) {
              triggerCategoryError();
              setActionError(e instanceof Error ? e.message : text('Could not save category.','খরচের ধরন রাখা যায়নি।'));
            }
          }} className="space-y-3">
            <label className="block space-y-1 text-xs font-medium text-ink">{text('Category name','ধরনের নাম')}<Input autoFocus aria-label={text("Category name","খরচের ধরনের নাম")} value={categoryEditor?.name ?? ''} onChange={event => setCategoryEditor(current => current ? {...current, name: event.target.value} : null)} /></label>
            {actionError && <p role="alert" className="text-xs text-danger">{actionError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => { setCategoryEditor(null); resetCategoryFeedback(); }}>{text('Cancel','বাতিল')}</Button>
              <Button
                type="submit"
                feedbackState={categoryFeedbackState}
                workingLabel={text('Saving…','সংরক্ষণ হচ্ছে…')}
                successLabel={text('Saved','সংরক্ষিত')}
                errorLabel={text('Retry','আবার চেষ্টা করুন')}
                className="min-w-[120px]"
              >{text('Save category','ধরন সংরক্ষণ')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {recoveryDelete.dialog}
      <PartyEditorDialog open={!!payeeEditor} party={payeeEditor?.party} defaultRole="Payee" onClose={() => setPayeeEditor(null)} onSave={(party, openings) => {
        if (!party.roles.includes('Payee') && !party.roles.includes('Vendor')) throw new Error(text('Keep the Payee or Vendor relationship for expense entries.','খরচের জন্য প্রাপক বা ভেন্ডর পরিচয় রাখুন।'));
        if (payeeEditor?.party) {
          dispatchPartyPreview({type: 'update-party', id: payeeEditor.party.id, patch: party, openings});
          if (isSherErpLiveModeActive()) {
            const match = getHydratedSherErpExpenseSettings().payees.find(p => p.id === payeeEditor.party!.id || p.name.toLowerCase() === payeeEditor.party!.name.toLowerCase());
            if (match) void updateSherErpExpensePayee(match.id, { name: party.name, phone: party.phone });
          }
        } else {
          dispatchPartyPreview({type: 'create-party', party, openings});
          if (isSherErpLiveModeActive()) {
            void createSherErpExpensePayee({ name: party.name, phone: party.phone });
          }
        }
      }} />
      <PartyActionSheet
        open={!!mobileMenuExpense}
        onClose={() => setMobileMenuExpense(null)}
        title={mobileMenuExpense ? `${mobileMenuExpense.ref} · ${taka(mobileMenuExpense.amount)}` : ''}
        titleBn={text('Expense Actions', 'খরচ সংক্রান্ত কাজ')}
        side="bottom"
      >
        {mobileMenuExpense && (
          <div data-mobile-expense-sheet="" role="group" aria-label={`${text('Actions for','কাজের তালিকা:')} ${mobileMenuExpense.ref}`} className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {[
              { key: 'view', icon: Eye, label: text('View','দেখুন'), run: () => setSelectedId(mobileMenuExpense.id) },
              { key: 'edit', icon: Pencil, label: text('Correct','সংশোধন'), disabled: mobileMenuExpense.recordStatus === 'Deleted', run: () => openCorrection(mobileMenuExpense) },
              { key: 'print', icon: Printer, label: text('Print','প্রিন্ট'), run: () => printExpenses([mobileMenuExpense], mobileMenuExpense.ref) },
              { key: 'cancel', icon: Ban, label: text('Cancel expense','খরচ বাতিল'), destructive: true, disabled: mobileMenuExpense.recordStatus === 'Deleted', run: () => { setCancelling(mobileMenuExpense); setCancelReason(''); setActionError(''); } },
            ].map(({ key, icon: Icon, label, destructive, disabled, run }) => (
              <button
                key={key}
                type="button"
                disabled={disabled}
                onClick={() => { setMobileMenuExpense(null); run(); }}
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
      <Dialog open={!!cancelling} onOpenChange={open => !open && setCancelling(null)}>
        <DialogContent role="dialog" aria-label={liveMode ? text("Cancel expense","খরচ বাতিল") : text("Cancel expense preview","খরচের প্রিভিউ বাতিল")} className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Cancel','বাতিল করবেন')} {cancelling?.ref}?</DialogTitle>
            <DialogDescription>
              {liveMode
                ? text('Cancels this expense, reverses the cash/bank balance, and records an audit entry.', 'এই খরচ বাতিল হবে, ক্যাশ বা ব্যাংকের জের সমন্বয় হবে এবং অডিট লগে সংরক্ষিত থাকবে।')
                : text('The original preview record stays in history. This does not refund money or reverse backend ledger entries.','আগের প্রিভিউ রেকর্ড ইতিহাসে থাকবে। এতে টাকা ফেরত বা আসল খাতায় উল্টো লেনদেন হবে না।')}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm">{cancelling?.payee} · {taka(cancelling?.amount ?? 0)}</p>
          {cancelling && cancelling.paid > 0 && (
            <div
              role="status"
              data-testid="expense-delete-linked-paydue-warning"
              className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                {text(
                  `Deleting this voucher will atomically reverse ${taka(cancelling.paid)} across initial payments and any linked Pay Due settlements.`,
                  `এই ভাউচার বাতিল করলে প্রাথমিক পেমেন্ট এবং যুক্ত সব বকেয়া পরিশোধ (মোট ${taka(cancelling.paid)}) স্বয়ংক্রিয়ভাবে রিভার্স হবে।`,
                )}
              </span>
            </div>
          )}
          {!liveMode && <p className="text-xs text-ink-600">{text('This source is excluded from active expense totals. Its original paid amount stays in history; no money is refunded.','এই মূল খরচ চালু খরচের মোট থেকে বাদ যাবে। আগের জমার টাকা ইতিহাসে থাকবে; টাকা ফেরত হবে না।')}</p>}
          <label className="space-y-1 text-xs font-medium text-ink">{text('Reason · কেন বাতিল','বাতিলের কারণ')}<Input aria-label={text("Expense cancellation reason","খরচ বাতিলের কারণ")} value={cancelReason} onChange={e => setCancelReason(e.target.value)} /></label>
          {actionError && <p role="alert" className="text-xs text-danger">{actionError}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelling(null)}>{text('Keep expense','খরচ রাখুন')}</Button>
            <Button onClick={async () => {
              if (!cancelling) return;
              try {
                const auditActor = sourceDeleteAuthority(currentAuthority(), 'money', cancelling.id, cancelReason);
                if (liveMode) {
                  const res = await deleteSherErpRecordByModule({
                    moduleKey: 'expense',
                    recordId: cancelling.id,
                    reason: cancelReason.trim(),
                  });
                  if (!res.ok) {
                    setActionError(res.message || text('Could not cancel expense.', 'খরচ বাতিল করা যায়নি।'));
                    return;
                  }
                  await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
                }
                cancelPreviewExpense(cancelling.id, cancelReason, auditActor.actorId, JSON.stringify(cancelling));
                setCancelling(null);
                toast.success(liveMode ? text('Expense cancelled', 'খরচ বাতিল হয়েছে') : text('Expense cancelled in preview','প্রিভিউ খরচ বাতিল হয়েছে'));
              } catch(e) {
                setActionError(sourceDeleteErrorCopy(e, text));
              }
            }}>{text('Confirm cancellation','বাতিল নিশ্চিত করুন')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!payDueTarget} onOpenChange={(nextOpen) => { if (!nextOpen && !payDueBusy) setPayDueTarget(null); }}>
        <DialogContent role="dialog" aria-modal="true" data-testid="expense-pay-due-dialog" className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
          {payDueTarget && (() => {
            const remainingDue = Math.max(0, Math.round((payDueTarget.amount - payDueTarget.paid) * 100) / 100);
            const totalPayNow = Math.round(
              payDueSplits.reduce(
                (s, r) => s + (r.amount.trim() === '' && payDueSplits.length === 1 ? remainingDue : (Number(r.amount) || 0)),
                0,
              ) * 100,
            ) / 100;
            return (
              <>
                <DialogHeader>
                  <DialogTitle>{text('Pay expense due', 'খরচের বাকি পরিশোধ')} · {payDueTarget.ref}</DialogTitle>
                  <DialogDescription>
                    {payDueTarget.category}{payDueTarget.payee ? ` · ${payDueTarget.payee}` : ''} · {text('Remaining due', 'বাকি টাকা')}: <strong>{taka(remainingDue)}</strong>
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <FinancePaymentSplitEditor
                    accounts={moneySnap.accounts as unknown as FinanceAccount[]}
                    rows={payDueSplits}
                    onChange={setPayDueSplits}
                    totalAmount={remainingDue}
                    enforceOutflowGuard
                  />
                  <label className="block space-y-1 text-xs font-medium text-ink">
                    <span>{text('Notes (optional)', 'মন্তব্য (ঐচ্ছিক)')}</span>
                    <Input
                      value={payDueNotes}
                      onChange={(e) => setPayDueNotes(e.target.value)}
                      placeholder={text('Optional settlement note', 'পরিশোধের মন্তব্য')}
                    />
                  </label>
                  {actionError && <p role="alert" className="text-xs text-danger">{actionError}</p>}
                </div>
                <DialogFooter>
                  <Button type="button" variant="outline" disabled={payDueBusy} onClick={() => setPayDueTarget(null)}>
                    {text('Cancel', 'বাতিল')}
                  </Button>
                  <Button
                    type="button"
                    data-testid="expense-pay-due-confirm-btn"
                    disabled={payDueBusy || totalPayNow <= 0 || totalPayNow > remainingDue + 0.005}
                    onClick={async () => {
                      const legs = payDueSplits
                        .map((r) => ({
                          method: r.method,
                          amount: r.amount.trim() === '' && payDueSplits.length === 1 ? remainingDue : (Number(r.amount) || 0),
                          bankAccountId: r.method === 'Cash' ? undefined : r.accountId || undefined,
                          account: moneySnap.accounts.find((a) => a.id === r.accountId)?.name || undefined,
                        }))
                        .filter((r) => r.amount > 0);
                      if (legs.length === 0) return;
                      setPayDueBusy(true);
                      setActionError('');
                      try {
                        if (liveMode) {
                          const res = await persistSherErpExpensePayDue({
                            expenseId: payDueTarget.id,
                            payments: legs,
                            notes: payDueNotes.trim() || undefined,
                          });
                          if (!res.ok) {
                            setActionError(res.message || text('Could not record due payment.', 'বকেয়া পরিশোধ সংরক্ষণ করা যায়নি।'));
                            return;
                          }
                          await invalidateSherErpDomains(['bank', 'cash', 'expenses', 'parties', 'dashboard']);
                        }
                        const updated: Expense = {
                          ...payDueTarget,
                          paid: Math.min(payDueTarget.amount, Math.round((payDueTarget.paid + totalPayNow) * 100) / 100),
                        };
                        withSuppressedLiveWriteHooks(() => savePreviewExpense(updated, payDueNotes.trim() || 'Pay Due'));
                        flashRow(payDueTarget.id);
                        setPayDueTarget(null);
                        toast.success(text('Expense due paid', 'খরচের বাকি পরিশোধ হয়েছে'));
                      } finally {
                        setPayDueBusy(false);
                      }
                    }}
                  >
                    {payDueBusy ? text('Saving…', 'সংরক্ষণ হচ্ছে…') : text(`Confirm Pay Due (${taka(totalPayNow)})`, `বাকি পরিশোধ নিশ্চিত (${taka(totalPayNow)})`)}
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}
