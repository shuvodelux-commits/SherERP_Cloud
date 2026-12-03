import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z0-9]+$/i.test(specifier) && context.parentURL?.startsWith('file:')) {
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

const { createMemoryOfflineDb } = await import('../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts');
const {
  getHydratedSherErpSettings,
  hydrateSherErpLiveStores,
  persistSherErpSettingsSection,
  subscribeSherErpSettings,
} = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const {
  buildBrandingFromHydratedSettings,
  publishPreviewSettings,
  reconstructInvoiceCopy,
  resolveLivePrintBranding,
  sanitizePrintLogoUri,
} = await import('../frontend/hisabiq-ui/src/documents/previewSettings.ts');
const { parseSettings } = await import('../frontend/hisabiq-ui/src/settings/model.ts');
const { reportHtml } = await import('../frontend/hisabiq-ui/src/utils/reportOutput.ts');
const { invoiceReceipt, returnDocument } = await import('../frontend/hisabiq-ui/src/utils/salesDocuments.ts');

const PNG_LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('sanitizePrintLogoUri allows only safe raster base64 data URIs and blocks SVG/XSS/remote URLs', () => {
  assert.equal(sanitizePrintLogoUri(PNG_LOGO), PNG_LOGO);
  assert.equal(sanitizePrintLogoUri('data:image/jpeg;base64,/9j/4AAQ'), 'data:image/jpeg;base64,/9j/4AAQ');
  assert.equal(sanitizePrintLogoUri('data:image/webp;base64,UklGRg=='), 'data:image/webp;base64,UklGRg==');
  assert.equal(sanitizePrintLogoUri('data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4='), '');
  assert.equal(sanitizePrintLogoUri('javascript:alert(1)'), '');
  assert.equal(sanitizePrintLogoUri('https://evil.example/logo.png'), '');
  assert.equal(sanitizePrintLogoUri(''), '');
});

test('Live Branded Print & Receipt Engine hydrates D1 shop profile, supports A4 / 80mm / 58mm paper overrides, and suppresses preview watermarks', async () => {
  const db = createMemoryOfflineDb();
  const seen = [];
  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    seen.push({ url, method: (init?.method || 'GET').toUpperCase() });
    if (url === '/api/owner/dashboard') return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    if (url === '/api/owner/catalog') return new Response(JSON.stringify({ data: [] }), { status: 200 });
    if (url === '/api/owner/settings') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Shop Name': 'Kathmohol Furniture & CNC',
            'Shop Name (Bangla)': 'কাঠমহল ফার্নিচার ও সিএনসি',
            'Shop Phone': '01711-556677',
            'Shop Address': '48 Station Road, Chattogram',
          },
        },
      }), { status: 200 });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          logoDataUri: PNG_LOGO,
          settings: {
            'Invoice Template': 'Classic',
            'Invoice Paper Size': '80mm',
            'Invoice Footer': 'ধন্যবাদ, আবার আসবেন — কাঠমহল',
            'Invoice Language': 'bn',
          },
        },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  let notified = 0;
  const unsub = subscribeSherErpSettings(() => { notified += 1; });
  try {
    const res = await hydrateSherErpLiveStores({ db, fetchImpl, isOnline: () => true });
    assert.equal(res.status, 'ok');
    assert.ok(notified >= 1);

    const hydrated = getHydratedSherErpSettings();
    assert.ok(hydrated);
    assert.equal(hydrated.shopName, 'Kathmohol Furniture & CNC');
    assert.equal(hydrated.shopNameBn, 'কাঠমহল ফার্নিচার ও সিএনসি');
    assert.equal(hydrated.invoicePaper, '80 mm');
    assert.equal(hydrated.invoiceLogo, PNG_LOGO);

    // Clear preview settings so resolveLivePrintBranding exercises hydrated D1 fallback directly
    publishPreviewSettings(undefined);

    const brandingDefault = buildBrandingFromHydratedSettings(hydrated);
    assert.equal(brandingDefault.name, 'Kathmohol Furniture & CNC');
    assert.equal(brandingDefault.nameBn, 'কাঠমহল ফার্নিচার ও সিএনসি');
    assert.equal(brandingDefault.design?.paper, '80 mm');
    assert.equal(brandingDefault.design?.template, 'Classic');
    assert.equal(brandingDefault.showLogo, true);

    const brandingA4 = resolveLivePrintBranding(undefined, 'A4');
    assert.equal(brandingA4?.design?.paper, 'A4');
    const branding58 = resolveLivePrintBranding(undefined, '58 mm');
    assert.equal(branding58?.design?.paper, '58 mm');

    // invoiceReceipt applies live D1 branding with paperOverride and reconstructed=false
    const sampleInvoice = {
      id: 'INV-LIVE-101',
      invoice: 'INV-LIVE-101',
      date: '03 Dec 2026',
      time: '04:45 PM',
      party: 'Karim Enterprise',
      phone: '01812-334455',
      items: 1,
      subtotal: 4500,
      discount: 200,
      rounding: 0,
      total: 4300,
      paid: 3000,
      due: 1300,
      method: 'Cash',
      status: 'Partial',
      payments: [{ id: 'p1', method: 'Cash', amount: 3000 }],
      salesperson: 'Shoaib',
      lines: [{ id: 'l1', productId: 'PRD-1', name: 'CNC Bed Slab', quantity: '1', unit: 'Set', returnableQuantity: 1, soldBaseQuantity: 1, price: 4500, total: 4500 }],
    };

    const receipt80 = invoiceReceipt(sampleInvoice, 'English + Bangla');
    assert.equal(receipt80.reconstructed, false);
    assert.equal(receipt80.branding?.name, 'Kathmohol Furniture & CNC');
    assert.equal(receipt80.branding?.design?.paper, '80 mm');

    const receipt58 = invoiceReceipt(sampleInvoice, 'English + Bangla', '58 mm');
    assert.equal(receipt58.branding?.design?.paper, '58 mm');

    const receiptA4 = invoiceReceipt(sampleInvoice, 'English + Bangla', 'A4');
    assert.equal(receiptA4.branding?.design?.paper, 'A4');

    // reconstructInvoiceCopy strips unsafe logo and keeps reconstructed=false in live mode
    const parsed = parseSettings(null, 'shop-1').state;
    parsed.sections.business.logo = 'javascript:alert(1)';
    parsed.sections.business.name = 'Kathmohol Furniture & CNC';
    const safeCopy = reconstructInvoiceCopy(receiptA4, parsed, { paperOverride: '58 mm', liveMode: true });
    assert.equal(safeCopy.reconstructed, false);
    assert.equal(safeCopy.branding?.design?.paper, '58 mm');

    // Live reportHtml includes real shop branding + logo and omits preview watermark
    const liveReportHtml = reportHtml({
      title: 'Sales Register',
      subtitle: '01 Dec 2026 — 03 Dec 2026',
      headers: ['Invoice', 'Customer', 'Total'],
      rows: [['INV-LIVE-101', 'Karim Enterprise', 4300]],
      businessName: hydrated.shopName,
      businessNameBn: hydrated.shopNameBn,
      businessAddress: hydrated.address,
      businessPhone: hydrated.phone,
      businessLogo: hydrated.invoiceLogo,
      liveMode: true,
    });
    assert.match(liveReportHtml, /Kathmohol Furniture &amp; CNC/);
    assert.match(liveReportHtml, /কাঠমহল ফার্নিচার ও সিএনসি/);
    assert.match(liveReportHtml, /48 Station Road, Chattogram/);
    assert.match(liveReportHtml, /data:image\/png;base64,/);
    assert.doesNotMatch(liveReportHtml, /HisabIQ UI preview/);

    // Preview mode reportHtml preserves the preview disclaimer
    const previewReportHtml = reportHtml({
      title: 'Sales Register',
      headers: ['Invoice'],
      rows: [],
      liveMode: false,
    });
    assert.match(previewReportHtml, /HisabIQ UI preview/);

    // returnDocument uses non-preview subtitle in live mode
    const retDoc = returnDocument({
      id: 'RET-1',
      date: '03 Dec 2026',
      customer: 'Karim Enterprise',
      invoices: ['INV-LIVE-101'],
      items: 'CNC Bed Slab',
      amount: 500,
      settlement: 'Cash refund',
    });
    assert.equal(retDoc.liveMode, true);
    assert.doesNotMatch(retDoc.subtitle || '', /preview/i);

    // persistSherErpSettingsSection updates hydratedSettings synchronously and notifies subscribers
    const prevNotified = notified;
    persistSherErpSettingsSection('invoices', {
      paper: '58 mm',
      footer: 'Updated Footer',
      showLogo: true,
      showBangla: true,
      design: { paper: '58 mm', template: 'Compact', footer: 'Updated Footer', language: 'English + Bangla', showLogo: true },
    });
    assert.equal(getHydratedSherErpSettings()?.invoicePaper, '58 mm');
    assert.equal(getHydratedSherErpSettings()?.invoiceFooter, 'Updated Footer');
    assert.ok(notified > prevNotified);
  } finally {
    unsub();
  }
});

