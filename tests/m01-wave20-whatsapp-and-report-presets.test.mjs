import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildPartyStatementWhatsAppText,
  buildPartyStatementWhatsAppUrl,
  formatTakaPlain,
  normalizeBdWhatsAppPhone,
} from '../frontend/hisabiq-ui/src/utils/partyWhatsAppShare.ts';
import {
  QUICK_REPORT_PRESETS,
  detectQuickReportPreset,
  resolveQuickReportRange,
} from '../frontend/hisabiq-ui/src/reports/magicpatterns/utils/reports/reportPeriodPresets.ts';

test('Wave 20: 1-click WhatsApp party statement normalization, bilingual formatting & URL safety', () => {
  // BD phone normalization across local, international, dashed, and Bangla digits
  assert.equal(normalizeBdWhatsAppPhone('01712-345678'), '8801712345678');
  assert.equal(normalizeBdWhatsAppPhone('+880 1712-345678'), '8801712345678');
  assert.equal(normalizeBdWhatsAppPhone('8801819223344'), '8801819223344');
  assert.equal(normalizeBdWhatsAppPhone('০১৭১২-৩৪৫৬৭৮'), '8801712345678');
  assert.equal(normalizeBdWhatsAppPhone('1712345678'), '8801712345678');
  assert.equal(normalizeBdWhatsAppPhone('invalid-phone'), null);
  assert.equal(normalizeBdWhatsAppPhone(''), null);

  assert.equal(formatTakaPlain(185200), '৳1,85,200');
  assert.equal(formatTakaPlain(47300.5), '৳47,300.50');

  const enResult = buildPartyStatementWhatsAppUrl({
    businessName: 'Shermohammad Sanitary',
    partyName: 'Rahman Cloth House',
    partyPhone: '০১৭১২-৩৪৫৬৭৮',
    from: '2026-01-01',
    to: '2026-12-14',
    openingBalance: 24500,
    periodDebit: 185200,
    periodCredit: 162400,
    closingBalance: 47300,
    language: 'en',
    rows: [
      { date: '2026-01-12', particulars: 'Sales Invoice #INV-042', debit: 45000 },
      { date: '2026-01-25', particulars: 'Cash Received #RCT-012', credit: 35000 },
    ],
  });

  assert.equal(enResult.phone, '8801712345678');
  assert.ok(enResult.url.startsWith('https://wa.me/8801712345678?text='));
  assert.match(enResult.text, /Shermohammad Sanitary/);
  assert.match(enResult.text, /Rahman Cloth House/);
  assert.match(enResult.text, /৳47,300 \(Due\)/);
  assert.match(enResult.text, /Sales Invoice #INV-042/);

  // Bangla mode + fallback to WhatsApp contact picker when no phone is saved
  const bnResult = buildPartyStatementWhatsAppUrl({
    businessName: 'নবাবী সুইটস',
    partyName: 'করিম ট্রেডার্স',
    partyPhone: '',
    from: '2026-01-01',
    to: '2026-12-14',
    openingBalance: 0,
    periodDebit: 12000,
    periodCredit: 15000,
    closingBalance: -3000,
    language: 'bn',
    maxRows: 2,
    rows: [
      { date: '2026-01-01', particulars: 'Row 1', debit: 4000 },
      { date: '2026-02-01', particulars: 'Row 2', debit: 4000 },
      { date: '2026-03-01', particulars: 'Row 3', debit: 4000 },
    ],
  });

  assert.equal(bnResult.phone, null);
  assert.ok(bnResult.url.startsWith('https://wa.me/?text='));
  assert.match(bnResult.text, /পার্টি স্টেটমেন্ট: \*করিম ট্রেডার্স\*/);
  assert.match(bnResult.text, /৳3,000 \(অগ্রিম\)/);
  assert.match(bnResult.text, /আরও 1টি লেনদেন/);

  // Long statements are safely truncated for mobile/desktop WhatsApp URL limits
  const longText = buildPartyStatementWhatsAppText({
    businessName: 'Big Shop',
    partyName: 'Wholesale Party',
    from: '2026-01-01',
    to: '2026-12-14',
    openingBalance: 0,
    periodDebit: 999999,
    periodCredit: 500000,
    closingBalance: 499999,
    maxRows: 25,
    rows: Array.from({ length: 40 }, (_, i) => ({
      date: '2026-06-01',
      particulars: `Invoice item description number ${i + 1} with long details`,
      debit: 10000 + i,
    })),
  });
  assert.ok(longText.length <= 1800);
});

test('Wave 20: 1-click Daily, Weekly, Monthly, Yearly & Custom report period presets', () => {
  assert.deepEqual(
    QUICK_REPORT_PRESETS.map(p => p.id),
    ['daily', 'weekly', 'monthly', 'yearly', 'custom'],
  );

  const asOf = '2026-12-15';
  assert.deepEqual(resolveQuickReportRange('daily', asOf), {
    preset: 'daily',
    from: '2026-12-15',
    to: '2026-12-15',
    days: 1,
  });
  assert.deepEqual(resolveQuickReportRange('weekly', asOf), {
    preset: 'weekly',
    from: '2026-12-09',
    to: '2026-12-15',
    days: 7,
  });
  assert.deepEqual(resolveQuickReportRange('monthly', asOf), {
    preset: 'monthly',
    from: '2026-12-01',
    to: '2026-12-15',
    days: 15,
  });
  assert.deepEqual(resolveQuickReportRange('yearly', asOf), {
    preset: 'yearly',
    from: '2026-01-01',
    to: '2026-12-15',
    days: 349,
  });
  // Swapped custom dates normalize cleanly
  assert.deepEqual(resolveQuickReportRange('custom', asOf, '2026-05-20', '2026-05-10'), {
    preset: 'custom',
    from: '2026-05-10',
    to: '2026-05-20',
    days: 11,
  });

  assert.equal(detectQuickReportPreset('2026-12-15', '2026-12-15', asOf), 'daily');
  assert.equal(detectQuickReportPreset('2026-12-09', '2026-12-15', asOf), 'weekly');
  assert.equal(detectQuickReportPreset('2026-12-01', '2026-12-15', asOf), 'monthly');
  assert.equal(detectQuickReportPreset('2026-01-01', '2026-12-15', asOf), 'yearly');
  assert.equal(detectQuickReportPreset('2026-03-01', '2026-03-31', asOf), 'custom');

  // Guard drop-in UI components exist and reference their utilities
  const waBtnSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyWhatsAppShareButton.tsx', import.meta.url),
    'utf8',
  );
  assert.match(waBtnSrc, /buildPartyStatementWhatsAppUrl/);
  assert.match(waBtnSrc, /হোয়াটসঅ্যাপে পাঠান/);

  const presetBarSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/reports/magicpatterns/components/reports/QuickPeriodPresetBar.tsx', import.meta.url),
    'utf8',
  );
  assert.match(presetBarSrc, /QUICK_REPORT_PRESETS/);
  assert.match(presetBarSrc, /role="tablist"/);

  // Wave 20B: verify live mounting in PartyStatementDialog, MagicReportsView & AppDateRangePicker
  const partyDialogSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx', import.meta.url),
    'utf8',
  );
  assert.match(partyDialogSrc, /PartyWhatsAppShareButton/);

  const reportsViewSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/reports/magicpatterns/MagicReportsView.tsx', import.meta.url),
    'utf8',
  );
  assert.match(reportsViewSrc, /QuickPeriodPresetBar/);
  assert.match(reportsViewSrc, /resolveQuickReportRange/);

  const datePickerSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/AppDateRangePicker.tsx', import.meta.url),
    'utf8',
  );
  assert.match(datePickerSrc, /'This year'/);

  const datePickerCopySrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/i18n/datePickerCopy.ts', import.meta.url),
    'utf8',
  );
  assert.match(datePickerCopySrc, /'This year':'এই বছর'/);

  // Wave 20C: Reports UI cleanup — no internal D1 dev labels, HisabIQ AppDateRangePicker instead of native date inputs,
  // theme-safe QuickPeriodPresetBar, and compact strip support for Report KPI cards.
  const reportsPageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/pages/Reports.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(reportsPageSrc, /Live D1/, 'Reports page must not expose internal "Live D1" copy');
  assert.doesNotMatch(reportsPageSrc, /D1 Verified Totals:/, 'Reports page must not render "D1 Verified Totals:" strip');
  assert.doesNotMatch(reportsPageSrc, /Cloudflare D1/, 'Reports page must not expose internal Cloudflare D1 copy');
  assert.doesNotMatch(reportsPageSrc, /Authoritative Profit|Authoritative Balance/, 'Reports headings should stay clean for owners');

  assert.match(reportsViewSrc, /AppDateRangePicker/, 'MagicReportsView must use HisabIQ AppDateRangePicker');
  assert.doesNotMatch(reportsViewSrc, /type="date"/, 'MagicReportsView must not use native browser <input type="date">');
  assert.match(reportsViewSrc, /isSherErpLiveModeActive/, 'MagicReportsView must gate preview source note in live mode');

  assert.doesNotMatch(presetBarSrc, /bg-slate-|border-slate-|text-slate-|bg-teal-700/, 'QuickPeriodPresetBar must use semantic theme tokens');

  const wave7CssSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/styles/erp-table-wave7.css', import.meta.url),
    'utf8',
  );
  assert.match(wave7CssSrc, /\[data-report-kpi\] \[data-report-kpi-value\]/);
});
