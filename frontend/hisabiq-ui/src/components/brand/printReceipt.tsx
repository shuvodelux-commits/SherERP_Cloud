import { invoicePageCss, validateInvoiceDesign } from '../../documents/profile';
import { resolveLivePrintBranding, type PrintPaperSize } from '../../documents/previewSettings';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptPreview, type ReceiptPreviewProps } from './ReceiptPreview';
import { documentLabel, printDocumentLanguage } from '../../i18n/documentCopy';
import { printDocument } from '../../printing/printDocument';

const printCss = `body{margin:0;background:white;color:#0b1a2c;font-family:system-ui,'Hind Siliguri','Noto Sans Bengali',sans-serif}#document-receipt{width:288px;margin:auto}#document-receipt .truncate{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}#document-receipt li{break-inside:avoid}@page{size:80mm 297mm;margin:2mm}@media print{body *{visibility:visible!important}#document-receipt{position:static!important}#document-receipt>div{box-shadow:none!important;--tw-ring-shadow:none!important}}`;

export interface ReceiptPrintOptions {
  readonly liveMode?: boolean;
  readonly paperOverride?: PrintPaperSize;
}

/**
 * Thermal-only pure-black ink stylesheet for 58mm / 80mm receipt printers:
 * forces muted greys to #000, removes shadows/rings, solid black rules,
 * 11px base font for 80mm / 10px for 58mm (min 9px), and high-contrast grayscale logo.
 */
export function buildThermalInkCss(paper: '58 mm' | '80 mm'): string {
  const is58 = paper === '58 mm';
  const baseFontPx = is58 ? 10 : 11;
  const padPx = is58 ? 4 : 8;
  const widthPx = is58 ? 181 : 272;
  return [
    `#document-receipt,#document-receipt .invoice-document{background:#fff!important;color:#000!important;box-shadow:none!important;--tw-ring-shadow:none!important;overflow-wrap:anywhere}`,
    `#document-receipt .invoice-document{width:${widthPx}px!important;max-width:100%!important;padding:${padPx}px!important;font-size:${baseFontPx}px!important;line-height:1.35!important}`,
    `#document-receipt .invoice-document *{color:#000!important;opacity:1!important;box-shadow:none!important;--tw-ring-shadow:none!important;text-shadow:none!important}`,
    `#document-receipt .invoice-document header{background:#fff!important;color:#000!important;margin-left:0!important;margin-right:0!important;margin-top:0!important}`,
    `#document-receipt .invoice-document hr,#document-receipt .invoice-document th,#document-receipt .invoice-document td,#document-receipt .invoice-document [class*="border"]{border-color:#000!important}`,
    `#document-receipt .invoice-document hr{border-top:1px solid #000!important}`,
    `#document-receipt .invoice-document th,#document-receipt .invoice-document td{padding:3px 2px!important}`,
    `#document-receipt .invoice-document small,#document-receipt .invoice-document .text-\\[0\\.8em\\],#document-receipt .invoice-document .text-\\[0\\.82em\\],#document-receipt .invoice-document .text-\\[0\\.88em\\],#document-receipt .invoice-document .text-\\[0\\.9em\\]{font-size:max(9px,0.9em)!important}`,
    `#document-receipt .invoice-document img{filter:grayscale(1) contrast(1.4)!important}`,
  ].join('');
}

