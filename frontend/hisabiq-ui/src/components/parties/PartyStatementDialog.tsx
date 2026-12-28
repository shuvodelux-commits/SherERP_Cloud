import { resolvePartyStatementTitle } from '../../utils/partyLedgerRulesUi.ts';
import {useRef, useState} from 'react';
import {useTenantSettings} from '../../settings/TenantSettingsProvider';
import {printElement} from '../../printing/printDocument';
import {outputProfileDefaults} from '../../documents/outputProfile';
import {sanitizePrintLogoUri} from '../../documents/previewSettings';
import {isSherErpLiveModeActive} from '../../integration/shererp-live-store.ts';
import {useFinancialDisplay} from '../../financial-display/useFinancialDisplay';
import {financialContexts,type FinancialContext} from '../../financial-display/model';
import { PartyClosingBalance } from './PartyClosingBalance';
import { PartyWhatsAppShareButton } from './PartyWhatsAppShareButton';
import { Download, Printer } from 'lucide-react';
import { Button } from '../Button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../Dialog';
import type { Party } from '../../types/erp';
import type { LedgerStatement } from '../../types/partyLedger';
import { statementPrintRows, serializePartyStatementCsv } from '../../utils/partyStatement';
import { businessToday } from '../../utils/dateRange';
import { formatMoneyNumber } from '../../utils/currency';
import { ledgerImpact } from '../../utils/partyLedgerImpact';
import {useUiCopy} from '../../i18n/useUiCopy';
import {partyLedgerImpactText} from '../../i18n/partyFinancialCopy';

