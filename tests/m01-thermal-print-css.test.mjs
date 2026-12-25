import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        if (existsSync(base + ext)) {
          return nextResolve(pathToFileURL(base + ext).href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

test('profile.ts exports THERMAL_PRINTABLE_MM and thermalPageCss while keeping A4 & Business Pad invoicePageCss byte-identical', async () => {
  const profile = await import('../frontend/hisabiq-ui/src/documents/profile.ts');
  const { invoiceDesignDefaults, invoicePageCss, THERMAL_PRINTABLE_MM, thermalPageCss } = profile;

  assert.deepEqual(THERMAL_PRINTABLE_MM, { '58 mm': 48, '80 mm': 72 });
  assert.equal(typeof thermalPageCss, 'function');

  // 80 mm dynamic height: ceil(120.2) + 6 = 127mm (NOT 297mm)
  const css80 = thermalPageCss('80 mm', 120.2);
  assert.ok(css80.includes('@page{size:80mm 127mm;margin:0}'), `Unexpected 80mm @page CSS: ${css80}`);
  assert.ok(css80.includes('#document-receipt{width:72mm;margin:0 auto}'), `Unexpected 80mm width CSS: ${css80}`);
  assert.equal(css80.includes('297mm'), false, 'Dynamic thermal CSS must not hardcode 297mm');

  // 58 mm short receipt clamps to min 60mm
  const css58Min = thermalPageCss('58 mm', 30);
  assert.ok(css58Min.includes('@page{size:58mm 60mm;margin:0}'), `Unexpected 58mm min @page CSS: ${css58Min}`);
  assert.ok(css58Min.includes('#document-receipt{width:48mm;margin:0 auto}'), `Unexpected 58mm width CSS: ${css58Min}`);

  // 58 mm tall receipt grows dynamically
  const css58Tall = thermalPageCss('58 mm', 184.1);
  assert.ok(css58Tall.includes('@page{size:58mm 191mm;margin:0}'), `Unexpected 58mm tall @page CSS: ${css58Tall}`);

  // A4 Portrait, A4 Landscape, and Business Pad invoicePageCss MUST remain byte-identical
  const a4Portrait = invoiceDesignDefaults();
  assert.equal(
    invoicePageCss(a4Portrait),
    '@page{size:A4 portrait;margin:12mm}body{margin:0;background:#fff;color:#0b1a2c}#document-receipt{width:auto;margin:auto}',
  );

  const a4Landscape = { ...invoiceDesignDefaults(), orientation: 'Landscape', margin: 15 };
  assert.equal(
    invoicePageCss(a4Landscape),
    '@page{size:A4 landscape;margin:15mm}body{margin:0;background:#fff;color:#0b1a2c}#document-receipt{width:auto;margin:auto}',
  );

  const pad = { ...invoiceDesignDefaults(), paper: 'Business Pad', topOffset: 30, margin: 10 };
  assert.equal(
    invoicePageCss(pad),
    '@page{size:A4 portrait;margin:10mm}body{margin:0;background:#fff;color:#0b1a2c}#document-receipt{width:auto;margin:auto}.invoice-document{padding-top:30mm}',
  );
});

test('printDocument.ts exports resolveDefaultPrintPaper, otherPrintPapers, pxToMm, and in-page print isolation CSS', async () => {
  const mod = await import('../frontend/hisabiq-ui/src/printing/printDocument.ts');
  const {
    PRINT_ROOT_ID,
    resolveDefaultPrintPaper,
    otherPrintPapers,
    pxToMm,
    buildInPagePrintIsolationCss,
  } = mod;

  assert.equal(PRINT_ROOT_ID, 'hisabiq-print-root');

  // resolveDefaultPrintPaper
  assert.equal(resolveDefaultPrintPaper(undefined), 'A4');
  assert.equal(resolveDefaultPrintPaper('A4'), 'A4');
  assert.equal(resolveDefaultPrintPaper('Business Pad'), 'A4');
  assert.equal(resolveDefaultPrintPaper('80 mm'), '80 mm');
  assert.equal(resolveDefaultPrintPaper('80mm'), '80 mm');
  assert.equal(resolveDefaultPrintPaper('58 mm'), '58 mm');
  assert.equal(resolveDefaultPrintPaper('58mm'), '58 mm');
  assert.equal(resolveDefaultPrintPaper('80 mm', '58 mm'), '58 mm');
  assert.equal(resolveDefaultPrintPaper('58 mm', 'A4'), 'A4');

  // otherPrintPapers returns ONLY the other two sizes with no duplicates
  assert.deepEqual(otherPrintPapers('A4'), ['80 mm', '58 mm']);
  assert.deepEqual(otherPrintPapers('80 mm'), ['A4', '58 mm']);
  assert.deepEqual(otherPrintPapers('58 mm'), ['A4', '80 mm']);

  // px -> mm conversion at 96 DPI
  assert.ok(Math.abs(pxToMm(96) - 25.4) < 0.001);
  assert.ok(Math.abs(pxToMm(272) - 71.966) < 0.1);
  assert.ok(Math.abs(pxToMm(181) - 47.889) < 0.1);

  // In-page isolation CSS hides non-print-root siblings and dialog portals
  const isolation = buildInPagePrintIsolationCss();
  assert.ok(isolation.includes('body > :not(#hisabiq-print-root){display:none!important}'));
  assert.ok(isolation.includes('overflow:visible!important'));
  assert.ok(isolation.includes('height:auto!important'));
});

test('printReceipt, InvoiceDocument, and UI print surfaces wire thermal pure-black ink, 272px/181px print widths, 58mm 2-line rows, and popup-free dynamic buttons', () => {
  const printReceiptSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/brand/printReceipt.tsx', import.meta.url),
    'utf8',
  );
  const invoiceDocSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/invoice/InvoiceDocument.tsx', import.meta.url),
    'utf8',
  );
  const posSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Pos.tsx', import.meta.url),
    'utf8',
  );
  const salesSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Sales.tsx', import.meta.url),
    'utf8',
  );
  const quoteSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Quotations.tsx', import.meta.url),
    'utf8',
  );

  // Thermal pure-black ink CSS & popup-free printDocument routing
  assert.match(printReceiptSrc, /printDocument/);
  assert.match(printReceiptSrc, /color:#000/);
  assert.match(printReceiptSrc, /grayscale\(1\)\s+contrast\(1\.4\)/);
  assert.match(printReceiptSrc, /!liveMode &&/);

  // Printable widths 272px (80mm) & 181px (58mm) + 58mm 2-line item layout
  assert.match(invoiceDocSrc, /272/);
  assert.match(invoiceDocSrc, /181/);
  assert.match(invoiceDocSrc, /data-thermal-58-row/);

  // Popup-free print actions (no window.open in POS/Sales/Quotations) & preserved contracts
  assert.doesNotMatch(posSrc, /window\.open\('',\s*'_blank'\)/);
  assert.doesNotMatch(salesSrc, /window\.open\('',\s*'_blank'\)/);
  assert.doesNotMatch(quoteSrc, /window\.open\('',\s*'_blank'\)/);

  assert.match(posSrc, /resolveDefaultPrintPaper/);
  assert.match(posSrc, /otherPrintPapers/);
  assert.match(posSrc, /data-pos-print-paper=/);
  assert.match(posSrc, /import\('\.\.\/components\/brand\/printReceipt'\)/);
  assert.match(posSrc, /data-pos-completed-return/);
  assert.match(posSrc, /data-pos-completed-void/);

  assert.match(salesSrc, /resolveDefaultPrintPaper/);
  assert.match(salesSrc, /otherPrintPapers/);
  assert.match(salesSrc, /data-print-paper="80 mm"/);
  assert.match(salesSrc, /data-print-paper="58 mm"/);
});
