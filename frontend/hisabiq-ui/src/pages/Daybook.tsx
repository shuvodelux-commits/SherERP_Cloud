import { useEffect, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowDownToLine, ArrowUpRight, CalendarClock, Printer, WalletCards } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { FeedbackState } from '../components/FeedbackState';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../components/Dialog';
import { Input } from '../components/Input';
import {downloadReport,printReport} from '../utils/reportOutput';
import { PageHeader } from '../components/PageHeader';
import {useUiCopy} from '../i18n/useUiCopy';
import { useModuleSettingsAction } from '../settings/ModuleSettingsToolbarContext';
import {documentLabel} from '../i18n/documentCopy';
import { StatusBadge } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { Tooltip } from '../components/Tooltip';
import { DaybookActions } from '../components/daybook/DaybookActions';
import { DaybookFilters, type DaybookFilterState } from '../components/daybook/DaybookFilters';
import { AnimatedSegmentedSwitch } from '../components/layout/AnimatedSegmentedSwitch';
import { TransactionDetailsDialog } from '../components/daybook/TransactionDetailsDialog';
import { useUserPreferences } from '../contexts/UserPreferencesContext';
import { daybookTransactions } from '../data/daybook';
import type { UnifiedTransaction } from '../types/transactions';
import { taka } from '../utils/currency';
import { businessToday } from '../utils/dateRange';
import { cashflowSummary, filterDaybookTransactions } from '../utils/daybook';
import { dateForView } from '../utils/transactionDates';
import {
  deleteSherErpDaybookRecord,
  fetchSherErpDaybookTransactions,
  isSherErpLiveModeActive,
} from '../integration/shererp-live-store.ts';

function statusTone(status: UnifiedTransaction['status']) {
  if (status === 'Posted') return 'success' as const;
  if (status === 'Deleted') return 'danger' as const;
  if (status === 'Draft') return 'warning' as const;
  return 'neutral' as const;
}

function getDefaultFilters(): DaybookFilterState {
  const today = businessToday();
  return {
    search: '',
    from: today,
    to: today,
    type: 'All types',
    account: 'All accounts',
    user: 'All users',
    status: 'All status'
  };
}

function filtersFromParams(params: URLSearchParams): DaybookFilterState {
  const defaults = getDefaultFilters();
  return {
    search: params.get('q') ?? defaults.search,
    from: params.has('from') ? params.get('from') ?? '' : defaults.from,
    to: params.has('to') ? params.get('to') ?? '' : defaults.to,
    type: params.get('type') ?? defaults.type,
    account: params.get('account') ?? defaults.account,
    user: params.get('user') ?? defaults.user,
    status: params.get('status') ?? defaults.status
  };
}

