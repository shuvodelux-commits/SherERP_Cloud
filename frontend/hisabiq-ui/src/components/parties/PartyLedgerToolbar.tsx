import { Printer, RotateCcw, Search } from 'lucide-react';
import { AppDateRangePicker } from '../AppDateRangePicker';
import { AppSelect } from '../AppSelect';
import { Button } from '../Button';
import { Input } from '../Input';
import type { IsoRange } from '../../utils/dateRange';
import {useUiCopy} from '../../i18n/useUiCopy';

type Props={
  range:IsoRange; onRange:(range:IsoRange)=>void;
  kind:string; onKind:(value:string)=>void;
  query:string; onQuery:(value:string)=>void;
  pageSize:number; onPageSize:(value:number)=>void;
  onStatement:()=>void; onReset:()=>void;
  showVoided?:boolean; onShowVoided?:(show:boolean)=>void;
};
const kinds=[
  {value:'All types',label:'All transactions'},
  {value:'sale',label:'Sales'},
  {value:'purchase',label:'Purchases'},
  {value:'customer-payment',label:'Customer payments'},
  {value:'supplier-payment',label:'Supplier payments'},
  {value:'finance',label:'Finance'},
  {value:'opening',label:'Opening balance'},
  {value:'note',label:'Notes'}
];
export function PartyLedgerToolbar({range,onRange,kind,onKind,query,onQuery,pageSize,onPageSize,onStatement,onReset,showVoided=false,onShowVoided}:Props){
  const {text}=useUiCopy();
  const bn:Record<string,string>={'All transactions':'সব লেনদেন',Sales:'বিক্রি',Purchases:'ক্রয়','Customer payments':'ক্রেতার টাকা','Supplier payments':'সরবরাহকারীকে টাকা',Finance:'টাকার লেনদেন','Opening balance':'শুরুর জের',Notes:'মন্তব্য'};
  // The approved desktop Party Ledger workspace remains intact. Only the toolbar
  // follows Daybook's Search → Date scan order and icon-only inline Reset.
  return <div data-party-ledger-toolbar="" className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
    <div className="relative min-w-[150px] flex-1">
      <Search className="pointer-events-none absolute z-10 left-2 top-1/2 size-4 -translate-y-1/2 text-ink-400" aria-hidden="true"/>
      <Input aria-label={text("Search ledger transactions","খাতার লেনদেন খুঁজুন")} value={query} onChange={event=>onQuery(event.target.value)}
        placeholder={text("Search reference or note","নম্বর বা মন্তব্য খুঁজুন")} className="pl-8"/>
    </div>
    <AppDateRangePicker label={text("Party ledger date range","পক্ষের খাতার তারিখ")} value={range} onChange={onRange}/>
      <div className="flex min-w-0 items-center gap-2">
        <AppSelect label={text("Transaction type","লেনদেনের ধরন")} value={kind} onChange={onKind}
      options={kinds.map(item=>({...item,label:text(item.label,bn[item.label]??item.label)}))}/>
        <Button size="icon" variant="outline" className="size-9 shrink-0 rounded-md text-ink-500"
        aria-label={text('Clear filters','ফিল্টার মুছুন')} title={text('Clear filters','ফিল্টার মুছুন')} onClick={onReset}>
        <RotateCcw className="size-4" aria-hidden="true"/>
      </Button>
      </div>
      <AppSelect menuStyle="rows" label={text("Rows per page","প্রতি পাতায়")} value={String(pageSize)} options={['5','10','25','50','100']}
        onChange={value=>onPageSize(Number(value))}/>
    <Button size="sm" variant="outline" onClick={onStatement}><Printer className="size-4"/> {text('Print statement','হিসাব প্রিন্ট')}</Button>
    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-ink-600 hover:bg-ink-50">
      <input
        type="checkbox"
        data-testid="party-show-voided-toggle"
        checked={showVoided}
        onChange={event=>onShowVoided?.(event.target.checked)}
        className="size-3.5 rounded border-border accent-teal-600"
      />
      <span>{text('Show voided / audit','বাতিল / অডিট দেখুন')}</span>
    </label>
  </div>;
}
