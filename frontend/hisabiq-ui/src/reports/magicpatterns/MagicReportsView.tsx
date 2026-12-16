import { useCallback, useRef, useState } from 'react';
import { AppDateRangePicker } from '../../components/AppDateRangePicker';
import { useUiCopy } from '../../i18n/useUiCopy';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import { validDay } from '../model';
import type { ReportData, ReportFilters, ReportKey, ReportRow, ReportScreen } from '../types';
import { useReportsCore } from './hooks/useReportsData';
import { usePremiumInsights, defaultPremiumSettings } from './hooks/usePremiumInsights';
import { KpiEvidenceContext, SourceEvidenceContext, type EvidenceRequest } from './components/reports/ReportBits';
import { OverviewReport } from './components/reports/basic/OverviewReport';
import { SalesReport } from './components/reports/basic/SalesReport';
import { StockReport } from './components/reports/basic/StockReport';
import { DuesReport } from './components/reports/basic/DuesReport';
import { MoneyReport } from './components/reports/basic/MoneyReport';
import { AdvisorReport } from './components/reports/premium/AdvisorReport';
import { ProfitReport } from './components/reports/premium/ProfitReport';
import { BuyingReport } from './components/reports/premium/BuyingReport';
import { CashflowReport } from './components/reports/premium/CashflowReport';
import { CustomersReport } from './components/reports/premium/CustomersReport';
import { longDate } from './utils/reports/period';
import { QuickPeriodPresetBar } from './components/reports/QuickPeriodPresetBar';
import {
  detectQuickReportPreset,
  resolveQuickReportRange,
  type QuickReportPreset,
} from './utils/reports/reportPeriodPresets';
import { resolveMagicEvidence } from './evidence';

