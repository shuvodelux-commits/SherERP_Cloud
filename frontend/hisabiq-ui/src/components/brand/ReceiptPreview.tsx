import {InvoiceDocument} from '../../documents/InvoiceDocument';
import type {InvoiceDesign} from '../../documents/profile';
import {resolveLivePrintBranding, sanitizePrintLogoUri} from '../../documents/previewSettings';
import {isSherErpLiveModeActive} from '../../integration/shererp-live-store.ts';
import { LogoMark } from './Logo';
import { formatNumber } from '../../utils/currency';
import { businessToday, formatDay } from '../../utils/dateRange';
import { AmountInWordsDisplay } from '../AmountInWordsDisplay';
import type { WarrantySnapshot, BundleSaleSnapshot } from '../../types/erp';
import {bundleContentsForReceipt} from '../../bundles/bundleDocuments';
import {uiText, type UiLanguage} from '../../i18n/uiCopy';
import {documentLabel,documentMethod} from '../../i18n/documentCopy';
import {formatPrintQuantity} from '../../utils/printUnitQuantity';
import {formatTilePackLabel, type TileLineSnapshot} from '../../utils/tileMath';

export type ReceiptLine = {name: string;nameBn?:string;sku?:string;barcode?:string;qty: string;unitNamesBn?: Record<string,string>;price: number;total: number;serials?: string[];warranty?: WarrantySnapshot;bundleSnapshot?:BundleSaleSnapshot;tileSnapshot?:TileLineSnapshot;};
export type ReceiptBranding = { name: string; nameBn: string; address: string; phone: string; logo: string; showLogo: boolean; footer: string; design?:InvoiceDesign };
export type ReceiptPayment={id?:string;method:string;account?:string;amount:number};

export type ReceiptPreviewProps = {
  /** Explicit prop works in both app and standalone server-side print markup. */
  language?: UiLanguage;
  reconstructed?: boolean;
  documentTitle?: { en: string; bn: string };
  /** Overrides default "Bill to / Customer" label (e.g. Supplier / সরবরাহকারী on Purchase docs). */
  partyLabel?: { en: string; bn: string };
  /** Suppresses the Due row on settlement slips such as Purchase Return Slips. */
  hideDue?: boolean;
  invoice: string;
  customer?: string;
  customerPhone?: string;
  guardianName?: string;
  customerAddress?: string;
  lines: ReceiptLine[];
  subtotal: number;
  discount: number;
  rounding: number;
  total: number;
  paid: number;
  due: number;
  method: string;
  payments?: ReceiptPayment[];
  change?: number;
  dateTime?: string;
  branding?: ReceiptBranding;
  /** Optional Delivery Man, Delivery Cost mode, Courier, Booking Memo, Delivery Address, and Invoice Note lines. */
  deliveryNoteLines?: string[];
  /** When true, applies exact printable widths (e.g. 272px for 80mm, 181px for 58mm) for printing. */
  printMode?: boolean;
};

const n = (v: number) => formatNumber(v, v % 1 ? 2 : 0);

export function currentReceiptDateTime(): string {
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date());
  return `${formatDay(businessToday())}, ${time}`;
}

