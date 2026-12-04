import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('PR #995 live-store persists flat Business and Invoice settings keys and exports Quick-PIN device setup', () => {
  const storeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts', import.meta.url),
    'utf8',
  );
  assert.match(storeSrc, /'Shop Name Bangla'/);
  assert.match(storeSrc, /'Phone 1'/);
  assert.match(storeSrc, /'Receipt Size'/);
  assert.match(storeSrc, /'Invoice Footer'/);
  assert.match(storeSrc, /export async function setupSherErpTrustedDevicePin/);
  assert.match(storeSrc, /\/api\/owner\/trusted-device\/setup/);
});

test('PR #995 AccountSecuritySettings and TenantSettingsPage gate live mode without raw preview walkthrough lock-in', () => {
  const secSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/AccountSecuritySettings.tsx', import.meta.url),
    'utf8',
  );
  const pageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(secSrc, /isSherErpLiveModeActive/);
  assert.match(secSrc, /setupSherErpTrustedDevicePin/);
  assert.match(secSrc, /revokeSherErpTrustedDevice/);
  assert.match(pageSrc, /isSherErpLiveModeActive/);
});

test('PR #996 live-store wires all D1-supported Business, Invoice, Sales, Products & Money keys and audit/offline helpers', () => {
  const storeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts', import.meta.url),
    'utf8',
  );
  for (const key of [
    'Shop Name Bangla',
    'Phone 1',
    'Phone 2',
    'Email',
    'Shop Description',
    'Address',
    'Currency Symbol',
    'Currency Code',
    'Timezone',
    'Tax Percent',
    'Receipt Size',
    'Invoice Footer',
    'Invoice Title',
    'Invoice Terms',
    'Invoice Payment Terms Text',
    'Invoice Show Bismillah',
    'Invoice Show Signature',
    'Invoice Proprietor Name',
    'Default Discount',
    'POS Show Purchase Price',
    'Low Stock Threshold',
    'Default Bank Account',
    'Day Book Editable Days',
  ]) {
    assert.ok(storeSrc.includes(`'${key}'`), `Expected D1 key '${key}' in shererp-live-store.ts`);
  }
  assert.match(storeSrc, /export function getHydratedSherErpAuditEvents/);
  assert.match(storeSrc, /export function getSherErpOfflineSyncEngine/);
  assert.match(storeSrc, /export async function fetchSherErpAuditLedger/);
});

test('PR #996 ActivityPage connects to live /api/owner/audit/ledger and OfflinePage connects to live IndexedDB sync engine', () => {
  const actSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/security/ActivityPage.tsx', import.meta.url),
    'utf8',
  );
  const offSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/security/OfflinePage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(actSrc, /fetchSherErpAuditLedger/);
  assert.match(actSrc, /getHydratedSherErpAuditEvents/);
  assert.match(actSrc, /isSherErpLiveModeActive/);

  assert.match(offSrc, /getSherErpOfflineSyncEngine/);
  assert.match(offSrc, /getBrowserOfflineDb/);
  assert.match(offSrc, /LiveOfflinePage/);
  assert.match(offSrc, /data-settings-live-offline/);
});

test('PR #996 hides unbuilt demo settings tabs (notifications, support, subscription) and fixes live header copy', () => {
  const secList = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/settingsSections.ts', import.meta.url),
    'utf8',
  );
  const navSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/SettingsNav.tsx', import.meta.url),
    'utf8',
  );
  const homeSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/magic/SettingsHome.tsx', import.meta.url),
    'utf8',
  );
  const pageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(secList, /export const LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(secList, /'notifications'/);
  assert.match(secList, /'support'/);
  assert.match(secList, /'subscription'/);
  assert.match(navSrc, /LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(homeSrc, /LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(pageSrc, /LIVE_HIDDEN_SETTINGS_SECTIONS/);
  assert.match(pageSrc, /Live business settings synced with your SherERP cloud database/);
});

test('PR #997 TenantSettingsPage imports isSherErpLiveModeActive and TopBar/Provider preserve live Owner identity', () => {
  const pageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  const topBarSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/TopBar.tsx', import.meta.url),
    'utf8',
  );
  const provSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsProvider.tsx', import.meta.url),
    'utf8',
  );

  // Must explicitly import isSherErpLiveModeActive so Settings never throws ReferenceError at runtime
  assert.match(pageSrc, /import\s*\{[^}]*\bisSherErpLiveModeActive\b[^}]*\}\s*from\s*['"]\.\.\/integration\/shererp-live-store(?:\.ts)?['"]/);

  // TopBar must resolve authenticated shererp Owner/Staff name, role, and business subtitle without requiring staff-rbac
  assert.doesNotMatch(topBarSrc, /shererpAuth && shererpAuth\.features\.includes\('staff-rbac'\)/);
  assert.match(topBarSrc, /shererpAuth\.businessName \|\| shererpAuth\.username/);

  // TenantSettingsProvider must preserve active Owner slot at employees[0] when staff users are hydrated
  assert.match(provSrc, /const ownerEntry = \{/);
  assert.match(provSrc, /next\.sections\.team\.employees = \[ownerEntry, \.\.\.staffEntries\]/);
});