test('UI print callers wire live branded A4/80mm/58mm printing across POS, Sales, Quotations, and Party/Vendor Statements', () => {
  const posSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Pos.tsx', import.meta.url), 'utf8');
  const salesSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Sales.tsx', import.meta.url), 'utf8');
  const quoteSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/pages/Quotations.tsx', import.meta.url), 'utf8');
  const partyStmtSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/components/parties/PartyStatementDialog.tsx', import.meta.url), 'utf8');
  const vendorStmtSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/components/parties/VendorStatementDialog.tsx', import.meta.url), 'utf8');
  const printReceiptSrc = readFileSync(new URL('../frontend/hisabiq-ui/src/components/brand/printReceipt.tsx', import.meta.url), 'utf8');

  assert.match(posSrc, /data-pos-print-paper=/);
  assert.match(posSrc, /import\('\.\.\/components\/brand\/printReceipt'\)/);
  assert.match(salesSrc, /data-print-paper="80 mm"/);
  assert.match(salesSrc, /data-print-paper="58 mm"/);
  assert.match(quoteSrc, /printQuotationDocument/);
  assert.match(quoteSrc, /useTenantSettings/);
  assert.match(partyStmtSrc, /sanitizePrintLogoUri/);
  assert.match(partyStmtSrc, /!liveMode &&/);
  assert.match(vendorStmtSrc, /sanitizePrintLogoUri/);
  assert.match(printReceiptSrc, /!liveMode &&/);
});
