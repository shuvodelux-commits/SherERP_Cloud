/**
 * Wave 1 Post-QA Follow-Up Tests:
 * 1. Live Settings -> Money & accounts uses real active BNK- moneyAccountsStore options
 *    with zero hardcoded "Dutch-Bangla Bank · 4582" / "bKash Business · 01711•••412" defaults
 *    and zero "saved locally" copy in live shererp mode (demo mode stays isolated).
 * 2. ChequeDialogs.tsx fallback placeholder removes "Dutch-Bangla Bank · 4582".
 * 3. PageHeader.tsx allows non-compact h1 wrapping below 640px (fixing dashboard@320x740 overflow).
 * 4. CONTROL_D1_MIGRATIONS registers 0025_control_wave1_4plan_entitlements.sql (saas_plan_quotas).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTROL_D1_MIGRATIONS } from '../scripts/portable-account-config.mjs';
import {
  buildLiveSettingsAccountOptions,
  isDemoPreviewBankLabel,
} from '../frontend/hisabiq-ui/src/settings/transactionSettings.ts';

const REPO = process.cwd();

test('W1-FU-01: buildLiveSettingsAccountOptions returns active BNK- options in live mode without balances or demo labels, preserving demo mode', () => {
  const accounts = [
    { id: 'CASH_DRAWER', name: 'Cash counter', type: 'Cash', status: 'Active', currentBalance: 25000 },
    { id: 'BNK-000001', name: 'DBBL Main Business', institution: 'Dutch-Bangla Bank', type: 'Bank', status: 'Active', currentBalance: 53500 },
    { id: 'BNK-000002', name: 'Old Closed Bank', institution: 'City Bank', type: 'Bank', status: 'Inactive', currentBalance: 0 },
    { id: 'BNK-000003', name: 'bKash Merchant', institution: 'bKash', type: 'MFS', status: 'Active', currentBalance: 13215 },
  ];

  // Live Bank options: active Bank BNK- only, zero balances, zero demo strings
  const bankOpts = buildLiveSettingsAccountOptions('defaultBank', accounts, true, ['Dutch-Bangla Bank · 4582']);
  assert.deepEqual(bankOpts, [{ value: 'BNK-000001', label: 'DBBL Main Business' }]);
  assert.ok(bankOpts.every((o) => !String(o.label).includes('53500') && !String(o.label).includes('৳')));

  // Live Mobile Banking options: active MFS BNK- only
  const mfsOpts = buildLiveSettingsAccountOptions('defaultMobile', accounts, true, ['bKash Business · 01711•••412']);
  assert.deepEqual(mfsOpts, [{ value: 'BNK-000003', label: 'bKash Merchant' }]);

  // Live with 0 matching accounts: disabled helpful placeholder, zero demo strings
  const emptyBankOpts = buildLiveSettingsAccountOptions('defaultBank', [], true, ['Dutch-Bangla Bank · 4582']);
  assert.equal(emptyBankOpts.length, 1);
  assert.equal(emptyBankOpts[0].value, '');
  assert.equal(emptyBankOpts[0].disabled, true);
  assert.doesNotMatch(emptyBankOpts[0].label, /Dutch-Bangla/i);

  // Live Purchase defaultAccount: CASH_DRAWER + active Bank/MFS only
  const purchaseOpts = buildLiveSettingsAccountOptions('defaultAccount', accounts, true, ['Cash counter', 'Dutch-Bangla Bank · 4582']);
  assert.deepEqual(purchaseOpts.map((o) => o.value), ['CASH_DRAWER', 'BNK-000001', 'BNK-000003']);

  // Demo mode stays untouched with fallback options
  const demoBankOpts = buildLiveSettingsAccountOptions('defaultBank', accounts, false, ['Dutch-Bangla Bank · 4582']);
  assert.deepEqual(demoBankOpts, [{ value: 'Dutch-Bangla Bank · 4582', label: 'Dutch-Bangla Bank · 4582' }]);

  // Demo preview bank label detection
  assert.equal(isDemoPreviewBankLabel('Dutch-Bangla Bank · 4582'), true);
  assert.equal(isDemoPreviewBankLabel('bKash Business · 01711•••412'), true);
  assert.equal(isDemoPreviewBankLabel('Nagad Merchant · 01819•••771'), true);
  assert.equal(isDemoPreviewBankLabel('BNK-000001'), false);
});

test('W1-FU-02: LiveSettingsSection, TenantSettingsPage & TenantSettingsProvider wire live moneyAccountsStore and remove live "saved locally" copy', () => {
  const liveSec = readFileSync(join(REPO, 'frontend/hisabiq-ui/src/settings/magic/LiveSettingsSection.tsx'), 'utf8');
  assert.match(liveSec, /subscribeMoneyAccounts/);
  assert.match(liveSec, /buildLiveSettingsAccountOptions/);
  assert.match(liveSec, /liveMode \? 'Business settings · synced with HisabIQ' : 'Business settings · saved locally'/);

  const settingsPage = readFileSync(join(REPO, 'frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx'), 'utf8');
  assert.match(settingsPage, /subscribeMoneyAccounts/);
  assert.match(settingsPage, /buildLiveSettingsAccountOptions/);

  const provider = readFileSync(join(REPO, 'frontend/hisabiq-ui/src/settings/TenantSettingsProvider.tsx'), 'utf8');
  assert.match(provider, /isDemoPreviewBankLabel/);
});

test('W1-FU-03: ChequeDialogs.tsx removes hardcoded Dutch-Bangla preview placeholder and PageHeader.tsx allows 320px title wrap', () => {
  const chequeSrc = readFileSync(join(REPO, 'frontend/hisabiq-ui/src/components/finance/ChequeDialogs.tsx'), 'utf8');
  assert.doesNotMatch(chequeSrc, /Dutch-Bangla Bank · 4582/);

  const headerSrc = readFileSync(join(REPO, 'frontend/hisabiq-ui/src/components/PageHeader.tsx'), 'utf8');
  assert.match(headerSrc, /sm:whitespace-nowrap/);
  assert.match(headerSrc, /break-words/);
});

test('W1-FU-04: CONTROL_D1_MIGRATIONS registers 0025_control_wave1_4plan_entitlements.sql right after 0024 with saas_plan_quotas sentinel', () => {
  const idx24 = CONTROL_D1_MIGRATIONS.findIndex((m) => m.path.endsWith('0024_control_catalog_descriptions.sql'));
  const idx25 = CONTROL_D1_MIGRATIONS.findIndex(
    (m) => m.path === 'staging-migrations/platform-onboarding/0025_control_wave1_4plan_entitlements.sql' && m.table === 'saas_plan_quotas',
  );
  assert.ok(idx24 >= 0, '0024 must be registered');
  assert.equal(idx25, idx24 + 1, '0025 must be registered immediately after 0024 with saas_plan_quotas sentinel');
});
