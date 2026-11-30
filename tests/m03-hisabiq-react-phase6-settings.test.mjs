import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  ALL_INVOICE_DESIGN_IDS,
  ALL_PAPER_SIZES,
  SETTINGS_SNAPSHOT_KEY,
  fetchSherErpSettings,
  normalizeSherErpInvoiceDesign,
  saveLocalInvoiceDesignSnapshot,
} from '../frontend/hisabiq-ui/src/integration/shererp-settings-adapter.ts';

test('Phase 6 RED/GREEN: all 6 HisabIQ_ui invoice designs and 4 paper layouts normalize cleanly', () => {
  assert.deepEqual(ALL_INVOICE_DESIGN_IDS, [
    'standard',
    'classic',
    'compact',
    'modern',
    'elegant',
    'bold',
  ]);
  assert.deepEqual(ALL_PAPER_SIZES, ['a4', '80mm', '58mm', 'pad']);

  for (const id of ALL_INVOICE_DESIGN_IDS) {
    const label = id[0].toUpperCase() + id.slice(1);
    const normalized = normalizeSherErpInvoiceDesign({
      'Invoice Template': label,
      'Invoice Paper Size': 'A4',
      'Invoice Language': 'mixed',
      'Invoice Accent Color': '#0d7c74',
    });
    assert.equal(normalized.design, id);
    assert.equal(normalized.paper, 'a4');
    assert.equal(normalized.lang, 'mixed');
  }

  // Unsupported paper falls back to first supported paper for Elegant ('a4')
  const elegantWith80mm = normalizeSherErpInvoiceDesign({
    'Invoice Template': 'Elegant',
    'Invoice Paper Size': '80mm',
  });
  assert.equal(elegantWith80mm.design, 'elegant');
  assert.equal(elegantWith80mm.paper, 'a4');
});

test('Phase 6 RED/GREEN: fetchSherErpSettings caches live settings + all 6 invoice designs into IndexedDB and restores cleanly offline', async () => {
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
            'Shop Phone': '01686-402240',
            'Shop Address': 'Gurudaspur, Natore',
            'Currency Symbol': '৳',
            'Timezone': 'Asia/Dhaka',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          settings: {
            'Invoice Template': 'Modern',
            'Invoice Paper Size': '80mm',
            'Invoice Language': 'bn',
            'Invoice Accent Color': '#1d4ed8',
            'Invoice Footer Note': 'ধন্যবাদ আবার আসবেন',
          },
          logoDataUri: null,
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
  assert.equal(live.data.invoiceDesign.design, 'modern');
  assert.equal(live.data.invoiceDesign.paper, '80mm');
  assert.equal(live.data.invoiceDesign.lang, 'bn');
  assert.equal(live.data.invoiceDesign.accent, '#1d4ed8');
  assert.equal(live.data.availableDesigns.length, 6);
  assert.ok(await db.getSnapshot(SETTINGS_SNAPSHOT_KEY), 'Settings snapshot must be persisted in IndexedDB');

  // 3. Local Studio design selection persists across offline restore
  await saveLocalInvoiceDesignSnapshot(
    {
      ...live.data,
      invoiceDesign: { ...live.data.invoiceDesign, design: 'bold', paper: 'a4' },
    },
    db,
  );

  const cached = await fetchSherErpSettings({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.invoiceDesign.design, 'bold');
  assert.equal(cached.data.invoiceDesign.paper, 'a4');
  assert.equal(typeof cached.updatedAtMs, 'number');

  // 4. Online 401 fails closed without leaking cached snapshot
  const unauth = await fetchSherErpSettings({
    db,
    isOnline: () => true,
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Owner session required.' }), { status: 401 }),
  });
  assert.equal(unauth.source, 'unauthorized');
  assert.equal(unauth.data, null);
});
