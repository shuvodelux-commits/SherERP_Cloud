import React from 'react';
import { documentCopy, paymentLabels, type DocCopyKey } from './documentCopy';
import type { InvoiceContentKey, InvoiceDesignId, PaperSize } from './invoiceDesigns';
import { sampleInvoice, type InvoiceData, type SampleLine } from './sampleInvoice';
import { docAmountWords, docDate, docMoney, docNumber, type DocLanguage } from './bangla';
import { formatTilePackLabel, type TileLineSnapshot } from '../../../utils/tileMath';
import { sanitizePrintLogoUri } from '../../../documents/previewSettings';

export type RichInvoiceLine = SampleLine & {
  /** Pre-formatted quantity label for real POS/Sales/Quotation lines (e.g. "2 Box 3 Pcs"). */
  qtyLabel?: string;
  /** Pre-computed exact line total (supports tile Sqft / compound unit pricing). */
  totalOverride?: number;
  /** Real serial list when multiple serials exist. */
  serials?: string[];
  /** Real bundle component lines. */
  bundleItems?: Array<{ name: string; quantityLabel: string }>;
  /** Exact PR #1001 Tile Sqft snapshot. */
  tileSnapshot?: TileLineSnapshot;
};

export type RichInvoicePayment = {
  id?: string;
  method: string;
  account?: string;
  amount: number;
};

export type RichInvoiceData = Omit<InvoiceData, 'lines'> & {
  lines: RichInvoiceLine[];
  logoUrl?: string;
  documentTitle?: { en: string; bn: string };
  partyLabel?: { en: string; bn: string };
  hideDue?: boolean;
  guardianName?: string;
  rounding?: number;
  deliveryCharge?: number;
  change?: number;
  payments?: RichInvoicePayment[];
  termsText?: string;
  noteText?: string;
  messageText?: string;
  deliveryNoteLines?: string[];
  /** When true, date is already formatted (e.g. "03 Dec 2026, 04:45 PM") and should not be re-parsed as ISO. */
  dateFormatted?: boolean;
};

export type InvoiceDocumentProps = {
  design: InvoiceDesignId;
  paper: PaperSize;
  lang: DocLanguage;
  accent: string;
  content: Record<InvoiceContentKey, boolean>;
  /** Business Pad: blank space (mm) left at the top for the pre-printed letterhead */
  padOffset?: number;
  footer?: string;
  /** Marks receipts made while the device was offline */
  offline?: boolean;
  /** Real sale/quotation to print; settings preview falls back to sample sale. */
  invoice?: RichInvoiceData;
  /** When true, applies exact printable widths (272px for 80mm, 181px for 58mm) without distorting the Settings preview card. */
  printMode?: boolean;
};

const widths: Record<PaperSize, number> = { a4: 595, pad: 595, '80mm': 302, '58mm': 220 };
const printWidths: Record<PaperSize, number> = { a4: 595, pad: 595, '80mm': 272, '58mm': 181 };

/**
 * Unified 6-design HisabIQ invoice renderer used across Settings live preview,
 * POS, Sales, Quotations, and printReceipt.
 * Designs: Standard, Classic, Compact, Modern, Elegant, Bold × A4 / 80mm / 58mm / Business Pad.
 */