type Props={open:boolean;onClose:()=>void;party:Party;statement:LedgerStatement;selectedRoles?:readonly string[]};
type StatementDesignId='standard'|'classic'|'compact'|'modern'|'elegant'|'bold';
function normalizeStatementDesign(raw?:string):StatementDesignId {
  const v=String(raw||'').trim().toLowerCase();
  if(v==='classic'||v==='compact'||v==='modern'||v==='elegant'||v==='bold') return v;
  return 'standard';
}
export function PartyStatementDialog({open,onClose,party,statement,selectedRoles}:Props){
  const {text}=useUiCopy();
  const {state}=useTenantSettings();
  const liveMode=isSherErpLiveModeActive();
  const [paperSize,setPaperSize]=useState<'A4'|'80mm'>('A4');
  const biz=state.sections.business;
  const safeLogo=sanitizePrintLogoUri(biz.logo);
  const profile=state.sections.invoices.profiles?.ledger??outputProfileDefaults("ledger");
  const activeDesign=normalizeStatementDesign(state.sections.invoices.design?.template);
  const language=profile.language;
  const docLang:'en'|'bn'=language==='Bangla'?'bn':'en';
  const docText=(en:string,bn:string)=>language==="Bangla"?bn:en;
  const activeRoles=selectedRoles&&selectedRoles.length>0?selectedRoles:[statement.relationship];
  const statementTitle=resolvePartyStatementTitle(activeRoles,docLang);
  const financial=useFinancialDisplay(financialContexts.includes(statement.relationship as FinancialContext)?statement.relationship as FinancialContext:'Customer',language);
  const period=statement.from&&statement.to
    ? statement.from+' — '+statement.to
    : text('All time (through ','শুরু থেকে (')+businessToday()+')';
  const download=()=>{
    const csv=serializePartyStatementCsv(statement,{business:liveMode ? biz.name : 'HisabIQ · Business preview',party:party.name});
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;
    a.download='party-ledger-'+party.id+'-'+(statement.from||'all')+'-'+(statement.to||businessToday())+'.csv';
    document.body.appendChild(a);a.click();a.remove();URL.revokeObjectURL(url);
  };
  const printRef=useRef<HTMLDivElement>(null);
  const rows=statementPrintRows(statement);
  const handlePrint=()=>{
    const isThermal=paperSize==='80mm';
    void printElement(printRef.current,{
      pageCss:isThermal
        ? '@page{size:80mm auto;margin:2mm}'
        : `@page{size:A4 ${profile.orientation.toLowerCase()};margin:${profile.margin}mm}`,
      paper:isThermal?'80 mm':'A4',
      lang:docLang,
    });
  };
  const headerDesignClass =
    activeDesign==='bold' ? 'rounded-t-md bg-ink px-3 py-2.5 text-white'
    : activeDesign==='modern' ? 'border-l-4 border-teal-600 pl-3'
    : activeDesign==='classic' ? 'border-b-2 border-double border-ink-400 pb-3'
    : activeDesign==='elegant' ? 'border-b border-ink-300 pb-3 font-serif'
    : activeDesign==='compact' ? 'border-b border-border pb-2 text-xs'
    : 'border-b border-border pb-3';
  return <Dialog open={open} onOpenChange={value=>!value&&onClose()}>
    <DialogContent role="dialog" aria-modal="true" aria-label={statementTitle}
      data-party-statement-dialog="" className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
      <DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
          <div>
            <DialogTitle>{statementTitle}</DialogTitle>
            <DialogDescription>{liveMode?text('Clean dated statement ready to print or Save as PDF.','তারিখ অনুযায়ী হিসাব বিবরণী। প্রিন্ট বা পিডিএফ সেভ করুন।'):text('Clean dated statement. Print using your browser or Save as PDF; no backend posting.','তারিখ অনুযায়ী হিসাব। প্রিন্ট বা পিডিএফ সেভ করুন। আসল সার্ভারের খাতায় কোনো লেখা হবে না।')}</DialogDescription>
          </div>
          <div data-testid="party-statement-paper-toggle" role="group" aria-label={text('Statement paper size','প্রিন্টের কাগজের মাপ')} className="inline-flex rounded-lg border border-border bg-ink-50 p-0.5 text-xs">
            <button
              type="button"
              aria-pressed={paperSize==='A4'}
              onClick={()=>setPaperSize('A4')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${paperSize==='A4'?'bg-card text-ink shadow-xs':'text-ink-500 hover:text-ink'}`}
            >A4</button>
            <button
              type="button"
              aria-pressed={paperSize==='80mm'}
              onClick={()=>setPaperSize('80mm')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${paperSize==='80mm'?'bg-card text-ink shadow-xs':'text-ink-500 hover:text-ink'}`}
            >80mm</button>
          </div>
        </div>
      </DialogHeader>
      <div
        ref={printRef}
        id="party-statement-print"
        data-statement-design={activeDesign}
        data-statement-paper={paperSize}
        className={`party-statement-print min-w-0 max-w-full space-y-4 rounded-lg border border-border bg-card text-ink ${paperSize==='80mm'?'mx-auto max-w-[300px] p-2.5 text-[11px]':'p-4'}`}
      >
        <div className={`min-w-0 break-words ${headerDesignClass}`}>
          {profile.showBusiness && (
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {state.sections.invoices.showLogo && safeLogo && (
                  <img src={safeLogo} alt="Business logo" className="size-10 shrink-0 object-contain" />
                )}
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold">{language==="Bangla"?(biz.nameBn||biz.name):biz.name}</h2>
                  {language==="English + Bangla" && biz.nameBn && <p className="font-bn text-xs opacity-80">{biz.nameBn}</p>}
                  {liveMode && (biz.address || biz.phone) && <p className="text-xs opacity-75">{[biz.address, biz.phone].filter(Boolean).join(' · ')}</p>}
                </div>
              </div>
              <span className="shrink-0 rounded border border-current/25 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide">
                {statementTitle}
              </span>
            </div>
          )}
          {!profile.showBusiness && <p className="text-sm font-semibold">{statementTitle}</p>}
          {!liveMode && <p className="mt-1 text-xs opacity-75">{docText('Unverified demo business identity — configure your tenant before sharing a statement.','এটি যাচাই না করা নমুনা ব্যবসার পরিচয়। বিবরণ শেয়ার করার আগে ব্যবসার তথ্য ঠিক করুন।')}</p>}
          <div className="mt-2 flex flex-wrap justify-between gap-2">
            <div><strong>{party.name}</strong>{party.nameBn&&<span className="ml-2 font-bn">{party.nameBn}</span>}
              <p className="text-xs opacity-75">{party.phone} · {party.area}</p>
            </div>
            <div className="text-right text-xs"><strong>{statementTitle}</strong>
              <p>{period}</p><p>{docText('Printed:','প্রিন্টের তারিখ:')} {businessToday()}</p>
            </div>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1 text-sm"><span title={docText("Balance before the selected date range; dated opening entries appear in the table","বাছা সময়ের আগের জের; শুরুর লেনদেন তারিখসহ তালিকায় আছে")}>{docText('Opening balance (brought forward)','আগের জের (B/F)')}</span><strong className="ml-auto min-w-0 break-words text-right">৳{formatMoneyNumber(statement.openingBalance)}</strong></div>
        <div role="region" aria-label={text('Statement transactions','হিসাবের লেনদেন')} tabIndex={0}
          className="min-w-0 max-w-full overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <table data-erp-table="" className={`w-full border-collapse text-xs ${paperSize==='80mm'?'':'min-w-[40rem]'}`}>
            <thead><tr className="border-y border-border bg-ink-50 text-ink-700">
              <th className="p-2 text-left">{docText('Date','তারিখ')}</th><th className="p-2 text-left">{docText('Particulars','বিবরণ')}</th>
              {financial.columns.map(side=><th key={side} className="p-2 text-right">{financial.label(side)}</th>)}<th className="p-2 text-right">{docText('Balance','জের')}</th>
            </tr></thead>
            <tbody>{rows.map(row=><tr key={row.id} className="border-b border-border/70">
              <td className="whitespace-nowrap p-2">{row.date}</td>
              <td className="p-2"><span className="font-medium">{row.reference||row.source}</span>
               <span data-table-helper="" className="ml-1 text-[10px] text-ink-500">· {partyLedgerImpactText(language,ledgerImpact(row).label)}</span>
               <p className="max-w-sm break-words text-ink-500">{row.description}</p>
               {Boolean(row.discount && row.discount > 0)&&<p className="text-[11px] font-medium text-teal-700">
                 {docText(`Settlement Discount -৳${formatMoneyNumber(row.discount!)}`,`নিষ্পত্তি ছাড় -৳${formatMoneyNumber(row.discount!)}`)}
               </p>}
              </td>
              {financial.columns.map(side=><td key={side} className="p-2 text-right">{row[side]?formatMoneyNumber(row[side]):'—'}</td>)}
              <td className="p-2 text-right">{formatMoneyNumber(row.runningBalance)}</td>
            </tr>)}
            {!rows.length&&<tr><td colSpan={5} className="p-5 text-center">{docText('No transactions in this date range.','এই সময়ে কোনো লেনদেন নেই।')}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="ml-auto min-w-0 max-w-sm space-y-1 [&>[data-testid=party-closing-balance]]:flex-wrap [&>[data-testid=party-closing-balance]>strong:last-child]:ml-auto border-t border-border pt-2 text-xs">
          <div className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1"><span>{docText('Period debit','এই সময়ের ডেবিট')}</span><strong className="ml-auto min-w-0 break-words text-right">{formatMoneyNumber(statement.periodDebit)}</strong></div>
          <div className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1"><span>{docText('Period credit','এই সময়ের ক্রেডিট')}</span><strong className="ml-auto min-w-0 break-words text-right">{formatMoneyNumber(statement.periodCredit)}</strong></div>
          <PartyClosingBalance balance={statement.closingBalance} relationship={statement.relationship} language={language} compact />
        </div>
        {profile.showSignatures&&<p className="mt-8 border-t border-border pt-3 text-xs">{docText('Signature','স্বাক্ষর')} __________________</p>}
        {profile.footer&&<p className="whitespace-pre-wrap text-xs">{profile.footer}</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2 party-statement-controls">
        <Button variant="outline" onClick={onClose}>{text('Close','বন্ধ করুন')}</Button>
        <Button variant="outline" onClick={download}><Download className="size-4"/> {text('Export CSV','CSV ডাউনলোড')}</Button>
        <Button data-party-statement-print-btn="" onClick={handlePrint}><Printer className="size-4"/> {text('Print','প্রিন্ট')}</Button>
        <PartyWhatsAppShareButton
          statement={{
            businessName: liveMode ? (language === 'Bangla' ? (biz.nameBn || biz.name) : biz.name) : 'HisabIQ',
            partyName: language === 'Bangla' ? (party.nameBn || party.name) : party.name,
            partyPhone: party.phone,
            relationship: statement.relationship,
            from: statement.from || '',
            to: statement.to || businessToday(),
            openingBalance: statement.openingBalance,
            periodDebit: statement.periodDebit,
            periodCredit: statement.periodCredit,
            closingBalance: statement.closingBalance,
            language: language === 'Bangla' ? 'bn' : 'en',
            rows: rows.map(row => ({
              date: row.date,
              particulars: row.reference || row.description || row.source,
              debit: row.debit,
              credit: row.credit,
              balance: row.runningBalance,
            })),
          }}
        />
      </div>
    </DialogContent>
  </Dialog>;
}