function paramsFromFilters(current: URLSearchParams, filters: DaybookFilterState) {
  const defaults = getDefaultFilters();
  const next = new URLSearchParams(current);
  const values: Array<[string, string, string]> = [
    ['q', filters.search, defaults.search],
    ['from', filters.from, defaults.from],
    ['to', filters.to, defaults.to],
    ['type', filters.type, defaults.type],
    ['account', filters.account, defaults.account],
    ['user', filters.user, defaults.user],
    ['status', filters.status, defaults.status]
  ];
  for (const [key, value, defaultValue] of values) {
    if (key === 'from' || key === 'to') {
      if (!value) next.set(key, '');
      else if (value === defaultValue) next.delete(key);
      else next.set(key, value);
    } else if (!value || value === defaultValue) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

function toDaybookDeleteModuleKey(source: UnifiedTransaction['source']): string {
  switch (source) {
    case 'sale': return 'sales';
    case 'purchase': return 'purchase';
    case 'expense': return 'expense';
    case 'customer-payment': return 'customer-payment';
    case 'supplier-payment': return 'supplier-payment';
    case 'finance': return 'finance';
    case 'transfer': return 'bank';
    default: return source;
  }
}

export function Daybook() {
  const {text,language,showHelper}=useUiCopy();
  const moduleSettingsAction = useModuleSettingsAction();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { entryDateView, setEntryDateView } = useUserPreferences();
  const liveMode = isSherErpLiveModeActive();
  const [transactions, setTransactions] = useState<UnifiedTransaction[]>(daybookTransactions);
  const [detail, setDetail] = useState<UnifiedTransaction | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UnifiedTransaction | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [filters, setFilters] = useState<DaybookFilterState>(() => {
    const parsed = filtersFromParams(searchParams);
    if (liveMode && !searchParams.has('from') && !searchParams.has('to')) {
      const today = businessToday();
      return { ...parsed, from: today, to: today };
    }
    return parsed;
  });
  const updateFilters = (next: DaybookFilterState) => {
    setFilters(next);
    setSearchParams(paramsFromFilters(searchParams, next), { replace: true });
  };

  useEffect(() => {
    if (!liveMode) return;
    let active = true;
    void fetchSherErpDaybookTransactions({
      from: filters.from || undefined,
      to: filters.to || undefined,
      search: filters.search || undefined,
    }).then(res => {
      if (!active || !res.ok || !res.data) return;
      const rawRows = Array.isArray(res.data.rows)
        ? res.data.rows
        : Array.isArray(res.data.transactions)
          ? res.data.transactions
          : [];
      const mapped: UnifiedTransaction[] = rawRows
        .map((item, idx) => {
          if (!item || typeof item !== 'object') return null;
          const r = item as Record<string, unknown>;
          const id = String(r.id ?? r.sourceId ?? r.recordId ?? r.referenceNo ?? r.reference ?? `db-${idx}`);
          const ref = String(r.referenceNo ?? r.reference ?? r.ref ?? id);
          const mod = String(r.module ?? r.transactionType ?? r.type ?? 'Entry');
          const modLower = mod.toLowerCase();
          const source: UnifiedTransaction['source'] =
            modLower.includes('sale') ? 'sale'
              : modLower.includes('purchase') ? 'purchase'
                : modLower.includes('expense') ? 'expense'
                  : modLower.includes('customer') ? 'customer-payment'
                    : modLower.includes('supplier') ? 'supplier-payment'
                      : modLower.includes('transfer') || modLower.includes('bank') ? 'transfer'
                        : 'finance';
          const txDate = String(r.date ?? r.transactionDate ?? businessToday()).slice(0, 10);
          const cashIn = Number(r.cashIn ?? r.moneyIn ?? r.in ?? 0) || 0;
          const bankIn = Number(r.bankIn ?? 0) || 0;
          const cashOut = Number(r.cashOut ?? r.moneyOut ?? r.out ?? 0) || 0;
          const bankOut = Number(r.bankOut ?? 0) || 0;
          const moneyIn = cashIn + bankIn;
          const moneyOut = cashOut + bankOut;
          const amount = Number(r.amount ?? Math.max(moneyIn, moneyOut)) || 0;
          const accountLabel = String(r.account ?? r.paymentMethod ?? '');
          const isDeleted = r.isDeleted === true || String(r.status ?? 'Posted').toLowerCase() === 'deleted';
          return {
            id,
            source,
            sourceId: String(r.deleteId ?? r.sourceId ?? r.recordId ?? id),
            reference: ref,
            type: String(r.transactionType ?? mod),
            party: String(r.party ?? r.partyName ?? '') || undefined,
            details: String(r.description ?? r.details ?? r.note ?? '') || undefined,
            transactionDate: txDate,
            createdAt: String(r.ts ?? r.createdAt ?? `${txDate}T12:00:00+06:00`),
            postedBy: String(r.createdBy ?? r.postedBy ?? r.user ?? 'Owner'),
            amount,
            moneyIn,
            moneyOut,
            accounts: accountLabel ? [accountLabel] : [],
            status: isDeleted ? 'Deleted' : 'Posted',
            countsTowardCashflow: !modLower.includes('transfer'),
          } as UnifiedTransaction;
        })
        .filter((x): x is UnifiedTransaction => x !== null);
      setTransactions(mapped);
    });
    return () => { active = false; };
  }, [liveMode, filters.from, filters.to, filters.search]);

  const filtered = useMemo(() => filterDaybookTransactions(transactions, {
    ...filters,
    dateView: entryDateView
  }), [entryDateView, filters, transactions]);

  const summary = useMemo(() => cashflowSummary(filtered), [filtered]);

  const goToSource = (transaction: UnifiedTransaction, edit = false) => {
    if (edit) {
      navigate(`/app/audit-ledger?editRef=${encodeURIComponent(transaction.reference)}`);
      return;
    }
    navigate(transaction.sourceRoute || '/app/daybook');
  };

  const reportHeaders=['Date','Type','Reference','Party','Details','Account','Money in','Money out','Posted by','Status'];
  const printHeaders=reportHeaders.map(h=>documentLabel(language,h));
  const reportRow=(transaction:UnifiedTransaction)=>[dateForView(transaction,entryDateView),transaction.type,transaction.reference,transaction.party??'',transaction.details??'',transaction.accounts.join(' + '),transaction.moneyIn,transaction.moneyOut,transaction.postedBy,transaction.status];
  const print=(rows:UnifiedTransaction[],title='Day Book')=>{
    if(!printReport({title:documentLabel(language,title),language,subtitle:`${filters.from||documentLabel(language,'All dates')} — ${filters.to||documentLabel(language,'All dates')} · ${documentLabel(language,entryDateView==='created'?'Created date':'Transaction date')}`,headers:printHeaders,rows:rows.map(reportRow)}))toast.error('Allow the print preview window, then try again.');
  };
  const printTransaction=(transaction:UnifiedTransaction)=>print([transaction],transaction.reference);

  const duplicateTransaction = (transaction: UnifiedTransaction) => {
    if (transaction.source === 'sale') {
      navigate(`/app/pos?mode=duplicate&invoice=${encodeURIComponent(transaction.reference)}`);
    }
  };

  const exportDaybook=()=>downloadReport('hisabiq-daybook.csv',reportHeaders,filtered.map(reportRow));

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <PageHeader
        title="Daybook"
        showModuleSettings={false}
        titleBn="দৈনিক লেনদেন"
        description={liveMode ? 'Daily money in and out. Open any entry to view or edit.' : 'Daily money in and out · Sample data.'}
        descriptionBn={liveMode ? 'দৈনিক টাকা আসা-যাওয়ার হিসাব। বিস্তারিত বা সংশোধনের জন্য মূল লেনদেন খুলুন।' : 'টাকা আসা-যাওয়ার হিসাব · নমুনা তথ্য।'}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <AnimatedSegmentedSwitch
              label={text('Date basis','তারিখের ধরন')}
              value={entryDateView}
              onChange={setEntryDateView}
              options={[
                {value:'transaction',label:text('Transaction Date','লেনদেনের তারিখ')},
                {value:'created',label:text('Created Date','লেখার তারিখ')}
              ]}
            />
            <Button variant="outline" size="sm" onClick={exportDaybook}><ArrowDownToLine className="size-4" /> {text('Export','ডাউনলোড')}</Button>
            <Button variant="outline" size="sm" onClick={() => print(filtered)}><Printer className="size-4" /> {text('Print','প্রিন্ট')}</Button>
            {moduleSettingsAction}
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
          <div className="flex items-center justify-between"><p className="text-[12.5px] text-ink-500">{text('Money In','টাকা এসেছে')} {showHelper&&<span className="font-bn text-[11px]">· টাকা এসেছে</span>}</p><ArrowDownLeft className="size-4 text-success" /></div>
          <p className="mt-0.5 text-lg font-semibold text-success">{taka(summary.moneyIn)}</p>
          <p className="text-[10.5px] text-ink-400">{text('Actual money received in this view','এই সময়ের পাওয়া টাকা')}</p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
          <div className="flex items-center justify-between"><p className="text-[12.5px] text-ink-500">{text('Money Out','টাকা গেছে')} {showHelper&&<span className="font-bn text-[11px]">· টাকা গেছে</span>}</p><ArrowUpRight className="size-4 text-danger" /></div>
          <p className="mt-0.5 text-lg font-semibold text-ink">{taka(summary.moneyOut)}</p>
          <p className="text-[10.5px] text-ink-400">{text('Actual money paid in this view','এই সময়ের দেওয়া টাকা')}</p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
          <div className="flex items-center justify-between"><p className="text-[12.5px] text-ink-500">{text('Net movement','মোট টাকা আসা-যাওয়া')}</p><WalletCards className="size-4 text-helper" /></div>
          <p className={`mt-0.5 text-lg font-semibold ${summary.net < 0 ? 'text-danger' : 'text-ink'}`}>{summary.net < 0 ? '−' : ''}{taka(Math.abs(summary.net))}</p>
          <p className="text-[10.5px] text-ink-400">{text('Internal transfers excluded','নিজের হিসাবের মধ্যে টাকা সরানো বাদ')}</p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3 shadow-card">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-1 text-[12.5px] text-ink-500">{text('Entries','লেনদেন')} <Tooltip content="এই তারিখ বা তারিখের মধ্যে পাওয়া মোট ব্যবসার লেনদেন।" /></p>
            <CalendarClock className="size-4 text-helper" />
          </div>
          <p className="mt-0.5 text-lg font-semibold text-ink">{filtered.length}</p>
          <p className="font-bn text-[10.5px] text-ink-400">নির্বাচিত সময়ের লেনদেন</p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
        <DaybookFilters value={filters} onChange={updateFilters} transactions={transactions} dateView={entryDateView} />

        <div data-daybook-table-scroll="" className="overflow-x-auto">
          <Table className="w-full table-fixed lg:table-auto"
            scrollRegionLabel={text('Daybook transactions, scroll for extra columns','দৈনিক খাতার আরও কলাম দেখতে পাশে সরান')}>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 w-[78px] min-[360px]:w-[96px] px-1 pl-2 text-[11px] lg:w-auto lg:pl-4 lg:text-xs">{text('Date','তারিখ')}</TableHead>
                <TableHead className="h-9 w-[76px] min-[360px]:w-[104px] px-1 text-[11px] lg:w-auto lg:text-xs">{text('Type','ধরন')}</TableHead>
                <TableHead className="h-9 px-1 text-[11px] lg:text-xs"><span className="min-[360px]:hidden">{text('No. / Ref.','নং / রেফ.')}</span><span className="hidden min-[360px]:inline">{text('No. / Reference','নম্বর / রেফারেন্স')}</span></TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-xs">{text('Party','পক্ষ')}</TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-xs">{text('Details','বিবরণ')}</TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-xs">{text('Account','হিসাব')}</TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-right text-xs">{text('Money In','টাকা এসেছে')}</TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-right text-xs">{text('Money Out','টাকা গেছে')}</TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-xs">{text('Posted by','যিনি লিখেছেন')}</TableHead>
                <TableHead className="hidden h-9 lg:table-cell text-xs">{text('Status','অবস্থা')}</TableHead>
                <TableHead className="sticky right-0 z-10 h-9 w-[44px] bg-card px-1 text-right text-xs lg:w-auto lg:pr-4">
                  <span className="sr-only lg:not-sr-only">{text('Action','কাজ')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((transaction) => (
                <TableRow key={transaction.id} className="text-[13px]">
                  <TableCell className="py-2 pl-2 pr-1 text-[11px] lg:pl-4 lg:text-[13px]">
                    <p className="whitespace-nowrap text-[10px] font-medium tracking-tight text-ink min-[360px]:text-[10.5px] lg:text-[13px]">{dateForView(transaction, entryDateView)}</p>
                    {entryDateView === 'transaction' && transaction.createdAt.slice(0, 10) !== transaction.transactionDate && (
                      <p data-table-helper="" className="hidden text-[10.5px] text-ink-400 lg:block">Entered {transaction.createdAt.slice(0, 10)}</p>
                    )}
                  </TableCell>
                  <TableCell className="min-w-0 px-1 py-2 text-[11px] leading-4 lg:text-[13px]"><span className="block max-w-full whitespace-normal break-words font-medium text-ink">{text(transaction.type,transaction.type==='Sale'?'বিক্রি':transaction.type==='Purchase'?'ক্রয়':transaction.type==='Expense'?'খরচ':transaction.type==='Receipt'?'টাকা পাওয়া':transaction.type==='Payment'?'টাকা দেওয়া':transaction.type)}</span>{!transaction.countsTowardCashflow && <span data-table-helper="" className="hidden font-bn text-[10.5px] text-ink-400 lg:block">নিজের অ্যাকাউন্টে টাকা সরানো</span>}</TableCell>
                  <TableCell className="min-w-0 px-1 py-2 font-medium text-teal-700">
                    <span className="block truncate text-[10px] tracking-tight min-[360px]:text-[11px] sm:text-[12px] lg:text-[13px]">{transaction.reference}</span>
                    <span className="block truncate text-[10.5px] font-normal text-ink-500 lg:hidden">{transaction.party || '—'}</span>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell py-2 text-ink-600">{transaction.party || '—'}</TableCell>
                  <TableCell className="hidden lg:table-cell max-w-[230px] py-2"><p className="truncate text-ink-500">{transaction.details || (transaction.due ? `${taka(transaction.due)} ${text('due','বাকি')}` : '—')}</p>{!!transaction.due && <p data-table-helper="" className="font-bn text-[10.5px] text-warning">বাকি আছে {taka(transaction.due)}</p>}</TableCell>
                  <TableCell className="hidden lg:table-cell max-w-[210px] py-2"><p className="truncate text-ink-500">{transaction.accounts.length > 1 ? transaction.accounts.join(' + ') : transaction.accounts[0] || '—'}</p></TableCell>
                  <TableCell className="hidden lg:table-cell py-2 text-right font-medium text-success">{transaction.moneyIn ? taka(transaction.moneyIn) : '—'}</TableCell>
                  <TableCell className="hidden lg:table-cell py-2 text-right font-medium text-ink">{transaction.moneyOut ? taka(transaction.moneyOut) : '—'}</TableCell>
                  <TableCell className="hidden lg:table-cell py-2"><p className="font-medium text-ink">{transaction.postedBy}</p><p data-table-helper="" className="text-[10.5px] text-ink-400">{transaction.createdAt.slice(11, 16)}</p></TableCell>
                  <TableCell className="hidden lg:table-cell py-2"><StatusBadge tone={statusTone(transaction.status)} dot>{text(transaction.status,transaction.status==='Posted'?'লেখা হয়েছে':transaction.status==='Draft'?'খসড়া':transaction.status==='Deleted'?'মুছে ফেলা':'উল্টো হিসাব')}</StatusBadge></TableCell>
                  <TableCell data-daybook-action-cell="" className="sticky right-0 z-10 w-[44px] bg-card px-1 py-1 text-right lg:w-auto lg:py-2 lg:pr-4">
                    <div className="flex justify-end">
                    <DaybookActions
                      transaction={transaction}
                      onOpen={setDetail}
                      onEdit={(item) => goToSource(item, true)}
                      onDelete={setDeleteTarget}
                      onGoToSource={(item) => goToSource(item)}
                      onPrint={printTransaction}
                      onDuplicate={duplicateTransaction}
                    />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {!filtered.length && (
                <TableRow>
                  <TableCell colSpan={4} className="p-0 lg:hidden">
                    <FeedbackState
                      compact
                      kind="empty"
                      title={text('No transactions found','কোনো লেনদেন নেই')}
                      titleBn="এই তারিখ বা ফিল্টারে কোনো লেনদেন নেই।"
                    />
                  </TableCell>
                  <TableCell colSpan={11} className="hidden p-0 lg:table-cell">
                    <FeedbackState
                      compact
                      kind="empty"
                      title={text('No transactions found','কোনো লেনদেন নেই')}
                      titleBn="এই তারিখ বা ফিল্টারে কোনো লেনদেন নেই।"
                    />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <TransactionDetailsDialog
        transaction={detail}
        onClose={() => setDetail(null)}
        onEdit={(item) => goToSource(item, true)}
        onDelete={(item) => { setDetail(null); setDeleteTarget(item); }}
        onGoToSource={(item) => goToSource(item)}
        onPrint={printTransaction}
        onDuplicate={duplicateTransaction}
      />

      <Dialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !deleteBusy) { setDeleteTarget(null); setDeleteReason(''); } }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{liveMode ? text('Delete via audited Delete Engine · লেনদেন বাতিল','অডিটসহ লেনদেন মুছুন') : text('Review source reversal · লেনদেন যাচাই','মূল লেনদেন যাচাই করুন')}</DialogTitle>
          </DialogHeader>
          <div className="rounded-lg border border-danger/20 bg-danger/5 px-3 py-2.5">
            <p className="text-[13px] font-medium text-danger">{deleteTarget?.type} · {deleteTarget?.reference}</p>
            <p className="mt-1 font-bn text-[11px] text-ink-500">
              {liveMode
                ? 'অডিট লগে কারণসহ সংরক্ষিত হয়ে মূল লেনদেন ও জের সমন্বয় করা হবে।'
                : 'দৈনিক খাতা থেকে আলাদা করে লেনদেন মুছবেন না। মূল লেনদেন ও তার প্রভাব যাচাই করুন।'}
            </p>
          </div>
          {liveMode ? (
            <div className="space-y-2">
              <label htmlFor="daybook-delete-reason" className="block text-xs font-medium text-ink-700">
                {text('Reason for deletion','মুছে ফেলার কারণ')}
              </label>
              <Input
                id="daybook-delete-reason"
                value={deleteReason}
                onChange={e => setDeleteReason(e.target.value)}
                placeholder={text('e.g. Duplicate entry','যেমন: ডুপ্লিকেট এন্ট্রি')}
              />
            </div>
          ) : (
            <p className="text-sm text-ink-600">{text('Day Book is a transaction view. No verified original source reversal is connected. A matching display reference in the sample Audit Ledger does not identify this source.','দৈনিক খাতা শুধু লেনদেন দেখায়। টাকা, বাকি ও স্টকের প্রভাব দেখতে মূল অডিট খুলুন। এখান থেকে লাইন মুছলে আসল লেনদেন বাতিল হবে না।')}</p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={deleteBusy} onClick={() => { setDeleteTarget(null); setDeleteReason(''); }}>{text('Cancel','বাতিল')}</Button>
            {liveMode ? (
              <Button
                variant="destructive"
                disabled={deleteBusy}
                onClick={() => {
                  if (!deleteTarget) return;
                  setDeleteBusy(true);
                  void deleteSherErpDaybookRecord({
                    moduleKey: toDaybookDeleteModuleKey(deleteTarget.source),
                    recordId: deleteTarget.sourceId || deleteTarget.reference,
                    reason: deleteReason.trim() || 'Deleted from Daybook',
                  }).then(res => {
                    setDeleteBusy(false);
                    if (res.ok) {
                      setTransactions(prev => prev.map(row => (row.id === deleteTarget.id ? { ...row, status: 'Deleted' } : row)));
                      toast.success(text(`Deleted ${deleteTarget.reference}`, `${deleteTarget.reference} মুছে ফেলা হয়েছে`));
                      setDeleteTarget(null);
                      setDeleteReason('');
                    } else {
                      toast.error(res.message || text('Could not delete record.', 'লেনদেন মুছা যায়নি।'));
                    }
                  });
                }}
              >
                {deleteBusy ? text('Deleting…','মুছা হচ্ছে…') : text('Confirm delete','মুছে ফেলা নিশ্চিত করুন')}
              </Button>
            ) : (
              <Button disabled title={text('No verified original source command is connected.','যাচাইকৃত মূল লেনদেনের নির্দেশ সংযুক্ত নয়।')}>{text('Source reversal unavailable','মূল লেনদেন উল্টো করা অনুপলব্ধ')}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

