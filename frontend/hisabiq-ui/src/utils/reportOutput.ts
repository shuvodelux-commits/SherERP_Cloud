import {readPreviewSettings, sanitizePrintLogoUri} from '../documents/previewSettings.ts';
import {validateOutputProfile,type OutputProfile} from '../documents/outputProfile.ts';
import {getHydratedSherErpSettings, isSherErpLiveModeActive} from '../integration/shererp-live-store.ts';
import {documentHeading} from '../i18n/documentCopy.ts';
import type {UiLanguage} from '../i18n/uiCopy';
import {documentLabel,printDocumentLanguage} from '../i18n/documentCopy.ts';
import {printHtmlDocument} from '../printing/printDocument.ts';

export type Report={
 title:string;
 subtitle?:string;
 headers:string[];
 rows:(string|number)[][];
 language?:UiLanguage;
 profile?:OutputProfile;
 businessName?:string;
 businessNameBn?:string;
 businessAddress?:string;
 businessPhone?:string;
 businessLogo?:string;
 liveMode?:boolean;
};
const escape=(value:string|number)=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]??char));

export function reportHtml(report:Report):string{
 const profile=report.profile;
 if(profile&&!validateOutputProfile(profile))throw Error('Invalid report print profile.');
 const language=profile?.language??report.language??'English + Bangla';
 const live=report.liveMode??isSherErpLiveModeActive();
 const showBusiness=profile ? profile.showBusiness : Boolean(report.businessName);
 const safeLogo=sanitizePrintLogoUri(report.businessLogo);
 const bizMeta=[report.businessAddress,report.businessPhone].filter(Boolean).join(' · ');
 const businessHeader=showBusiness&&(report.businessName||report.businessNameBn)
  ? '<header class="report-brand">'
   +(safeLogo?'<img src="'+escape(safeLogo)+'" alt="Business logo" class="report-logo" />':'')
   +'<div>'
   +(report.businessName?'<h2>'+escape(report.businessName)+'</h2>':'')
   +(report.businessNameBn&&language!=='English'?'<p class="report-bn">'+escape(report.businessNameBn)+'</p>':'')
   +(bizMeta?'<p class="report-meta">'+escape(bizMeta)+'</p>':'')
   +'</div></header>'
  : '';
 const previewNotice=live?'':'<p class="report-preview">'+escape(documentLabel(language,'HisabIQ UI preview · verify source records before sharing.'))+'</p>';
 return '<!doctype html><html lang="'+printDocumentLanguage(language)+'"><head><meta charset="utf-8"><title>'+escape(report.title)+'</title><style>body{font-family:system-ui,"Hind Siliguri","Noto Sans Bengali",sans-serif;color:#0b1a2c;background:#fff;padding:20px}.report-brand{display:flex;align-items:center;gap:12px;border-bottom:2px solid #0d7c74;padding-bottom:10px;margin-bottom:12px}.report-logo{width:44px;height:44px;object-fit:contain}.report-brand h2{margin:0;font-size:18px;line-height:1.25}.report-bn{margin:2px 0 0;font-size:12px;color:#334155}.report-meta{margin:2px 0 0;font-size:11px;color:#64748b}h1{font-size:18px;margin:0 0 4px}p{font-size:12px;margin:0 0 8px}.report-preview{color:#64748b;font-size:11px}table{border-collapse:collapse;width:100%;font-size:11px;margin-top:8px}th,td{border-bottom:1px solid #d5dddf;padding:8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#f8fafc}thead{display:table-header-group}tr{break-inside:avoid}footer{margin-top:16px;padding-top:8px;border-top:1px solid #e2e8f0;font-size:11px;color:#475569;text-align:center}@page{size:A4 '+(profile?.orientation.toLowerCase()??'landscape')+';margin:'+(profile?.margin??12)+'mm}@media print{body{padding:0}}</style></head><body>'+businessHeader+'<h1>'+escape(documentHeading(language,report.title))+'</h1>'+(report.subtitle?'<p>'+escape(report.subtitle)+'</p>':'')+previewNotice+'<table><thead><tr>'+report.headers.map(header=>'<th scope="col">'+escape(documentHeading(language,header))+'</th>').join('')+'</tr></thead><tbody>'+report.rows.map(row=>'<tr>'+row.map(cell=>'<td>'+escape(cell)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'+(report.rows.length?'':'<p>'+escape(documentLabel(language,'No transactions in this selection.'))+'</p>')+(profile?.showSignatures?'<p style="margin-top:40px">'+escape(documentHeading(language,'Signature'))+' __________________</p>':'')+(profile?.footer?'<footer>'+escape(profile.footer)+'</footer>':'')+'</body></html>';
}
export function reportCsv(headers:string[],rows:(string|number)[][]):string{
 const cell=(value:string|number)=>{let text=String(value);if(typeof value==='string'&&/^\s*[=+@-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
 return '\uFEFF'+[headers,...rows].map(row=>row.map(cell).join(',')).join('\r\n');
}
/** Prints any report via the popup-free `#hisabiq-print-root` in-page engine. */
export function printReport(report:Report):boolean{
 if(typeof document==='undefined'||typeof window==='undefined')return false;
 const liveMode=report.liveMode??isSherErpLiveModeActive();
 const settings=readPreviewSettings();
 const hydrated=liveMode?getHydratedSherErpSettings():null;
 const businessName=report.businessName??settings?.sections.business.name??hydrated?.shopName;
 const businessNameBn=report.businessNameBn??settings?.sections.business.nameBn??hydrated?.shopNameBn;
 const businessAddress=report.businessAddress??settings?.sections.business.address??hydrated?.address;
 const businessPhone=report.businessPhone??settings?.sections.business.phone??hydrated?.phone;
 const businessLogo=report.businessLogo??settings?.sections.business.logo??hydrated?.invoiceLogo;
 const configured:Report={
  ...report,
  liveMode,
  profile:report.profile??settings?.sections.invoices.profiles?.report,
  businessName,
  businessNameBn,
  businessAddress,
  businessPhone,
  businessLogo,
 };
 const language=configured.profile?.language??configured.language??'English + Bangla';
 void printHtmlDocument(reportHtml(configured),{
  paper:'A4',
  lang:printDocumentLanguage(language),
 });
 return true;
}
export function downloadReport(filename:string,headers:string[],rows:(string|number)[][]):void{
 const url=URL.createObjectURL(new Blob([reportCsv(headers,rows)],{type:'text/csv;charset=utf-8'}));
 const link=document.createElement('a');link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