function buildPreparedReceipt(props: ReceiptPreviewProps, options: ReceiptPrintOptions = {}) {
  const liveMode = options.liveMode ?? isSherErpLiveModeActive();
  const effectiveBranding = (liveMode || options.paperOverride || props.branding)
    ? resolveLivePrintBranding(props.branding, options.paperOverride)
    : undefined;
  const resolvedProps: ReceiptPreviewProps = effectiveBranding
    ? { ...props, reconstructed: liveMode ? false : props.reconstructed, branding: effectiveBranding, printMode: true }
    : { ...props, printMode: true };
  const design = resolvedProps.branding?.design;
  if (design && validateInvoiceDesign(design)) throw Error('Invalid document profile.');

  const isThermal = Boolean(design && (design.paper === '58 mm' || design.paper === '80 mm'));
  const thermalCss = design && (design.paper === '58 mm' || design.paper === '80 mm')
    ? buildThermalInkCss(design.paper)
    : '';
  const a4PrintCss =
    '#document-receipt .invoice-document[data-invoice-paper="a4"],#document-receipt .invoice-document[data-invoice-paper="pad"]{width:100%!important;max-width:100%!important;padding:0!important;box-shadow:none!important}' +
    '#document-receipt th[data-invoice-col="qty"],#document-receipt th[data-invoice-col="rate"],#document-receipt th[data-invoice-col="amount"],#document-receipt td[data-invoice-col="qty"],#document-receipt td[data-invoice-col="rate"],#document-receipt td[data-invoice-col="amount"]{white-space:nowrap!important}';
  const css = design
    ? printCss + invoicePageCss(design) + '#document-receipt{width:auto} .invoice-document{box-shadow:none}thead{display:table-header-group}tr{break-inside:avoid}.invoice-classic .invoice-business{border-top:4px solid #0d7c74;padding-top:12px}.invoice-compact{font-size:11px}.invoice-compact>div{margin-top:8px}.invoice-compact td{padding:4px}' + a4PrintCss + thermalCss
    : printCss;
  const docLang = design?.language ?? resolvedProps.language ?? 'English + Bangla';
  const titleText = resolvedProps.branding?.name
    ? `${resolvedProps.invoice} · ${resolvedProps.branding.name}`
    : resolvedProps.invoice;
  const effectivePaper = design?.paper ?? options.paperOverride ?? 'A4';

  return {
    liveMode,
    resolvedProps,
    design,
    isThermal,
    css,
    docLang,
    titleText,
    effectivePaper,
  };
}

/** Render the same receipt as POS/Sales, with React escaping every source field. */
export function receiptPrintHtml(
  props: ReceiptPreviewProps,
  styles: Array<{ css?: string; href?: string }> = [],
  baseUrl = '',
  options: ReceiptPrintOptions = {},
): string {
  const { liveMode, resolvedProps, css, docLang, titleText } = buildPreparedReceipt(props, options);
  return '<!doctype html>' + renderToStaticMarkup(
    <html lang={printDocumentLanguage(docLang)} data-theme="light"><head><meta charSet="utf-8" />
      <title>{titleText}</title>{baseUrl && <base href={baseUrl} />}
      {styles.map((style, i) => style.href ? <link key={i} rel="stylesheet" href={style.href} /> : <style key={i} dangerouslySetInnerHTML={{ __html: (style.css ?? '').replace(/<\/style/gi, '<\\/style') }} />)}
      <style dangerouslySetInnerHTML={{ __html: css }} />
    </head><body><main id="document-receipt"><ReceiptPreview {...resolvedProps} />{!liveMode && <p style={{ fontSize: 9, color: '#607086', margin: '6px 0 0', textAlign: 'center' }}>{documentLabel(docLang, 'HisabIQ UI preview')}</p>}</main></body></html>
  );
}

/**
 * Prints the receipt using popup-free in-page `#hisabiq-print-root` via `printDocument`
 * when no `target` Window is supplied. Preserves the legacy `target` Window path when
 * a caller explicitly passes one.
 */
export function printReceipt(
  props: ReceiptPreviewProps,
  target?: Window,
  options: ReceiptPrintOptions = {},
): boolean {
  if (target) {
    target.opener = null;
    const styles = [...document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style,link[rel="stylesheet"]')]
      .map(node => node instanceof HTMLLinkElement ? { href: node.href } : { css: node.textContent ?? '' });
    target.document.open();
    target.document.write(receiptPrintHtml(props, styles, document.baseURI, options));
    target.addEventListener('load', async () => {
      await target.document.fonts.ready;
      target.focus();
      target.print();
    }, { once: true });
    target.document.close();
    return true;
  }

  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return false;
  }

  const { liveMode, resolvedProps, css, docLang, effectivePaper } = buildPreparedReceipt(props, options);
  const markup = renderToStaticMarkup(
    <main id="document-receipt">
      <ReceiptPreview {...resolvedProps} />
      {!liveMode && (
        <p style={{ fontSize: 9, color: '#607086', margin: '6px 0 0', textAlign: 'center' }}>
          {documentLabel(docLang, 'HisabIQ UI preview')}
        </p>
      )}
    </main>,
  );

  void printDocument({
    markup,
    baseCss: css,
    paper: effectivePaper,
    lang: printDocumentLanguage(docLang),
  });
  return true;
}
