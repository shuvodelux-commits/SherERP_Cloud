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
