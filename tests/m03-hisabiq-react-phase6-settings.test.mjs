import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  ALL_INVOICE_DESIGN_IDS,
  SETTINGS_SNAPSHOT_KEY,
  createDefaultInvoiceDesign,
  fetchSherErpSettings,
  normalizeDesignId,
  normalizeDocLanguage,
  normalizePaperSize,
  saveSherErpInvoiceDesignPreference,
} from '../frontend/hisabiq-ui/src/integration/shererp-settings-adapter.ts';

test('Phase 6 RED/GREEN: fetchSherErpSettings caches live /api/owner/settings + /api/owner/settings/invoice-design and restores offline', async () => {
  const db = createMemoryOfflineDb();

  // 1. Empty offline device returns empty-offline
  const emptyOffline = await fetchSherErpSettings({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(emptyOffline.source, 'empty-offline');
  assert.equal(emptyOffline.data, null);

  // 2. Online fetch hits exact query-free endpoints with same-origin cookies
  const seenRequests = [];
  const onlineFetch = async (url, init) => {
    seenRequests.push({ url, method: init?.method, credentials: init?.credentials });
    if (url === '/api/owner/settings') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Shop Name': 'Kathmahal Hardware',
            'Shop Name (Bangla)': 'কাঠমহল হার্ডওয়্যার',
            'Shop Phone': '01711-000000',
            'Shop Address': 'Gurudaspur, Natore',
            'Currency Symbol': '৳',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Invoice Template': 'elegant',
            'Invoice Paper Size': 'pad',
            'Invoice Language': 'bn',
            'Invoice Accent Color': '#1d4ed8',
            'Invoice Pad Offset': '42',
            'Invoice Footer': 'Thank you!',
          },
          logoDataUri: 'data:image/png;base64,iVBORw0KGgo=',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Not found', { status: 404 });
  };

  const live = await fetchSherErpSettings({ db, fetchImpl: onlineFetch, isOnline: () => true });
  assert.equal(live.source, 'live');
  assert.deepEqual(seenRequests, [
    { url: '/api/owner/settings', method: 'GET', credentials: 'same-origin' },
    { url: '/api/owner/settings/invoice-design', method: 'GET', credentials: 'same-origin' },
  ]);
  assert.equal(live.data.profile.shopName, 'Kathmahal Hardware');
  assert.equal(live.data.profile.shopNameBn, 'কাঠমহল হার্ডওয়্যার');
  assert.equal(live.data.profile.logoDataUri, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(live.data.invoiceDesign.design, 'elegant');
  assert.equal(live.data.invoiceDesign.paper, 'pad');
  assert.equal(live.data.invoiceDesign.lang, 'bn');
  assert.equal(live.data.invoiceDesign.accent, '#1d4ed8');
  assert.equal(live.data.invoiceDesign.padOffset, 42);
  assert.equal(live.data.invoiceDesign.footer, 'Thank you!');
  assert.ok(await db.getSnapshot(SETTINGS_SNAPSHOT_KEY), 'Settings snapshot must be persisted in IndexedDB');

  // 3. Updating local invoice design preference persists in IndexedDB for offline restore
  await saveSherErpInvoiceDesignPreference(
    {
      ...createDefaultInvoiceDesign(),
      design: 'bold',
      paper: '80mm',
      lang: 'mixed',
      accent: '#0b1a2c',
      footer: 'Visit again!',
    },
    { db },
  );

  const cached = await fetchSherErpSettings({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.invoiceDesign.design, 'bold');
  assert.equal(cached.data.invoiceDesign.paper, '80mm');
  assert.equal(cached.data.profile.shopName, 'Kathmahal Hardware');

  // 4. Online 401 fails closed without leaking cached snapshot
  const unauth = await fetchSherErpSettings({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Owner session required.' }), { status: 401 }),
  });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.data, null);
});

test('Phase 6 RED/GREEN: all 6 HisabIQ_ui invoice designs, 4 paper sizes, and 3 document languages normalize cleanly', () => {
  assert.deepEqual(ALL_INVOICE_DESIGN_IDS, [
    'standard',
    'classic',
    'compact',
    'modern',
    'elegant',
    'bold',
  ]);
  for (const id of ALL_INVOICE_DESIGN_IDS) {
    assert.equal(normalizeDesignId(id.toUpperCase()), id);
  }
  assert.equal(normalizeDesignId('unknown'), 'standard');
  assert.equal(normalizePaperSize('A4'), 'a4');
  assert.equal(normalizePaperSize('80mm'), '80mm');
  assert.equal(normalizePaperSize('58mm'), '58mm');
  assert.equal(normalizePaperSize('Business Pad'), 'pad');
  assert.equal(normalizeDocLanguage('Bangla'), 'bn');
  assert.equal(normalizeDocLanguage('English'), 'en');
  assert.equal(normalizeDocLanguage('mixed'), 'mixed');
});