export function ReceiptPreview(p: ReceiptPreviewProps) {
  const liveMode = isSherErpLiveModeActive();
  const effectiveBranding = p.branding
    ? resolveLivePrintBranding(p.branding)
    : liveMode
      ? resolveLivePrintBranding(undefined)
      : undefined;
  const resolvedProps = effectiveBranding ? { ...p, branding: effectiveBranding } : p;
  if (resolvedProps.branding?.design) return <InvoiceDocument {...resolvedProps} />;
  const language = resolvedProps.language ?? 'English + Bangla';
  const label = (english: string) => documentLabel(language, english);
  const safeLogo = sanitizePrintLogoUri(resolvedProps.branding?.logo);
  const businessAddressPhone = resolvedProps.branding
    ? [resolvedProps.branding.address, resolvedProps.branding.phone].filter(Boolean).join(' · ')
    : liveMode
      ? ''
      : '142 Nawabpur Road, Dhaka 1100 · 01711-000245';
  return (
    <div className="theme-light mx-auto w-[288px] bg-white px-5 py-5 text-[11.5px] leading-relaxed text-ink shadow-pop ring-1 ring-ink-100">
      <div className="flex flex-col items-center text-center">
        {resolvedProps.branding ? resolvedProps.branding.showLogo && safeLogo && <img src={safeLogo} alt="Business logo" className="size-8 object-contain" /> : <LogoMark size={28} tone="mono-ink" />}
        <p className="mt-2 text-[13px] font-semibold">{resolvedProps.branding?.name || (liveMode ? 'My Business' : 'Nawabpur Hardware House')}</p>
        {(resolvedProps.branding?.nameBn || !liveMode) && (
          <p className="font-bn text-[11px] text-ink-600">{resolvedProps.branding ? resolvedProps.branding.nameBn : 'নবাবপুর হার্ডওয়্যার হাউস'}</p>
        )}
        {businessAddressPhone && <p className="text-[10.5px] text-ink-500">{businessAddressPhone}</p>}
      </div>
      <div className="my-3 border-t border-dashed border-ink-300" />
      <div className="flex justify-between"><span>{p.invoice}</span><span>{p.dateTime ?? currentReceiptDateTime()}</span></div>
      <div className="flex justify-between gap-3"><span>{p.partyLabel ? uiText(language, p.partyLabel.en, p.partyLabel.bn) : label("Customer")}</span><span className="text-right">{p.customer ?? label('Walk-in')}</span></div>
      {p.customerPhone && <div className="flex justify-between gap-3"><span>{label("Phone")}</span><span className="text-right">{p.customerPhone}</span></div>}
      {p.guardianName && <div className="flex justify-between gap-3"><span>{label("Guardian")}</span><span className="text-right">{p.guardianName}</span></div>}
      {p.customerAddress && <div className="flex justify-between gap-3"><span>{label("Address")}</span><span className="max-w-[170px] text-right">{p.customerAddress}</span></div>}
      <div className="my-3 border-t border-dashed border-ink-300" />
      <ol className="space-y-1.5">
        {p.lines.map((l, i) =>
        <li key={i}>
            <div className="flex justify-between gap-2">
              <span className="truncate">{i + 1}. {l.name}</span>
              <span className="">{n(l.total)}</span>
            </div>
            <div className="pl-3.5 text-[10.5px] text-ink-500">{l.tileSnapshot ? `${l.tileSnapshot.displaySqft} Sqft (${formatTilePackLabel(l.tileSnapshot.boxes, l.tileSnapshot.extraPieces, l.tileSnapshot.boxUnitName)}) × ${n(l.tileSnapshot.unitRate)}/${l.tileSnapshot.pricingUnit}` : `${formatPrintQuantity(l.qty,language,l.unitNamesBn)} × ${n(l.price)}`}</div>
            {bundleContentsForReceipt(l).length>0&&<div className="pl-3.5 pt-0.5 text-[9.5px] text-ink-500" aria-label="Included package products">
              {bundleContentsForReceipt(l).map((component,i)=><p key={i}>· {component.name} — {component.quantityLabel}</p>)}
            </div>}
            {l.serials?.length ? <div className="pl-3.5 text-[9.5px] text-ink-500">{label('Serial')}: {l.serials.join(', ')}</div> : null}
            {l.warranty ? <div className="pl-3.5 text-[9.5px] text-ink-500">{label('Warranty')}: {l.warranty.duration} {l.warranty.durationUnit} · {l.warranty.type}{l.warranty.terms ? ` · ${l.warranty.terms}` : ''}</div> : null}
          </li>
        )}
      </ol>
      <div className="my-3 border-t border-dashed border-ink-300" />
      <div className="space-y-0.5">
        <div className="flex justify-between"><span>{label("Subtotal")}</span><span className="">{n(p.subtotal)}</span></div>
        {p.discount > 0 && <div className="flex justify-between"><span>{label("Discount")}</span><span className="">−{n(p.discount)}</span></div>}
        <div className="flex justify-between"><span>{label("Rounding")}</span><span className="">{p.rounding >= 0 ? '+' : '−'}{n(Math.abs(p.rounding))}</span></div>
        <div className="flex justify-between pt-1 text-[14px] font-semibold"><span>{label("Total")}</span><span className="">৳{n(p.total)}</span></div>
        <AmountInWordsDisplay amount={p.total} variant="receipt" label={uiText(language,"In words","কথায়")} />
        <div className="flex justify-between"><span>{uiText(language,'Paid','জমা')} ({documentMethod(language,p.method)})</span><span className="">{n(p.paid)}</span></div>
        {Boolean(p.payments?.length)&&<div aria-label={uiText(language,'Payment sources','পেমেন্টের মাধ্যম')} className="space-y-1 border-t border-dashed border-ink-200 pt-1">
          {p.payments?.map((payment,index)=><div key={payment.id??index} className="flex items-start justify-between gap-2 text-[10px]">
            <span className="min-w-0 flex-1 break-words">{documentMethod(language,payment.method)}{payment.account?` · ${payment.account}`:''}</span>
            <span className="shrink-0">{n(payment.amount)}</span>
          </div>)}
        </div>}
        {Boolean(p.change&&p.change>0)&&<div className="flex justify-between"><span>{uiText(language,'Change returned','ফেরত টাকা')}</span><span>{n(p.change??0)}</span></div>}
        {!p.hideDue && p.due > 0 && <div className="flex justify-between font-medium"><span>{label("Due")}</span><span className="">{n(p.due)}</span></div>}
      </div>
      {Boolean(p.deliveryNoteLines?.length) && (
        <div data-receipt-delivery-notes className="mt-2 space-y-0.5 border-t border-dashed border-ink-300 pt-2 text-[10px] text-ink-600">
          {p.deliveryNoteLines?.map((line, i) => (
            <p key={i} className="break-words">{line}</p>
          ))}
        </div>
      )}
      <div className="my-3 border-t border-dashed border-ink-300" />
      <p className="font-bn text-center text-[11px]">{p.branding?.footer ?? 'ধন্যবাদ, আবার আসবেন'}</p>
      <p className="mt-1 text-center text-[9.5px] text-ink-400">Powered by HisabIQ · সহজ হিসাব, স্মার্ট ব্যবসা</p>
    </div>);

}
