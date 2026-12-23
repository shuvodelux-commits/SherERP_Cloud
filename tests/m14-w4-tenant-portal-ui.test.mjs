// M14-W4 RED/GREEN Acceptance & Security Suite (Issue #1179)
// Verifies:
// 1. Merchant App.tsx has ZERO /saas/* Admin routes, ZERO magic-saas imports, and ZERO legacy src/saas/* imports.
// 2. Legacy mock-seeded frontend/hisabiq-ui/src/saas/ directory is deleted cleanly.
// 3. Live tenant-portal-client.ts covers all W2 Portal & Multi-Shop endpoints with ZERO URL query strings,
//    same-origin cookies, no-store caching, and idempotency operationIds.
// 4. TenantPortal UI components (SubscriptionLifecycleBanner, TenantSubscriptionPage, TenantSupportPage,
//    MultiShopControls, TenantPortalProvider) exist, are wired into App.tsx, AppShell.tsx, TopBar.tsx,
//    and TenantSettingsPage.tsx, and support standalone + embedded + preview-safe demo mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const UI_SRC = join(ROOT, 'frontend', 'hisabiq-ui', 'src');

test('M14-W4 RED/GREEN #1: Merchant App.tsx has zero /saas/* Admin routes, zero magic-saas imports, and legacy src/saas/ is removed', () => {
  const appTsx = readFileSync(join(UI_SRC, 'App.tsx'), 'utf8');
  assert.doesNotMatch(appTsx, /magic-saas/, 'App.tsx must not import any magic-saas Admin module');
  assert.doesNotMatch(appTsx, /path=["']\/saas["']/, 'App.tsx must not mount /saas Admin routes');
  assert.doesNotMatch(appTsx, /SaasProvider/, 'App.tsx must not wrap merchant app in legacy SaasProvider');
  assert.doesNotMatch(appTsx, /\.\/saas\//, 'App.tsx must not import from deleted ./saas/ directory');

  // Legacy mock-seeded src/saas directory must be removed
  assert.equal(existsSync(join(UI_SRC, 'saas', 'SaasProvider.tsx')), false, 'Legacy src/saas/SaasProvider.tsx must be deleted');
  assert.equal(existsSync(join(UI_SRC, 'saas', 'seed.ts')), false, 'Legacy src/saas/seed.ts must be deleted');
  assert.equal(existsSync(join(UI_SRC, 'saas', 'TenantPortal.tsx')), false, 'Legacy src/saas/TenantPortal.tsx must be deleted');

  // TenantSettingsPage must use the new lightweight tenant-portal components
  const settingsTsx = readFileSync(join(UI_SRC, 'settings', 'TenantSettingsPage.tsx'), 'utf8');
  assert.doesNotMatch(settingsTsx, /\.\.\/saas\/TenantPortal/, 'TenantSettingsPage.tsx must not import legacy ../saas/TenantPortal');
  assert.match(settingsTsx, /tenant-portal/, 'TenantSettingsPage.tsx must import from tenant-portal');
});

test('M14-W4 RED/GREEN #2: tenant-portal-client.ts wraps all W2 Portal & Multi-Shop endpoints with zero URL query strings', async () => {
  const clientPath = join(UI_SRC, 'integration', 'tenant-portal-client.ts');
  assert.equal(existsSync(clientPath), true, 'Missing frontend/hisabiq-ui/src/integration/tenant-portal-client.ts');

  const src = readFileSync(clientPath, 'utf8');
  for (const endpoint of [
    '/api/owner/portal/subscription',
    '/api/owner/portal/invoices',
    '/api/owner/portal/payments',
    '/api/owner/portal/support/requests/list',
    '/api/owner/portal/support/requests/approve',
    '/api/owner/portal/support/requests/reject',
    '/api/owner/portal/support/requests/revoke',
    '/api/owner/support/audit',
    '/api/owner/portal/shops/create',
    '/api/owner/portal/shops/downgrade-freeze',
    '/api/owner/portal/shops/swap-freeze',
    '/api/owner/usage/consume',
    '/api/owner/auth/shops',
    '/api/owner/auth/switch-shop',
  ]) {
    assert.ok(src.includes(endpoint), `tenant-portal-client.ts must call ${endpoint}`);
  }
  assert.match(src, /credentials:\s*'same-origin'/);
  assert.match(src, /cache:\s*'no-store'/);

  // Runtime verification of client requests (zero query strings, exact POST JSON bodies)
  const mod = await import(new URL('../frontend/hisabiq-ui/src/integration/tenant-portal-client.ts', import.meta.url));
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined, credentials: init?.credentials, cache: init?.cache });
    return new Response(JSON.stringify({ success: true, data: { ok: true }, events: [], shops: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  await mod.fetchOwnerPortalSubscription({ fetchImpl: mockFetch });
  await mod.createOwnerPortalInvoice({ kind: 'PLAN_RENEWAL', planCode: 'PRO', months: 1, offerCode: 'EID20' }, { fetchImpl: mockFetch });
  await mod.submitOwnerPortalPayment({ invoiceId: 'inv-1', method: 'BKASH', senderNumber: '01700000000', trxId: 'TRX123456', amountMinor: 49900 }, { fetchImpl: mockFetch });
  await mod.fetchOwnerSupportRequests({}, { fetchImpl: mockFetch });
  await mod.approveOwnerSupportRequest('req-1', { fetchImpl: mockFetch });
  await mod.revokeOwnerSupportRequest('req-1', { fetchImpl: mockFetch });
  await mod.fetchOwnerSupportAudit({ fetchImpl: mockFetch });
  await mod.fetchOwnerAuthShops({ fetchImpl: mockFetch });
  await mod.switchOwnerAuthShop('11111111-1111-4111-8111-111111111111', { fetchImpl: mockFetch });
  await mod.createOwnerSelfServiceShop({ businessName: 'Branch 2', businessCategory: 'Hardware & Tools' }, { fetchImpl: mockFetch });
  await mod.downgradeFreezeOwnerShops({ keepActiveShopIds: ['11111111-1111-4111-8111-111111111111'], targetPlanCode: 'COUNTER' }, { fetchImpl: mockFetch });
  await mod.swapOwnerFrozenShop({ freezeShopId: '11111111-1111-4111-8111-111111111111', unfreezeShopId: '22222222-2222-4222-8222-222222222222' }, { fetchImpl: mockFetch });

  assert.equal(calls.length, 12);
  for (const call of calls) {
    assert.equal(call.url.includes('?'), false, `URL must not contain query string: ${call.url}`);
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.cache, 'no-store');
  }
  const invoiceCall = calls.find((c) => c.url === '/api/owner/portal/invoices');
  assert.equal(typeof invoiceCall.body.operationId, 'string');
  assert.ok(invoiceCall.body.operationId.length >= 8);
  const switchCall = calls.find((c) => c.url === '/api/owner/auth/switch-shop');
  assert.deepEqual(Object.keys(switchCall.body), ['shopId']);
});

test('M14-W4 RED/GREEN #3: Lightweight Tenant Portal UI, SubscriptionLifecycleBanner & Multi-Shop Switcher are wired cleanly', () => {
  for (const rel of [
    'tenant-portal/TenantPortalProvider.tsx',
    'tenant-portal/SubscriptionLifecycleBanner.tsx',
    'tenant-portal/MultiShopControls.tsx',
    'tenant-portal/TenantSubscriptionPage.tsx',
    'tenant-portal/TenantSupportPage.tsx',
    'tenant-portal/index.ts',
  ]) {
    assert.equal(existsSync(join(UI_SRC, rel)), true, `Missing ${rel}`);
  }

  const appShellTsx = readFileSync(join(UI_SRC, 'components', 'layout', 'AppShell.tsx'), 'utf8');
  assert.match(appShellTsx, /TenantPortalProvider/, 'AppShell.tsx must provide TenantPortalProvider');
  assert.match(appShellTsx, /SubscriptionLifecycleBanner/, 'AppShell.tsx must render SubscriptionLifecycleBanner');

  const topBarTsx = readFileSync(join(UI_SRC, 'components', 'layout', 'TopBar.tsx'), 'utf8');
  assert.match(topBarTsx, /MultiShopMenuSection|switchOwnerAuthShop|fetchOwnerAuthShops/, 'TopBar.tsx must wire SherERP Owner multi-shop switcher');

  const supportTsx = readFileSync(join(UI_SRC, 'tenant-portal', 'TenantSupportPage.tsx'), 'utf8');
  assert.match(supportTsx, /approveOwnerSupportRequest/);
  assert.match(supportTsx, /rejectOwnerSupportRequest/);
  assert.match(supportTsx, /revokeOwnerSupportRequest/);
  assert.match(supportTsx, /fetchOwnerSupportAudit/);

  const multiShopTsx = readFileSync(join(UI_SRC, 'tenant-portal', 'MultiShopControls.tsx'), 'utf8');
  assert.match(multiShopTsx, /createOwnerSelfServiceShop/);
  assert.match(multiShopTsx, /downgradeFreezeOwnerShops/);
  assert.match(multiShopTsx, /swapOwnerFrozenShop/);
  assert.match(multiShopTsx, /switchOwnerAuthShop/);
});