export function InvoiceDocument({ design, paper, lang, accent, content, padOffset = 30, footer, offline, invoice, printMode = false }: InvoiceDocumentProps) {
  const inv: RichInvoiceData = invoice ?? sampleInvoice;
  const bn = lang === 'bn';
  const thermal = paper === '80mm' || paper === '58mm';
  const docWidth = printMode ? printWidths[paper] : widths[paper];
  const safeLogo = sanitizePrintLogoUri(inv.logoUrl);

  const L = (key: DocCopyKey) =>
    lang === 'mixed' ? (
      <>
        {documentCopy[key].en}
        <span className="ml-1 font-bn text-[0.82em] font-normal opacity-60">{documentCopy[key].bn}</span>
      </>
    ) : (
      documentCopy[key][lang]
    );
  const T = (key: DocCopyKey) => documentCopy[key][bn ? 'bn' : 'en'];
  const M = (n: number) => docMoney(n, lang);
  const N = (n: string | number) => docNumber(n, lang);
  const lineTotal = (l: RichInvoiceLine) => (l.totalOverride !== undefined ? l.totalOverride : l.qty * l.rate);

  const subtotal = inv.lines.reduce((s, l) => s + lineTotal(l), 0);
  const discount = content.discount ? inv.discount : 0;
  const rounding = inv.rounding ?? 0;
  const deliveryCharge = Math.max(0, Number(inv.deliveryCharge ?? 0));
  const total = Math.max(0, subtotal - discount + rounding + deliveryCharge);
  const due = Math.max(0, total - inv.paid);
  const biz = {
    name: bn ? (inv.business.nameBn || inv.business.name) : inv.business.name,
    address: bn ? (inv.business.addressBn || inv.business.address) : inv.business.address,
  };
  const cust = {
    name: bn ? (inv.customer.nameBn || inv.customer.name) : inv.customer.name,
    address: bn ? (inv.customer.addressBn || inv.customer.address) : inv.customer.address,
  };
  const pay = paymentLabels[inv.payment]?.[bn ? 'bn' : 'en'] ?? inv.payment;
  const number = offline && !invoice ? 'INV-OFF-0015' : inv.number;
  const dateDisplay = inv.dateFormatted ? inv.date : docDate(inv.date, lang);
  const fontCls = `${bn ? 'font-bn leading-[1.55]' : ''} ${design === 'elegant' && !bn ? 'font-serif' : ''}`;
  const thanks = footer || T('thanks');
  const termsLine = inv.termsText?.trim() || T('terms');
  const initials = (biz.name || 'HQ').trim().slice(0, bn ? 1 : 2).toUpperCase();

  const renderDocTitle = (fallbackKey: DocCopyKey) => {
    if (!inv.documentTitle) return L(fallbackKey);
    if (lang === 'bn') return inv.documentTitle.bn;
    if (lang === 'en') return inv.documentTitle.en;
    return (
      <>
        {inv.documentTitle.en}
        <span className="ml-1 font-bn text-[0.82em] font-normal opacity-60">{inv.documentTitle.bn}</span>
      </>
    );
  };

  const renderPartyLabel = () => {
    if (!inv.partyLabel) return L('billTo');
    if (lang === 'bn') return inv.partyLabel.bn;
    if (lang === 'en') return inv.partyLabel.en;
    return (
      <>
        {inv.partyLabel.en}
        <span className="ml-1 font-bn text-[0.82em] font-normal opacity-60">{inv.partyLabel.bn}</span>
      </>
    );
  };

  const lineExtra = (l: RichInvoiceLine) => {
    const serialText = l.serials?.length ? l.serials.join(', ') : l.serial;
    return [
      content.sku && l.sku && `${T('sku')}: ${l.sku}`,
      content.serial && serialText && `${T('serial')}: ${N(serialText)}`,
      content.warranty && l.warranty && `${T('warranty')}: ${bn ? (l.warrantyBn || l.warranty) : l.warranty}`,
    ].filter(Boolean).join(' · ');
  };

  const Logo = ({ size = 40 }: { size?: number }) => {
    if (!content.logo) return null;
    if (safeLogo) {
      return (
        <img
          src={safeLogo}
          alt="Business logo"
          style={{ width: size, height: size }}
          className={`shrink-0 object-contain ${design === 'bold' ? 'rounded-md bg-white p-0.5' : design === 'elegant' ? 'rounded-full' : 'rounded-md'}`}
        />
      );
    }
    return (
      <div
        aria-hidden="true"
        style={{ width: size, height: size, background: design === 'bold' ? '#fff' : accent, color: design === 'bold' ? accent : '#fff' }}
        className={`flex shrink-0 items-center justify-center font-semibold ${design === 'elegant' ? 'rounded-full' : 'rounded-md'}`}
      >
        <span style={{ fontSize: size * 0.4 }}>{initials}</span>
      </div>
    );
  };

  const paymentRows = (
    <>
      {content.payments && inv.paid > 0 && (
        inv.payments && inv.payments.length > 0 ? (
          inv.payments.map((p, idx) => (
            <Row
              key={p.id ?? idx}
              label={<>{L('paid')} · {paymentLabels[p.method]?.[bn ? 'bn' : 'en'] ?? p.method}{p.account ? ` (${p.account})` : ''}</>}
              value={M(p.amount)}
            />
          ))
        ) : (
          <Row label={<>{L('paid')} · {pay}</>} value={M(inv.paid)} />
        )
      )}
      {Boolean(inv.change && inv.change > 0) && <Row label="Change" value={M(inv.change ?? 0)} />}
      {content.due && !inv.hideDue && due > 0 && <Row label={L('due')} value={M(due)} danger />}
    </>
  );

  const totals = (
    <>
      <Row label={L('subtotal')} value={M(subtotal)} />
      {content.discount && discount > 0 && <Row label={L('discount')} value={`- ${M(discount)}`} />}
      {rounding !== 0 && <Row label="Rounding" value={`${rounding > 0 ? '+' : '-'} ${M(Math.abs(rounding))}`} />}
      {deliveryCharge > 0 && (
        <Row
          label={lang === 'bn' ? 'ডেলিভারি চার্জ' : lang === 'en' ? 'Delivery charge' : <>Delivery charge<span className="ml-1 font-bn text-[0.82em] font-normal opacity-60">ডেলিভারি চার্জ</span></>}
          value={`+ ${M(deliveryCharge)}`}
        />
      )}
      <Row label={L('total')} value={M(total)} strong accent={design === 'standard' || design === 'elegant' ? accent : undefined} />
      {paymentRows}
    </>
  );

  const bizContactLine = [biz.address, inv.business.phone ? N(inv.business.phone) : ''].filter(Boolean).join(' · ');

  if (thermal) {
    const small = paper === '58mm';
    return (
      <article
        style={{ width: docWidth }}
        data-invoice-template={design}
        data-invoice-paper={paper}
        className={`invoice-document theme-light bg-white px-3 py-4 text-ink ${small ? 'text-[10px]' : 'text-[11px]'} ${fontCls} ${design === 'compact' ? 'leading-tight' : ''}`}
        aria-label="Receipt preview"
      >
        {design === 'bold' ? (
          <header style={{ background: accent }} className="-mx-3 -mt-4 mb-3 flex flex-col items-center gap-1 px-3 py-3 text-center text-white">
            <Logo size={small ? 26 : 32} />
            <p className="text-[1.25em] font-bold">{biz.name}</p>
            {content.businessInfo && bizContactLine && <p className="opacity-90">{bizContactLine}</p>}
          </header>
        ) : (
          <header className="mb-2 flex flex-col items-center gap-1 text-center">
            <Logo size={small ? 26 : 32} />
            <p className="text-[1.2em] font-semibold">{biz.name}</p>
            {content.businessInfo && bizContactLine && (
              <p className="text-ink-500">
                {biz.address}
                {biz.address && inv.business.phone && <br />}
                {inv.business.phone ? N(inv.business.phone) : ''}
              </p>
            )}
          </header>
        )}
        <Dash />
        <p className="text-center font-semibold">
          {renderDocTitle('receipt')}
          {offline && <span className="ml-1 rounded border border-ink-300 px-1 text-[0.8em] font-medium">Offline</span>}
        </p>
        <div className="mt-1 flex justify-between gap-2 text-ink-600"><span>{N(number)}</span><span className="text-right">{dateDisplay}</span></div>
        {content.customer && (
          <p className="mt-1">
            {renderPartyLabel()}: {cust.name}
            {content.phone && inv.customer.phone && ` · ${N(inv.customer.phone)}`}
          </p>
        )}
        <Dash />
        <ul className={design === 'compact' ? 'space-y-0.5' : 'space-y-1.5'}>
          {inv.lines.map((l, idx) => {
            const itemName = bn ? (l.nameBn || l.name) : l.name;
            const qtyRateText = l.tileSnapshot
              ? `${l.tileSnapshot.displaySqft} Sqft (${formatTilePackLabel(l.tileSnapshot.boxes, l.tileSnapshot.extraPieces, l.tileSnapshot.boxUnitName)}) × ${M(l.tileSnapshot.unitRate)}/${l.tileSnapshot.pricingUnit}${l.tileSnapshot.wastagePct > 0 ? ` · +${l.tileSnapshot.wastagePct}%` : ''}`
              : `${l.qtyLabel ? l.qtyLabel : `${N(l.qty)} ${bn ? (l.unitBn || l.unit) : l.unit}`} × ${M(l.rate)}`;
            const extraText = lineExtra(l);

            if (small) {
              return (
                <li key={`${l.sku || l.name}-${idx}`} data-thermal-58-row="" className="break-words">
                  <div className="font-medium leading-snug break-words">
                    {itemName}
                    {lang === 'mixed' && l.nameBn && l.nameBn !== l.name && (
                      <span className="ml-1 font-bn font-normal">({l.nameBn})</span>
                    )}
                  </div>
                  <div className="flex items-baseline justify-between gap-1.5 text-ink-600">
                    <span className="min-w-0 break-words" {...(l.tileSnapshot ? { 'data-invoice-tile-qty': '', 'data-invoice-tile-spec': '' } : {})}>
                      {qtyRateText}
                    </span>
                    <span className="shrink-0 font-semibold text-ink">{M(lineTotal(l))}</span>
                  </div>
                  {extraText && <div className="text-[0.9em] text-ink-500 break-words">{extraText}</div>}
                  {l.bundleItems && l.bundleItems.length > 0 && (
                    <div className="pl-2 text-[0.9em] text-ink-500">
                      {l.bundleItems.map((b, bi) => <p key={bi}>· {b.name} — {b.quantityLabel}</p>)}
                    </div>
                  )}
                </li>
              );
            }

            return (
              <li key={`${l.sku || l.name}-${idx}`}>
                <div className="flex justify-between gap-2">
                  <span className="min-w-0 break-words">{itemName}</span>
                  <span className="shrink-0">{M(lineTotal(l))}</span>
                </div>
                {l.tileSnapshot ? (
                  <div className="text-ink-500" data-invoice-tile-qty>
                    <span data-invoice-tile-spec>
                      {l.tileSnapshot.displaySqft} Sqft ({formatTilePackLabel(l.tileSnapshot.boxes, l.tileSnapshot.extraPieces, l.tileSnapshot.boxUnitName)}) × {M(l.tileSnapshot.unitRate)}/{l.tileSnapshot.pricingUnit}
                    </span>
                    {l.tileSnapshot.wastagePct > 0 ? ` · +${l.tileSnapshot.wastagePct}%` : ''}
                  </div>
                ) : (
                  <div className="text-ink-500">
                    {l.qtyLabel ? l.qtyLabel : `${N(l.qty)} ${bn ? (l.unitBn || l.unit) : l.unit}`} × {M(l.rate)}
                    {extraText && ` · ${extraText}`}
                  </div>
                )}
                {l.bundleItems && l.bundleItems.length > 0 && (
                  <div className="pl-2 text-[0.88em] text-ink-500">
                    {l.bundleItems.map((b, bi) => <p key={bi}>· {b.name} — {b.quantityLabel}</p>)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <Dash />
        <div className="space-y-0.5">{totals}</div>
        {content.amountWords && <p className="mt-2 text-ink-600">{L('inWords')}: {docAmountWords(total, lang)}</p>}
        <Dash />
        {content.servedBy && inv.servedBy && <p className="text-center text-ink-500">{L('servedBy')}: {bn ? (inv.servedByBn || inv.servedBy) : inv.servedBy}</p>}
        {Boolean(inv.deliveryNoteLines?.length) && (
          <div data-invoice-delivery-notes className="mt-1 space-y-0.5 text-left text-[0.9em] text-ink-600">
            {inv.deliveryNoteLines?.map((line, i) => (
              <p key={i} className="break-words">{line}</p>
            ))}
          </div>
        )}
        {inv.noteText && <p className="mt-1 text-center text-ink-500">{inv.noteText}</p>}
        {content.terms && <p className="mt-1 text-center text-ink-500">{termsLine}</p>}
        <p className="mt-2 text-center font-medium">{thanks}</p>
      </article>
    );
  }

  const cellPad = design === 'compact' ? 'py-1' : 'py-2';
  const bordered = design === 'classic' ? 'border border-ink' : '';
  const headCls =
    design === 'classic'
      ? 'border border-ink bg-ink-50'
      : design === 'elegant'
        ? 'border-y border-ink-300 text-[10px] uppercase tracking-wider text-ink-600'
        : design === 'modern'
          ? 'border-b-2 border-current'
          : design === 'bold'
            ? ''
            : 'bg-ink-50 text-ink-600';
  const title = <span className={design === 'elegant' ? 'uppercase tracking-[0.2em]' : ''}>{renderDocTitle('invoice')}</span>;
  const bizInfo = content.businessInfo && bizContactLine && <p className="text-[11px] opacity-80">{bizContactLine}</p>;

  let header: React.ReactNode;
  if (paper === 'pad') {
    header = (
      <div style={{ height: padOffset * 2 }} className="flex items-end justify-center border-b border-dashed border-ink-200 pb-1 text-[10px] text-ink-400">
        Letterhead area · {padOffset}mm
      </div>
    );
  } else if (design === 'bold') {
    header = (
      <header style={{ background: accent }} className="-mx-8 -mt-8 flex items-center justify-between gap-4 px-8 py-6 text-white">
        <div className="flex items-center gap-3"><Logo size={44} /><div><p className="text-lg font-bold">{biz.name}</p>{bizInfo}</div></div>
        <p className="text-2xl font-black">{title}</p>
      </header>
    );
  } else if (design === 'elegant') {
    header = (
      <header className="flex flex-col items-center gap-2 border-b border-ink-200 pb-4 text-center">
        <Logo size={46} />
        <p className="text-xl font-semibold">{biz.name}</p>
        {bizInfo}
        <p className="mt-1 text-[13px] text-ink-600">{title}</p>
      </header>
    );
  } else if (design === 'classic') {
    header = (
      <header className="border-2 border-ink p-3 text-center">
        {content.logo && safeLogo && <div className="mb-1.5 flex justify-center"><Logo size={42} /></div>}
        <p className="text-lg font-bold">{biz.name}</p>
        {bizInfo}
        <p className="mx-auto mt-2 w-fit border border-ink px-3 py-0.5 text-[12px] font-semibold">{title}</p>
      </header>
    );
  } else {
    header = (
      <header className="flex items-start justify-between gap-4 border-b border-ink-200 pb-3.5">
        <div className="flex items-center gap-3">
          <Logo size={design === 'compact' ? 32 : 42} />
          <div><p className={`${design === 'compact' ? 'text-sm' : 'text-lg'} font-semibold text-ink`}>{biz.name}</p>{bizInfo}</div>
        </div>
        <p style={{ color: accent }} className={`shrink-0 whitespace-nowrap ${design === 'modern' ? 'text-3xl font-light' : design === 'compact' ? 'text-base font-semibold' : 'text-xl font-semibold'}`}>{title}</p>
      </header>
    );
  }

  return (
    <article
      style={printMode ? { width: '100%', maxWidth: '100%', minHeight: '252mm' } : { width: widths[paper], minHeight: Math.round(widths[paper] * 1.414) }}
      data-invoice-template={design}
      data-invoice-paper={paper}
      className={`invoice-document theme-light relative flex flex-col bg-white text-[11px] text-ink [font-feature-settings:normal] ${printMode ? 'p-0' : 'p-8'} ${fontCls}`}
      aria-label="Invoice preview"
    >
      {design === 'modern' && paper !== 'pad' && <span aria-hidden="true" style={{ background: accent }} className="absolute inset-y-0 left-0 w-1.5" />}
      {header}
      <div className={`flex items-start justify-between gap-4 ${design === 'compact' ? 'mt-3' : 'mt-5'}`}>
        {content.customer ? (
          <div className="min-w-0">
            <p className={`text-[10px] font-semibold ${design === 'elegant' ? 'uppercase tracking-wider' : ''}`} style={{ color: design === 'classic' ? undefined : accent }}>{renderPartyLabel()}</p>
            <p className="font-semibold text-ink">{cust.name}</p>
            {inv.guardianName && <p className="text-ink-600">{inv.guardianName}</p>}
            {content.phone && inv.customer.phone && <p className="text-ink-600">{N(inv.customer.phone)}</p>}
            {content.address && cust.address && <p className="text-ink-600">{cust.address}</p>}
          </div>
        ) : <span />}
        <div className="shrink-0 space-y-0.5 text-right">
          <p className="whitespace-nowrap text-ink-500">{L('invoiceNo')}: <span className="font-semibold text-ink">{N(number)}</span></p>
          <p className="whitespace-nowrap text-ink-500">{L('date')}: <span className="font-medium text-ink">{dateDisplay}</span></p>
        </div>
      </div>
      <table data-erp-table className={`invoice-lines w-full table-auto border-collapse ${design === 'compact' ? 'mt-3 text-[10px]' : 'mt-5 text-[11px]'}`}>
        <colgroup>
          <col />
          <col className="w-[19%]" />
          <col className="w-[19%]" />
          <col className="w-[17%]" />
        </colgroup>
        <thead>
          <tr style={design === 'bold' ? { background: accent, color: '#fff' } : design === 'modern' ? { color: accent } : undefined} className={headCls}>
            {(['item', 'qty', 'rate', 'amount'] as DocCopyKey[]).map((k, i) => (
              <th
                key={k}
                data-invoice-col={k}
                className={`px-2 ${cellPad} font-semibold ${i === 0 ? 'text-left' : 'whitespace-nowrap text-right'} ${bordered}`}
              >
                {L(k)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {inv.lines.map((l, i) => (
            <tr key={`${l.sku || l.name}-${i}`} className={`break-inside-avoid ${design === 'classic' ? 'border border-ink' : design === 'compact' ? 'border-b border-dashed border-ink-200' : 'border-b border-ink-100'}`}>
              <td data-invoice-col="item" className={`px-2 ${cellPad} align-top break-words leading-snug ${bordered}`}>
                <span className="mr-1 text-ink-400">{N(i + 1)}.</span>
                {bn ? (l.nameBn || l.name) : l.name}
                {lang === 'mixed' && l.nameBn && (
                  <span className="ml-1 font-bn text-[0.88em] text-ink-500">{l.nameBn}</span>
                )}
                {l.tileSnapshot && (
                  <span className="block pl-4 text-[0.88em] text-ink-500" data-invoice-tile-spec>
                    {l.tileSnapshot.length}×{l.tileSnapshot.width}{l.tileSnapshot.dimensionUnit === 'in' ? '"' : ' ' + l.tileSnapshot.dimensionUnit} · {l.tileSnapshot.piecesPerBox} Pcs/{l.tileSnapshot.boxUnitName}
                    {l.tileSnapshot.wastagePct > 0 ? ` · +${l.tileSnapshot.wastagePct}% wastage` : ''}
                  </span>
                )}
                {lineExtra(l) && <span className="block pl-4 text-[0.88em] text-ink-500">{lineExtra(l)}</span>}
                {l.bundleItems && l.bundleItems.length > 0 && (
                  <div className="pl-4 text-[0.88em] text-ink-500" aria-label="Included package products">
                    {l.bundleItems.map((b, bi) => <p key={bi}>· {b.name} — {b.quantityLabel}</p>)}
                  </div>
                )}
              </td>
              <td data-invoice-col="qty" className={`px-2 ${cellPad} align-top whitespace-nowrap text-right ${bordered}`}>
                {l.tileSnapshot ? (
                  <div data-invoice-tile-qty>
                    <span className="font-medium">{l.tileSnapshot.displaySqft} Sqft</span>
                    <span className="block text-[0.88em] text-ink-500">
                      {formatTilePackLabel(l.tileSnapshot.boxes, l.tileSnapshot.extraPieces, l.tileSnapshot.boxUnitName)} ({l.tileSnapshot.pieces} Pcs)
                    </span>
                  </div>
                ) : (
                  l.qtyLabel ? l.qtyLabel : `${N(l.qty)} ${bn ? (l.unitBn || l.unit) : l.unit}`
                )}
              </td>
              <td data-invoice-col="rate" className={`px-2 ${cellPad} align-top whitespace-nowrap text-right ${bordered}`}>
                {l.tileSnapshot ? `${M(l.tileSnapshot.unitRate)}/${l.tileSnapshot.pricingUnit}` : M(l.rate)}
              </td>
              <td data-invoice-col="amount" className={`px-2 ${cellPad} align-top whitespace-nowrap text-right font-medium ${bordered}`}>{M(lineTotal(l))}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-4 flex break-inside-avoid items-start justify-between gap-6">
        <div className="max-w-[55%] space-y-2 text-ink-600">
          {content.amountWords && <p><span className="font-medium text-ink">{L('inWords')}:</span> {docAmountWords(total, lang)}</p>}
          {content.servedBy && inv.servedBy && <p>{L('servedBy')}: {bn ? (inv.servedByBn || inv.servedBy) : inv.servedBy}</p>}
          {Boolean(inv.deliveryNoteLines?.length) && (
            <div data-invoice-delivery-notes className="space-y-0.5 rounded-md border border-ink-200 bg-ink-50/50 px-2.5 py-1.5 text-[10.5px] text-ink-700">
              {inv.deliveryNoteLines?.map((line, i) => (
                <p key={i} className="break-words">{line}</p>
              ))}
            </div>
          )}
          {inv.noteText && <p className="text-[10px] text-ink-500">{inv.noteText}</p>}
          {inv.messageText && <p className="text-[10px] text-ink-500">{inv.messageText}</p>}
        </div>
        {design === 'modern' || design === 'bold' ? (
          <div className="w-[44%] space-y-1">
            {content.discount && discount > 0 && <Row label={L('subtotal')} value={M(subtotal)} />}
            {content.discount && discount > 0 && <Row label={L('discount')} value={`- ${M(discount)}`} />}
            {rounding !== 0 && <Row label="Rounding" value={`${rounding > 0 ? '+' : '-'} ${M(Math.abs(rounding))}`} />}
            <div style={{ background: design === 'bold' ? '#0b1a2c' : accent }} className="flex items-center justify-between rounded-md px-3 py-2.5 text-white">
              <span className="text-[12px] font-medium">{L('total')}</span>
              <span className="text-lg font-bold">{M(total)}</span>
            </div>
            {paymentRows}
          </div>
        ) : (
          <div className={`w-[44%] space-y-1 ${design === 'classic' ? 'border border-ink p-2' : ''}`}>{totals}</div>
        )}
      </div>
      <div className="mt-auto break-inside-avoid pt-10">
        {content.signatures && (
          <div className="flex justify-between gap-6 text-ink-500">
            <span className="min-w-[200px] whitespace-nowrap border-t border-ink-300 pt-1 text-center">{L('customerSign')}</span>
            <span className="min-w-[200px] whitespace-nowrap border-t border-ink-300 pt-1 text-center">{L('authorizedSign')}</span>
          </div>
        )}
        {content.terms && <p className="mt-4 text-center text-[10px] text-ink-500">{termsLine}</p>}
        <p className={`mt-1 text-center text-[10.5px] font-medium ${design === 'elegant' ? 'italic' : ''}`} style={{ color: design === 'classic' ? undefined : accent }}>{thanks}</p>
      </div>
    </article>
  );
}

function Row({ label, value, strong, danger, accent }: { label: React.ReactNode; value: string; strong?: boolean; danger?: boolean; accent?: string }) {
  return (
    <div className={`flex items-center justify-between gap-3 ${strong ? 'border-t border-ink-200 pt-1 text-[1.12em] font-semibold' : 'text-ink-600'} ${danger ? 'font-medium text-danger' : ''}`}>
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 whitespace-nowrap" style={accent ? { color: accent } : undefined}>{value}</span>
    </div>
  );
}

function Dash() {
  return <hr className="my-2 border-t border-dashed border-ink-300" />;
}
