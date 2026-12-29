import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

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

const printDocMod = await import('../frontend/hisabiq-ui/src/printing/printDocument.ts');
const { reportHtml } = await import('../frontend/hisabiq-ui/src/utils/reportOutput.ts');

test('printDocument exports extractPrintParts, printHtmlDocument, printElement and enforces visibility inside #hisabiq-print-root', () => {
  assert.equal(typeof printDocMod.extractPrintParts, 'function');
  assert.equal(typeof printDocMod.printHtmlDocument, 'function');
  assert.equal(typeof printDocMod.printElement, 'function');

  const isolationCss = printDocMod.buildInPagePrintIsolationCss();
  assert.match(
    isolationCss,
    /#hisabiq-print-root,\s*#hisabiq-print-root \*\s*\{[^}]*visibility:\s*visible\s*!important/,
    'Isolation CSS must override global body * { visibility: hidden !important } inside #hisabiq-print-root',
  );

  const sampleReportHtml = reportHtml({
    title: 'Sales Register',
    subtitle: '01 Dec 2026 — 25 Dec 2026',
    headers: ['Invoice', 'Total'],
    rows: [['INV-001', 1200]],
    businessName: 'Shermohammad Sanitary',
    liveMode: true,
    language: 'English + Bangla',
  });

  const parts = printDocMod.extractPrintParts(sampleReportHtml);
  assert.equal(parts.lang, 'en');
  const bnParts = printDocMod.extractPrintParts(
    reportHtml({ title: 'বিক্রি খাতা', headers: ['বিল'], rows: [], language: 'Bangla', liveMode: true }),
  );
  assert.equal(bnParts.lang, 'bn');
  assert.match(parts.markup, /Shermohammad Sanitary/);
  assert.match(parts.markup, /INV-001/);
  assert.doesNotMatch(parts.markup, /<!doctype|<html\b|<head\b|<body\b/i);
  assert.match(parts.baseCss, /@page\{size:A4 landscape;margin:12mm\}/);
  assert.match(parts.baseCss, /#hisabiq-print-root\{/, 'Report body styles must be scoped to #hisabiq-print-root');
  assert.doesNotMatch(parts.baseCss, /(^|[}\s])body\s*\{/, 'Unscoped body{} rule must not leak onto the host screen');
});

test('reportOutput, InstallmentAgreementPreview, PartyStatementDialog, VendorStatementDialog, and VoucherActionDialog use popup-free printDocument', () => {
  const reportOutputSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/utils/reportOutput.ts', import.meta.url),
    'utf8',
  );
  const installmentSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/pos/InstallmentAgreementPreview.tsx', import.meta.url),
    'utf8',
  );
  const partyStmtSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx', import.meta.url),
    'utf8',
  );
  const vendorStmtSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/VendorStatementDialog.tsx', import.meta.url),
    'utf8',
  );
  const voucherSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/accounts/VoucherActionDialog.tsx', import.meta.url),
    'utf8',
  );

  // Zero window.open in reportOutput and InstallmentAgreementPreview
  assert.doesNotMatch(reportOutputSrc, /window\.open\s*\(/, 'reportOutput.ts must not call window.open');
  assert.match(reportOutputSrc, /printHtmlDocument/);

  assert.doesNotMatch(installmentSrc, /window\.open\s*\(/, 'InstallmentAgreementPreview.tsx must not call window.open');
  assert.match(installmentSrc, /printReceipt|printHtmlDocument/);
  assert.doesNotMatch(installmentSrc, /Allow popups to print/);

  // Zero raw window.print() in statement & voucher dialogs; use printElement
  assert.doesNotMatch(partyStmtSrc, /window\.print\s*\(/, 'PartyStatementDialog.tsx must not call raw window.print()');
  assert.match(partyStmtSrc, /printElement/);
  assert.doesNotMatch(partyStmtSrc, /body:has\(\[data-party-statement-dialog\]\)/);

  assert.doesNotMatch(vendorStmtSrc, /window\.print\s*\(/, 'VendorStatementDialog.tsx must not call raw window.print()');
  assert.match(vendorStmtSrc, /printElement/);

  assert.doesNotMatch(voucherSrc, /window\.print\s*\(/, 'VoucherActionDialog.tsx must not call raw window.print()');
  assert.match(voucherSrc, /printElement/);
});
