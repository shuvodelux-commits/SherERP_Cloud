import {
  readPreviewSettings,
  reconstructInvoiceCopy,
  resolveLivePrintBranding,
  type PrintPaperSize,
} from '../documents/previewSettings.ts';
import { isSherErpLiveModeActive } from '../integration/shererp-live-store.ts';
import type { SalesInvoice, SalesReturn } from '../types/erp';
import type { ReceiptPreviewProps } from '../components/brand/ReceiptPreview';
import type { Report } from './reportOutput';
import type {UiLanguage} from '../i18n/uiCopy';
import {documentLabel,documentMethod} from '../i18n/documentCopy.ts';

import { buildDeliveryPrintNotes } from './salesWorkflowRules.ts';

export const invoiceQuantity = (line: SalesInvoice['lines'][number]) =>
  line.quantity.toLowerCase().includes(line.unit.toLowerCase()) ? line.quantity : `${line.quantity} ${line.unit}`;

export function invoiceReceipt(
  invoice: SalesInvoice,
  language?: UiLanguage,
  paperOverride?: PrintPaperSize,
): ReceiptPreviewProps {
  const liveMode = isSherErpLiveModeActive();
  const deliveryNotes = buildDeliveryPrintNotes(
    invoice.deliveryInfo ?? (invoice.note ? { invoiceNote: invoice.note } : undefined),
    language,
  );
  if (invoice.documentSnapshot) {
    const snap = structuredClone(invoice.documentSnapshot);
    const mergedNotes = deliveryNotes.length > 0 ? deliveryNotes : snap.deliveryNoteLines;
    if (paperOverride || liveMode) {
      const branding = resolveLivePrintBranding(snap.branding, paperOverride);
      return {
        ...snap,
        ...(mergedNotes?.length ? { deliveryNoteLines: mergedNotes } : {}),
        reconstructed: liveMode ? false : snap.reconstructed,
        ...(branding ? { branding } : {}),
      };
    }
    return mergedNotes?.length ? { ...snap, deliveryNoteLines: mergedNotes } : snap;
  }
  const result: ReceiptPreviewProps = {
    language,
    invoice: invoice.invoice, customer: invoice.party === 'Walk-in customer' ? undefined : invoice.party,
    customerPhone: invoice.phone, guardianName: invoice.guardianName, customerAddress: invoice.address,
    lines: invoice.lines.map(line => structuredClone({name:line.name,qty:invoiceQuantity(line),price:line.price,total:line.total,serials:line.serials,warranty:line.warranty,bundleSnapshot:line.bundleSnapshot,tileSnapshot:line.tileSnapshot})),
    subtotal: invoice.subtotal, discount: invoice.discount, rounding: invoice.rounding,
    total: invoice.total, paid: invoice.paid, due: invoice.due,
    payments:invoice.payments.map(payment=>({...payment})),
    method: invoice.payments.length > 1 ? 'Multiple' : invoice.method, dateTime: `${invoice.date}${invoice.time ? `, ${invoice.time}` : ''}`,
    ...(deliveryNotes.length > 0 ? { deliveryNoteLines: deliveryNotes } : {}),
  };
  const settings = readPreviewSettings();
  if (settings) return reconstructInvoiceCopy(result, settings, { paperOverride, liveMode });
  const branding = resolveLivePrintBranding(undefined, paperOverride);
  return branding ? { ...result, reconstructed: !liveMode, branding } : result;
}

export function returnDocument(item: SalesReturn, language:UiLanguage='English + Bangla'): Report {
  const label=(english:string)=>documentLabel(language,english);
  const liveMode = isSherErpLiveModeActive();
  return {title:item.id,language,liveMode,subtitle:label(liveMode ? 'Sales return receipt' : 'Sales return source preview'),headers:[label('Field'),label('Value')],rows:[
    [label('Date'),item.date],[label('Customer'),item.customer],[label('Original invoices'),item.invoices.join(', ')],
    [label('Items'),item.items],[label('Return amount'),item.amount],[label('Settlement'),documentLabel(language,item.settlement)],
    [label('Refund method'),item.refundMethod ? documentMethod(language,item.refundMethod) : '—'],[label('Refund account'),item.refundAccount ?? '—']
  ]};
}
