/**
 * M01/M09 Popup-Free In-Page Print Engine (A4, Business Pad, 80mm & 58mm Thermal).
 *
 * Mounts an isolated `#hisabiq-print-root` container (`data-theme="light"`) into the
 * current document so browsers never block printing with popup blockers, measures
 * rendered thermal receipt height after `document.fonts.ready` to inject exact
 * dynamic `@page` height via `thermalPageCss`, invokes `window.print()`, and cleans
 * up on `afterprint` (with a safety fallback timer).
 */
import { thermalPageCss } from '../documents/profile.ts';

export const PRINT_ROOT_ID = 'hisabiq-print-root';
export const PRINT_STYLE_ID = 'hisabiq-print-style';
export type PrintablePaper = 'A4' | '80 mm' | '58 mm';

const ALL_PRINT_PAPERS: readonly PrintablePaper[] = Object.freeze(['A4', '80 mm', '58 mm']);

/** Resolves the active default print paper from shop invoice settings or an explicit override. */
export function resolveDefaultPrintPaper(
  shopPaper?: string,
  overridePaper?: PrintablePaper,
): PrintablePaper {
  if (overridePaper === 'A4' || overridePaper === '80 mm' || overridePaper === '58 mm') {
    return overridePaper;
  }
  const normalized = (shopPaper ?? '').trim().toLowerCase();
  if (normalized === '58 mm' || normalized === '58mm') return '58 mm';
  if (normalized === '80 mm' || normalized === '80mm') return '80 mm';
  return 'A4';
}

/** Returns ONLY the other two paper sizes beside the active default paper (zero duplicates). */
export function otherPrintPapers(
  defaultPaper: PrintablePaper,
): [PrintablePaper, PrintablePaper] {
  const others = ALL_PRINT_PAPERS.filter((paper) => paper !== defaultPaper);
  return [others[0] ?? '80 mm', others[1] ?? '58 mm'];
}

/** Converts CSS pixels (96 DPI reference) into millimeters. */
export function pxToMm(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return 0;
  return (px / 96) * 25.4;
}

/**
 * Isolation stylesheet that keeps `#hisabiq-print-root` off-screen during layout
 * measurement on screen and hides every non-print sibling and Radix dialog portal
 * during `@media print` with `height:auto` and `overflow:visible`.
 */
export function buildInPagePrintIsolationCss(): string {
  return [
    `@media screen{#${PRINT_ROOT_ID}{position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;z-index:-1}}`,
    `@media print{`,
    `html,body{height:auto!important;min-height:0!important;overflow:visible!important;margin:0!important;padding:0!important;background:#fff!important}`,
    `body > :not(#${PRINT_ROOT_ID}){display:none!important}`,
    `[data-radix-portal],[role="dialog"],[data-slot="dialog-overlay"],[data-slot="dialog-content"]{display:none!important}`,
    `#${PRINT_ROOT_ID},#${PRINT_ROOT_ID} *{visibility:visible!important}`,
    `#${PRINT_ROOT_ID}{display:block!important;position:static!important;left:auto!important;top:auto!important;visibility:visible!important;width:auto!important;height:auto!important;overflow:visible!important;background:#fff!important;color:#000!important}`,
    `}`,
  ].join('');
}

export interface ExtractedPrintParts {
  readonly markup: string;
  readonly baseCss: string;
  readonly lang?: string;
}

/**
 * Extracts `<style>` rules, `<body>` inner HTML, and `<html lang="...">` from a
 * self-contained HTML document (such as `reportHtml()` or `renderInstallmentLifecyclePrint()`),
 * scoping `body{...}` rules to `#hisabiq-print-root{...}` so screen layout is unaffected.
 */
export function extractPrintParts(fullHtml: string): ExtractedPrintParts {
  const langMatch = /<html[^>]*\blang=["']([^"']+)["']/i.exec(fullHtml);
  const styles: string[] = [];
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let m: RegExpExecArray | null;
  while ((m = styleRe.exec(fullHtml)) !== null) {
    const scoped = m[1].replace(/(^|[}\s,])body(\s*\{)/gi, `$1#${PRINT_ROOT_ID}$2`);
    styles.push(scoped);
  }
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(fullHtml);
  const markup = bodyMatch ? bodyMatch[1] : fullHtml;
  return {
    markup,
    baseCss: styles.join('\n'),
    lang: langMatch ? langMatch[1] : undefined,
  };
}

/**
 * Prints a self-contained HTML document (e.g., from `reportHtml()` or
 * `renderInstallmentLifecyclePrint()`) via the popup-free `#hisabiq-print-root` engine.
 */
export function printHtmlDocument(
  fullHtml: string,
  options: {
    readonly paper?: PrintablePaper | 'Business Pad';
    readonly lang?: string;
    readonly fallbackCleanupMs?: number;
  } = {},
): Promise<boolean> {
  const parts = extractPrintParts(fullHtml);
  return printDocument({
    markup: parts.markup,
    baseCss: parts.baseCss,
    paper: options.paper ?? 'A4',
    lang: options.lang ?? parts.lang,
    fallbackCleanupMs: options.fallbackCleanupMs,
  });
}

/**
 * Clones an on-screen statement/voucher DOM node into `#hisabiq-print-root` so
 * dialog chrome, scrollbars, and legacy `position: fixed` print rules never clip
 * multi-page A4 output.
 */
