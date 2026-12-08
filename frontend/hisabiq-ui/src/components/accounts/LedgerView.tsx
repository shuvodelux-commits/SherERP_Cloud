import {RowActionMenu} from '../layout/RowActionMenu';
import {SourceDeleteAction} from '../../deletion/SourceDeleteAction';
import {useTenantSettings} from '../../settings/TenantSettingsProvider';
import {outputProfileDefaults} from '../../documents/outputProfile';
import {documentLabel} from '../../i18n/documentCopy';
import {accountFinancialContext} from '../../financial-display/model';
import {useFinancialDisplay} from '../../financial-display/useFinancialDisplay';
import {matchesSearch as fuzzyMatch} from '../../utils/fuzzySearch';
import { useMemo, useState } from 'react';
import { ArrowDownToLine, Printer, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../Dialog';
import { AppSelect } from '../AppSelect';
import { AppDateRangePicker } from '../AppDateRangePicker';
import { Input } from '../Input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../Table';
import { accountingAccounts } from '../../data/accounting';
import type { LedgerRow, Posting } from '../../types/accounting';
import type { EntryDateView, TerminologyMode } from '../../types/transactions';
import { accountingAccountLabel } from '../../utils/accountingLabels';
import { ledgerForAccount } from '../../utils/accountingProjection';
import { taka } from '../../utils/currency';
import { datePreset } from '../../utils/dateRange';
import {useUiCopy} from '../../i18n/useUiCopy';
import {printReport} from '../../utils/reportOutput';

function downloadCsv(accountName: string, rows: Array<LedgerRow & { balance: number }>) {
  const data = [
    ['Date', 'Transaction Date', 'Created Date', 'Reference', 'Details', 'Debit', 'Credit', 'Balance'],
    ...rows.map((row) => [row.displayDate, row.transactionDate, row.createdAt.slice(0, 10), row.reference, row.description, row.debit, row.credit, row.balance])
  ].map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([data], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = accountName.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-ledger.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

export function LedgerView({
  postings,
  dateView,
  terminologyMode
}: {
  postings: Posting[];
  dateView: EntryDateView;
  terminologyMode: TerminologyMode;
}) {
  const {text}=useUiCopy();
  const {state}=useTenantSettings();
  const outputProfile=state.sections.invoices.profiles?.ledger??outputProfileDefaults("ledger");
  const [accountId, setAccountId] = useState('asset-cash');
  const financial=useFinancialDisplay(accountFinancialContext(accountId));
  const official=useFinancialDisplay(accountFinancialContext(accountId),outputProfile.language);
  const defaultRange = useMemo(() => datePreset('This month'), []);
  const [from, setFrom] = useState(defaultRange.from);
  const [to, setTo] = useState(defaultRange.to);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<(LedgerRow & { balance: number }) | null>(null);
  const account = accountingAccounts.find((item) => item.id === accountId) ?? accountingAccounts[0];

  const allRows = useMemo(() => ledgerForAccount(accountId, postings, dateView), [accountId, dateView, postings]);
  const rows = useMemo(() => {
    const query = search.trim().toLowerCase();
    let balance = 0;
    return allRows
      .filter((row) => (!from || row.displayDate >= from) && (!to || row.displayDate <= to))
      .filter((row) => fuzzyMatch(query,[row.reference,row.description,row.postingId]))
      .map((row) => {
        balance += account.group === 'Asset' || account.group === 'Expense' ? row.debit - row.credit : row.credit - row.debit;
        return { ...row, balance };
      });
  }, [account.group, allRows, from, search, to]);

  const closing = rows.at(-1)?.balance ?? 0;
  const printLedger=()=>{
    const doc=(key:string)=>documentLabel(outputProfile.language,key);
    const headers=[doc('Date'),doc('Reference'),doc('Details'),...official.columns.map(side=>official.label(side)),official.label('balance')];
    if(!printReport({title:doc('Account ledger')+' · '+accountingAccountLabel(account,terminologyMode),language:outputProfile.language,profile:outputProfile,businessName:state.sections.business.name,subtitle:`${from} — ${to} · ${doc(dateView==='transaction'?'Transaction Date':'Created Date')}`,headers,rows:rows.map(row=>[row.displayDate,row.reference,row.description,...official.columns.map(side=>row[side]),row.balance])}))toast.error(text('Allow the print popup and try again.','প্রিন্ট উইন্ডো খুলে আবার চেষ্টা করুন।'));
  };

  return (
    <div className="p-4">
      {/* Keep account, dates, search, export and print on one desktop row. */}
      <div className="mb-3 grid grid-cols-1 items-center gap-2 sm:grid-cols-2 md:grid-cols-[minmax(170px,1fr)_minmax(205px,1.15fr)_minmax(170px,1fr)] xl:grid-cols-[minmax(170px,1fr)_minmax(225px,1.25fr)_minmax(165px,1fr)_max-content_max-content]">
        <AppSelect
          label={text('Ledger account','যে হিসাবটি দেখবেন')}
          className="w-full"
          value={account.name}
          onChange={(name) => {
            const next = accountingAccounts.find((item) => item.name === name);
            if (next) setAccountId(next.id);
          }}
          options={accountingAccounts.filter((item) => item.active).map((item) => item.name)}
        />
        <AppDateRangePicker
          label={text('Account ledger date range','হিসাবের খাতার তারিখ')}
          className="w-full"
          value={{ from, to }}
          onChange={(range) => { setFrom(range.from); setTo(range.to); }}
        />
        <div className="relative min-w-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-ink-400" aria-hidden="true" />
          <Input
            aria-label={text('Search account ledger','হিসাবের খাতায় খুঁজুন')}
            clearable
            className="w-full pl-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={text('Reference or details','রেফারেন্স বা বিবরণ')}
          />
        </div>
        <Button variant="outline" size="sm" className="justify-self-start" onClick={() => { downloadCsv(account.name, rows); toast.success(text('Ledger exported','খাতার হিসাব ডাউনলোড হয়েছে')); }}>
          <ArrowDownToLine className="size-4" /> {text('Export','ডাউনলোড')}
        </Button>
        <Button variant="outline" size="sm" className="justify-self-start" onClick={printLedger}>
          <Printer className="size-4" /> {text('Print','প্রিন্ট')}
        </Button>
      </div>

      <div className="overflow-hidden rounded-xl border border-border">
        <div className="flex flex-col gap-2 border-b border-border bg-ink-50/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-ink">{accountingAccountLabel(account, terminologyMode)}</p>
            <p className="font-bn text-[11px] text-ink-400">{account.helperBn}</p>
          </div>
          <div data-testid="ledger-closing-balance" className="shrink-0 text-left sm:text-right" aria-live="polite">
            <p className="text-[10.5px] leading-4 text-ink-400">{text(dateView === 'transaction' ? 'Transaction Date' : 'Created Date',dateView === 'transaction'?'লেনদেনের তারিখ':'লেখার তারিখ')}</p>
            <p className="text-sm font-semibold leading-5 text-ink">{text('Balance','জের')} {closing < 0 ? '−' : ''}{taka(Math.abs(closing))}</p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9 pl-4 text-xs">{text('Date','তারিখ')}</TableHead>
                <TableHead className="h-9 text-xs">{text('Voucher / Ref','ভাউচার / নম্বর')}</TableHead>
                <TableHead className="h-9 text-xs">{text('Details','বিবরণ')}</TableHead>
                {financial.columns.map(side=><TableHead key={side} className="h-9 text-right text-xs">{financial.label(side)}</TableHead>)}
                <TableHead className="h-9 pr-4 text-right text-xs">{text('Balance','জের')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length ? rows.map((row) => (
                <TableRow key={`${row.postingId}-${row.reference}-${row.debit}-${row.credit}`} className="cursor-pointer text-[13px]" onClick={() => setSelected(row)}>
                  <TableCell className="py-2 pl-4">{row.displayDate}</TableCell>
                  <TableCell className="py-2 font-medium text-teal-700">{row.reference}</TableCell>
                  <TableCell className="py-2 text-ink-600">{row.description}</TableCell>
                  {financial.columns.map(side=><TableCell key={side} className="py-2 text-right">{row[side]?taka(row[side]):'—'}</TableCell>)}
                  <TableCell className="py-2 pr-4 text-right font-medium">{row.balance < 0 ? '−' : ''}{taka(Math.abs(row.balance))}</TableCell>
                </TableRow>
              )) : <TableRow><TableCell colSpan={6} className="py-12 text-center text-sm text-ink-400">{text('No ledger entries match this period.','এই সময়ে কোনো খাতার এন্ট্রি নেই।')}</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </div>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader><DialogTitle>{selected?.reference}</DialogTitle></DialogHeader>
          {selected && <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-lg bg-ink-50 p-3"><p className="text-[10.5px] text-ink-400">{text('Transaction Date','লেনদেনের তারিখ')}</p><p className="mt-0.5 text-[12.5px] font-medium">{selected.transactionDate}</p></div>
            <div className="rounded-lg bg-ink-50 p-3"><p className="text-[10.5px] text-ink-400">{text('Created Date','লেখার তারিখ')}</p><p className="mt-0.5 text-[12.5px] font-medium">{selected.createdAt.replace('T', ' ').slice(0, 16)}</p></div>
            <div className="rounded-lg bg-ink-50 p-3"><p className="text-[10.5px] text-ink-400">{financial.label('debit')}</p><p className="mt-0.5 text-[12.5px] font-medium">{selected.debit ? taka(selected.debit) : '—'}</p></div>
            <div className="rounded-lg bg-ink-50 p-3"><p className="text-[10.5px] text-ink-400">{financial.label('credit')}</p><p className="mt-0.5 text-[12.5px] font-medium">{selected.credit ? taka(selected.credit) : '—'}</p></div>
            <div className="rounded-lg bg-ink-50 p-3 sm:col-span-2"><p className="text-[10.5px] text-ink-400">{text('Details','বিবরণ')}</p><p className="mt-0.5 text-[12.5px] font-medium">{selected.description}</p><p className="mt-1 text-[10.5px] text-ink-400">{selected.postingId}</p></div>
          </div>}
          <RowActionMenu label={text('Ledger source actions','খাতার মূল লেনদেনের কাজ')}>{()=> <SourceDeleteAction kind="projection"/>}</RowActionMenu><DialogFooter><Button variant="outline" onClick={printLedger}><Printer className="size-4" /> {text('Print','প্রিন্ট')}</Button><Button onClick={() => setSelected(null)}>{text('Close','বন্ধ করুন')}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