type Props={screen:ReportScreen;data:ReportData;filters:ReportFilters;onFilters:(f:ReportFilters)=>void;onDetail:(r:ReportRow)=>void;onReport:(k:ReportKey)=>void;onScreen:(s:ReportScreen)=>void;scopeKey:string};
const dateScreen=new Set<ReportScreen>(['overview','sales','money','profit','customers']);
export function evidenceKey(screen:ReportScreen,label:string):ReportKey {
 const value=label.toLowerCase();
 if(/profit|margin|cost coverage|cost missing/.test(value))return 'product-profit';
 if(/expense|money out/.test(value))return 'expenses';
 if(/supplier|payable|owe suppliers/.test(value))return 'payables';
 if(/stock|reorder|turns|purchase|buy/.test(value))return screen==='buying'?'reorder':'stock';
 if(/customer|receivable|owe you|unpaid|due|collection|money received/.test(value))return 'receivables';
 if(/cash|money in/.test(value))return 'cash-book';
 return screen==='profit'?'product-profit':screen==='buying'?'reorder':screen==='stock'?'stock':screen==='dues'?'receivables':screen==='money'?'cash-book':screen==='customers'?'customer-sales':'sales-register';
}
export function MagicReportsView({screen,data,filters,onFilters,onDetail,onReport,onScreen,scopeKey}:Props){
 const {text,language}=useUiCopy();
 const liveMode=isSherErpLiveModeActive();
 const {core,period}=useReportsCore(data,filters);
 const [settings,setSettings]=useState(defaultPremiumSettings);
 const [manualRange,setManualRange]=useState(false);
 const datePickerWrapRef=useRef<HTMLDivElement>(null);
 const insights=usePremiumInsights(core,settings);
 const evidence=useCallback((req:EvidenceRequest)=>{
  if(req.forecast || (screen==='cashflow'&&req.date&&req.date>data.asOf)){
   const day=insights.forecast.days.find(d=>d.date===req.date);
   onDetail({id:'cash-projection-'+(req.date??'summary'),label:req.label,date:req.date??'',status:'Illustrative projection',
    values:{inflow:day?.inflow??(req.forecast?insights.forecast.totalIn:null),outflow:day?.outflow??(req.forecast?insights.forecast.totalOut:null),balance:day?.balance??null},
    note:(req.context?req.context+' · ':'')+'Forecast point, not a posted transaction. Customer payments '+settings.lateDays+' days later than usual, safety buffer '+settings.buffer+' BDT and stock purchases '+(settings.includePurchases?'included':'excluded')+'. Reconciled opening cash is unavailable. No source record or payment was created.'});
   return;
  }
  onDetail(resolveMagicEvidence(req,data,filters,screen));
 },[data,filters,onDetail,screen,settings,insights]);
 const kpiEvidence=useCallback((label:string)=>{
  if(screen==='cashflow'){
   onDetail({id:'forecast-assumptions-'+label,label,date:'',status:'Illustrative projection',values:{},
    note:'This is an unposted 30-day scenario. Opening cash is assumed zero when reconciled balances are unavailable. Safety level: '+settings.buffer+' BDT. Customer payment delay: '+settings.lateDays+' days. Stock purchases '+(settings.includePurchases?'included.':'excluded.')+' No payment or financial entry was created.'});return;
  }
  evidence({report:evidenceKey(screen,label),label});
 },[evidence,onDetail,screen,settings]);
 const changePreset=(next:QuickReportPreset)=>{
  if(next==='custom'){
   setManualRange(true);
   requestAnimationFrame(()=>{
    datePickerWrapRef.current?.querySelector<HTMLButtonElement>('[data-hisabiq-select]')?.click();
   });
   return;
  }
  setManualRange(false);
  const resolved=resolveQuickReportRange(next,data.asOf,filters.from,filters.to);
  onFilters({...filters,from:resolved.from,to:resolved.to});
 };
 const preset:QuickReportPreset=manualRange?'custom':detectQuickReportPreset(filters.from,filters.to,data.asOf);
 return <div className="min-w-0 space-y-4" data-magic-patterns-reports={screen}>
   <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-xs text-ink-500 shadow-card" data-magic-period-strip="">
    {dateScreen.has(screen)?<>
     <QuickPeriodPresetBar value={preset} onChange={changePreset} language={language==='Bangla'?'bn':'en'}/>
     <div ref={datePickerWrapRef} className="min-w-[210px] max-w-full">
      <AppDateRangePicker
       label={text('Report date range','রিপোর্টের সময়কাল')}
       value={{from:validDay(filters.from)?filters.from:'',to:validDay(filters.to)?filters.to:''}}
       onChange={next=>{
        setManualRange(false);
        onFilters({...filters,from:next.from,to:next.to});
       }}
      />
     </div>
     <span className="ml-auto text-[11px] text-ink-500">{text('Compared with previous period','আগের সময়ের সাথে তুলনা')}</span>
    </>:<span>{text("Today's position","আজকের অবস্থা")} · {text('As of','হালনাগাদ')} {longDate(core.ds.asOf)} · {text('recent 30 days of sales','শেষ ৩০ দিনের বিক্রয়')}</span>}
    {!liveMode && <span className="ml-auto text-[11px]">{text('Source: HisabIQ preview records','উৎস: হিসাবআইকিউ প্রিভিউ রেকর্ড')}</span>}
   </div>
   {screen==='cashflow'&&!core.ds.accounts.length&&<p role="status" className="rounded-lg border border-warning/20 bg-warning-bg p-2 text-xs text-warning">
    {text('Illustrative forecast: starting cash is assumed zero because reconciled account balances are unavailable. No real transaction is posted.','উদাহরণ পূর্বাভাস: যাচাই করা অ্যাকাউন্টের জের নেই, তাই শুরুর টাকা শূন্য ধরা হয়েছে। কোনো লেনদেন লেখা হয় না।')}
   </p>}
   <SourceEvidenceContext.Provider value={evidence}><KpiEvidenceContext.Provider value={kpiEvidence}>
    {screen==='overview'&&<OverviewReport core={core} period={period} onOpen={value=>onScreen(value as ReportScreen)}/>}
    {screen==='sales'&&<SalesReport core={core} period={period}/>}
    {screen==='stock'&&<StockReport core={core}/>}
    {screen==='dues'&&<DuesReport core={core}/>}
    {screen==='money'&&<MoneyReport core={core} period={period}/>}
    {screen==='advisor'&&<AdvisorReport core={core} insights={insights} onOpen={onScreen} scopeKey={scopeKey}/>}
    {screen==='profit'&&<ProfitReport core={core} period={period}/>}
    {screen==='buying'&&<BuyingReport core={core} insights={insights} settings={settings} onSettings={setSettings}/>}
    {screen==='cashflow'&&<CashflowReport core={core} insights={insights} settings={settings} onSettings={setSettings}/>}
    {screen==='customers'&&<CustomersReport core={core} period={period}/>}
   </KpiEvidenceContext.Provider></SourceEvidenceContext.Provider>
   <p className="text-xs text-ink-500">
    <button type="button" className="text-primary hover:underline" onClick={()=>onReport(screen==='buying'?'reorder':screen==='advisor'?'collections':screen==='profit'?'product-profit':screen==='sales'?'sales-register':screen==='stock'?'stock':screen==='dues'?'receivables':screen==='money'?'cash-book':screen==='customers'?'customer-sales':'sales-register')}>{text('Open detailed reports','বিস্তারিত রিপোর্ট দেখুন')}</button>
    {' · '}{text('Historical cost remains unknown where missing; estimates do not post transactions.','পুরনো খরচ না থাকলে অজানাই থাকে; অনুমান থেকে লেনদেন লেখা হয় না।')}
   </p>
  </div>;
}