export function printElement(
  element: HTMLElement | null,
  options: {
    readonly pageCss?: string;
    readonly extraCss?: string;
    readonly paper?: PrintablePaper | 'Business Pad';
    readonly lang?: string;
    readonly fallbackCleanupMs?: number;
  } = {},
): Promise<boolean> {
  if (!element || typeof document === 'undefined') {
    return Promise.resolve(false);
  }
  const clone = element.cloneNode(true) as HTMLElement;
  if (clone.id) {
    clone.setAttribute('data-print-source-id', clone.id);
    clone.removeAttribute('id');
  }
  clone.querySelectorAll('style').forEach((node) => node.remove());

  const elementPrintCss = [
    options.pageCss ?? '@page{size:A4 portrait;margin:12mm}',
    `@media print{`,
    `#${PRINT_ROOT_ID} *{color:#000!important;background:transparent!important;box-shadow:none!important}`,
    `#${PRINT_ROOT_ID} .overflow-x-auto{overflow:visible!important}`,
    `#${PRINT_ROOT_ID} table{min-width:0!important;width:100%!important}`,
    `#${PRINT_ROOT_ID} thead{display:table-header-group}`,
    `#${PRINT_ROOT_ID} tr{break-inside:avoid;page-break-inside:avoid}`,
    `}`,
    options.extraCss ?? '',
  ].join('');

  return printDocument({
    markup: clone.outerHTML,
    baseCss: elementPrintCss,
    paper: options.paper ?? 'A4',
    lang: options.lang,
    fallbackCleanupMs: options.fallbackCleanupMs,
  });
}

export interface PrintDocumentOptions {
  /** React-escaped static HTML markup (typically `<main id="document-receipt">...</main>`). */
  readonly markup: string;
  /** Document CSS (including page rules and thermal ink styles). */
  readonly baseCss: string;
  /** Effective paper size being printed. */
  readonly paper: PrintablePaper | 'Business Pad';
  /** Document language attribute (`en` or `bn`). */
  readonly lang?: string;
  /** Fallback cleanup timeout in ms if the browser never dispatches `afterprint`. */
  readonly fallbackCleanupMs?: number;
}

let activeCleanup: (() => void) | null = null;

/** Removes any active in-page print container and stylesheet immediately. */
export function cleanupPrintDocument(): void {
  if (activeCleanup) {
    const fn = activeCleanup;
    activeCleanup = null;
    fn();
    return;
  }
  if (typeof document === 'undefined') return;
  document.getElementById(PRINT_ROOT_ID)?.remove();
  document.getElementById(PRINT_STYLE_ID)?.remove();
}

/**
 * Renders escaped markup into `#hisabiq-print-root`, waits for `document.fonts.ready`,
 * measures rendered height for 58mm/80mm thermal rolls, injects `thermalPageCss`,
 * calls `window.print()`, and cleans up on `afterprint` (plus fallback timer).
 */
export async function printDocument(options: PrintDocumentOptions): Promise<boolean> {
  if (typeof document === 'undefined' || typeof window === 'undefined' || !document.body) {
    return false;
  }

  cleanupPrintDocument();

  const styleEl = document.createElement('style');
  styleEl.id = PRINT_STYLE_ID;
  styleEl.textContent = buildInPagePrintIsolationCss() + options.baseCss;

  const rootEl = document.createElement('div');
  rootEl.id = PRINT_ROOT_ID;
  rootEl.setAttribute('data-theme', 'light');
  rootEl.setAttribute('data-print-paper', options.paper);
  if (options.lang) rootEl.setAttribute('lang', options.lang);
  rootEl.innerHTML = options.markup;

  (document.head ?? document.documentElement).appendChild(styleEl);
  document.body.appendChild(rootEl);

  let cleaned = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    window.removeEventListener('afterprint', cleanup);
    rootEl.remove();
    styleEl.remove();
    if (activeCleanup === cleanup) activeCleanup = null;
  };
  activeCleanup = cleanup;

  try {
    if (document.fonts?.ready) {
      await document.fonts.ready.catch(() => undefined);
    }
    if (typeof window.requestAnimationFrame === 'function') {
      await new Promise<void>((resolveFrame) => {
        window.requestAnimationFrame(() => resolveFrame());
      });
    }

    if (options.paper === '58 mm' || options.paper === '80 mm') {
      const receiptEl = rootEl.querySelector<HTMLElement>('#document-receipt') ?? rootEl;
      const measuredPx = Math.max(
        receiptEl.scrollHeight || 0,
        Math.ceil(receiptEl.getBoundingClientRect().height || 0),
      );
      const measuredMm = pxToMm(measuredPx);
      const dynamicHeightMm = Math.max(60, Math.ceil(measuredMm) + 6);
      rootEl.setAttribute('data-measured-height-mm', String(dynamicHeightMm));
      styleEl.textContent = `${buildInPagePrintIsolationCss()}${options.baseCss}${thermalPageCss(options.paper, measuredMm)}`;
    }

    window.addEventListener('afterprint', cleanup, { once: true });
    fallbackTimer = setTimeout(cleanup, options.fallbackCleanupMs ?? 60_000);
    window.print();
    return true;
  } catch {
    cleanup();
    return false;
  }
}
