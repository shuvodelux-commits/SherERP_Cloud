import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  ALL_INVOICE_DESIGN_IDS,
  SETTINGS_SNAPSHOT_KEY,
  fetchSherErpSettings,
  normalizeSherErpInvoiceDesign,
} from '../frontend/hisabiq-ui/src/integration/shererp-settings-adapter.ts';

test('Phase 6 RED/GREEN: fetchSherErpSettings caches live /api/owner/settings + /api/owner/settings/invoice-design into IndexedDB and restores cleanly offline', async () => {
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
          shopName: 'Kathmahal Hardware',
          shopNameBn: 'কাঠমহল হার্ডওয়্যার',
          phone: '01711-000000',
          address: 'Nawabpur Road, Dhaka',
          currencySymbol: '৳',
          timezone: 'Asia/Dhaka',
          invoicePrefix: 'INV-',
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          design: 'elegant',
          paper: 'pad',
          lang: 'bn',
          accent: '#1D4ED8',
          padOffset: 42,
          footer: 'কাঠমহল — ধন্যবাদ!',
          content: { sku: true, logo: true, warranty: false },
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
  assert.equal(live.data.shop.shopName, 'Kathmahal Hardware');
  assert.equal(live.data.shop.shopNameBn, 'কাঠমহল হার্ডওয়্যার');
  assert.equal(live.data.invoiceDesign.design, 'elegant');
  assert.equal(live.data.invoiceDesign.paper, 'pad');
  assert.equal(live.data.invoiceDesign.lang, 'bn');
  assert.equal(live.data.invoiceDesign.accent, '#1d4ed8');
  assert.equal(live.data.invoiceDesign.padOffset, 42);
  assert.equal(live.data.invoiceDesign.content.sku, true);
  assert.equal(live.data.invoiceDesign.content.warranty, false);
  assert.ok(await db.getSnapshot(SETTINGS_SNAPSHOT_KEY), 'Settings snapshot must be persisted in IndexedDB');

  // 3. Offline restore returns exact cached settings & invoice design
  const cached = await fetchSherErpSettings({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.shop.shopName, 'Kathmahal Hardware');
  assert.equal(cached.data.invoiceDesign.design, 'elegant');
  assert.equal(cached.data.invoiceDesign.padOffset, 42);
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

test('Phase 6 RED/GREEN: normalizeSherErpInvoiceDesign supports all 6 HisabIQ_ui designs and sanitizes hex/padOffset', () => {
  assert.deepEqual(ALL_INVOICE_DESIGN_IDS, ['standard', 'classic', 'compact', 'modern', 'elegant', 'bold']);
  for (const id of ALL_INVOICE_DESIGN_IDS) {
    const normalized = normalizeSherErpInvoiceDesign({ design: id.toUpperCase() });
    assert.equal(normalized.design, id);
  }

  const sanitized = normalizeSherErpInvoiceDesign({
    design: 'unknown-design',
    paper: '80mm',
    lang: 'english',
    accent: 'javascript:alert(1)',
    padOffset: 999,
  });
  assert.equal(sanitized.design, 'standard');
  assert.equal(sanitized.paper, '80mm');
  assert.equal(sanitized.lang, 'en');
  assert.equal(sanitized.accent, '#0d7c74');
  assert.equal(sanitized.padOffset, 120);
});

test('Phase 6 RED/GREEN: fetchSherErpSettings degrades cleanly when invoice-design endpoint is feature-gated (404)', async () => {
  const db = createMemoryOfflineDb();
  const res = await fetchSherErpSettings({
    db,
    isOnline: () => true,
    fetchImpl: async url => {
      if (url === '/api/owner/settings') {
        return new Response(JSON.stringify({
          data: { shopName: 'Shop Alpha', currencySymbol: '৳' },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('Not found', { status: 404 });
    },
  });

  assert.equal(res.source, 'live');
  assert.equal(res.data.settingsAvailable, true);
  assert.equal(res.data.invoiceDesignAvailable, false);
  assert.equal(res.data.shop.shopName, 'Shop Alpha');
  assert.equal(res.data.invoiceDesign.design, 'standard');
});
