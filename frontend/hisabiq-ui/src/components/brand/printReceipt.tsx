import {invoicePageCss,validateInvoiceDesign} from '../../documents/profile';
import {resolveLivePrintBranding, type PrintPaperSize} from '../../documents/previewSettings';
import {isSherErpLiveModeActive} from '../../integration/shererp-live-store.ts';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptPreview, type ReceiptPreviewProps } from './ReceiptPreview';
import {documentLabel,printDocumentLanguage} from '../../i18n/documentCopy';

const printCss = `body{margin:0;background:white;color:#0b1a2c;font-family:system-ui,'Hind Siliguri','Noto Sans Bengali',sans-serif}#document-receipt{width:288px;margin:auto}#document-receipt .truncate{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}#document-receipt li{break-inside:avoid}@page{size:80mm 297mm;margin:2mm}@media print{body *{visibility:visible!important}#document-receipt{position:static!important}#document-receipt>div{box-shadow:none!important;--tw-ring-shadow:none!important}}`;

export interface ReceiptPrintOptions {
  readonly liveMode?: boolean;
  readonly paperOverride?: PrintPaperSize;
}

/** Render the same receipt as POS/Sales, with React escaping every source field. */
export function receiptPrintHtml(
  props: ReceiptPreviewProps,
  styles: Array<{css?: string;href?: string}> = [],
  baseUrl = '',
  options: ReceiptPrintOptions = {},
): string {
  const liveMode = options.liveMode ?? isSherErpLiveModeActive();
  const effectiveBranding = (liveMode || options.paperOverride || props.branding)
    ? resolveLivePrintBranding(props.branding, options.paperOverride)
    : undefined;
  const resolvedProps: ReceiptPreviewProps = effectiveBranding
    ? { ...props, reconstructed: liveMode ? false : props.reconstructed, branding: effectiveBranding }
    : props;
  const design = resolvedProps.branding?.design;
  if (design && validateInvoiceDesign(design)) throw Error('Invalid document profile.');
  const thermalCss = design && (design.paper === '58 mm' || design.paper === '80 mm')
    ? `.invoice-document{padding:${design.paper === '58 mm' ? '6px' : '10px'}!important;font-size:${design.paper === '58 mm' ? '10px' : '11px'}!important}.invoice-document th,.invoice-document td{padding:3px 2px!important}`
    : '';
  const css = design
    ? printCss + invoicePageCss(design) + '#document-receipt{width:auto} .invoice-document{box-shadow:none;overflow-wrap:anywhere}thead{display:table-header-group}tr{break-inside:avoid}.invoice-classic .invoice-business{border-top:4px solid #0d7c74;padding-top:12px}.invoice-compact{font-size:11px}.invoice-compact>div{margin-top:8px}.invoice-compact td{padding:4px}' + thermalCss
    : printCss;
  const docLang = design?.language ?? resolvedProps.language ?? 'English + Bangla';
  const titleText = resolvedProps.branding?.name
    ? `${resolvedProps.invoice} · ${resolvedProps.branding.name}`
    : resolvedProps.invoice;
  return '<!doctype html>' + renderToStaticMarkup(
    <html lang={printDocumentLanguage(docLang)} data-theme="light"><head><meta charSet="utf-8" />
      <title>{titleText}</title>{baseUrl && <base href={baseUrl} />}
      {styles.map((style,i) => style.href ? <link key={i} rel="stylesheet" href={style.href} /> : <style key={i} dangerouslySetInnerHTML={{__html:(style.css ?? '').replace(/<\/style/gi,'<\\/style')}} />)}
      <style dangerouslySetInnerHTML={{__html:css}} />
    </head><body><main id="document-receipt"><ReceiptPreview {...resolvedProps} />{!liveMode && <p style={{fontSize:10,textAlign:'center'}}>{documentLabel(docLang,'HisabIQ UI preview')}</p>}</main></body></html>
  );
}

export function printReceipt(
  props: ReceiptPreviewProps,
  target?: Window,
  options: ReceiptPrintOptions = {},
): boolean {
  const view = target ?? window.open('', '_blank');
  if (!view) return false;
  view.opener = null;
  const styles = [...document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style,link[rel="stylesheet"]')]
    .map(node => node instanceof HTMLLinkElement ? {href:node.href} : {css:node.textContent ?? ''});
  view.document.open();
  view.document.write(receiptPrintHtml(props, styles, document.baseURI, options));
  view.addEventListener('load', async () => {
    await view.document.fonts.ready;
    view.focus(); view.print();
  }, {once:true});
  view.document.close();
  return true;
}
