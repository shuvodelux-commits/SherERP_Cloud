import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryOfflineDb } from '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts';
import {
  SETTINGS_SNAPSHOT_KEY,
  fetchSherErpSettings,
  normalizeInvoiceDesignId,
  normalizeSherErpSettingsPayload,
} from '../frontend/hisabiq-ui/src/integration/shererp-settings-adapter.ts';
import { invoiceDesigns } from '../frontend/hisabiq-ui/src/settings/magic/invoice/invoiceDesigns.ts';

test('Phase 6 RED/GREEN: fetchSherErpSettings caches live shop branding & invoice design into IndexedDB and restores cleanly offline', async () => {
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
            'Shop Name Bangla': 'কাঠমহল হার্ডওয়্যার',
            Phone: '01711000000',
            Address: 'Mirpur 10, Dhaka',
            'Address Bangla': 'মিরপুর ১০, ঢাকা',
            'Currency Symbol': '৳',
            Timezone: 'Asia/Dhaka',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({
        success: true,
        data: {
          logoDataUri: 'data:image/png;base64,iVBORw0KGgo=',
          settings: {
            'Invoice Template': 'Elegant',
            'Invoice Footer': 'Thank you for your business!',
          },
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
  assert.equal(live.data.branding.shopName, 'Kathmahal Hardware');
  assert.equal(live.data.branding.shopNameBn, 'কাঠমহল হার্ডওয়্যার');
  assert.equal(live.data.branding.logoDataUri, 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(live.data.invoiceDesign.design, 'elegant');
  assert.equal(live.data.invoiceDesign.footer, 'Thank you for your business!');
  assert.ok(await db.getSnapshot(SETTINGS_SNAPSHOT_KEY), 'Settings snapshot must be persisted in IndexedDB');

  // 3. Offline restore returns exact cached branding & invoice design
  const cached = await fetchSherErpSettings({
    db,
    isOnline: () => false,
    fetchImpl: async () => { throw new Error('Should not call fetch while offline'); },
  });
  assert.equal(cached.source, 'offline-cache');
  assert.equal(cached.data.branding.shopName, 'Kathmahal Hardware');
  assert.equal(cached.data.invoiceDesign.design, 'elegant');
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

test('Phase 6 RED/GREEN: all 6 HisabIQ_ui invoice designs normalize cleanly and unsafe SVG logo data URIs are rejected', () => {
  assert.equal(invoiceDesigns.length, 6);
  for (const id of ['standard', 'classic', 'compact', 'modern', 'elegant', 'bold']) {
    assert.equal(normalizeInvoiceDesignId(id), id);
    assert.equal(normalizeInvoiceDesignId(id.toUpperCase()), id);
  }

  const sanitized = normalizeSherErpSettingsPayload(
    { data: { settings: { 'Shop Name': 'Test Shop' } } },
    { data: { logoDataUri: 'data:image/svg+xml;base64,PHN2Zz4=', settings: { 'Invoice Template': 'Bold' } } },
    true,
  );
  assert.equal(sanitized.branding.logoDataUri, null, 'SVG data URIs must be rejected');
  assert.equal(sanitized.invoiceDesign.design, 'bold');

  const workspaceSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/SherErpSettingsWorkspace.tsx', import.meta.url),
    'utf8',
  );
  assert.match(workspaceSrc, /DesignGallery/);
  assert.match(workspaceSrc, /premium=\{true\}/);
  assert.match(workspaceSrc, /InvoiceDocument/);
});
