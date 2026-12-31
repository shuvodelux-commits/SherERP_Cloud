/**
 * Wave 1 Follow-Up Cleanup — Settings Live Money Defaults, TransactionSettingsCard mount,
 * ChequeDialogs placeholder/copy cleanup, and PageHeader 320px wrap fix.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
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

const readUi = (rel) => readFileSync(
  new URL(`../frontend/hisabiq-ui/src/${rel}`, import.meta.url),
  'utf8',
);

test('W1-CLEAN-01: LiveSettingsSection wires reactive useMoneyAccounts, mounts TransactionSettingsCard, and hides saved-locally copy in live mode', () => {
  const src = readUi('settings/magic/LiveSettingsSection.tsx');
  assert.match(src, /useMoneyAccounts/, 'LiveSettingsSection must subscribe to reactive useMoneyAccounts');
  assert.match(src, /filterMoneyAccountsForMethod/, 'LiveSettingsSection must filter active Bank/MFS accounts strictly by method');
  assert.match(src, /formatMoneyAccountOptionLabel/, 'LiveSettingsSection must use balance-free option labels');
  assert.match(src, /<TransactionSettingsCard/, 'LiveSettingsSection must mount Wave 1 TransactionSettingsCard under section === money');
  assert.doesNotMatch(
    src,
    /status=\{notice \|\| 'Business settings · saved locally'\}/,
    'LiveSettingsSection must not hardcode saved-locally status in live mode',
  );
  assert.match(src, /synced with HisabIQ cloud/, 'LiveSettingsSection must show cloud-synced status in live mode');
});

test('W1-CLEAN-02: TenantSettingsProvider strips hardcoded demo bank labels during live hydration and hydrates Wave 1 transaction settings', () => {
  const src = readUi('settings/TenantSettingsProvider.tsx');
  assert.match(src, /resolveLiveDefaultAccountId|isDemoBankLabel/, 'TenantSettingsProvider must sanitize demo bank defaults in live mode');
  assert.match(src, /defaultMobile/, 'TenantSettingsProvider must hydrate or clear defaultMobile in live mode');
  assert.match(src, /defaultMfsFeePercent/, 'TenantSettingsProvider must hydrate Wave 1 defaultMfsFeePercent');
  assert.match(src, /enabledPaymentMethods/, 'TenantSettingsProvider must hydrate Wave 1 enabledPaymentMethods');
  assert.match(src, /requireCustomerForDue/, 'TenantSettingsProvider must hydrate Wave 1 requireCustomerForDue');
});

test('W1-CLEAN-03: shererp-live-store hydrates & persists Wave 1 transaction settings via sanitizeSettingsForLiveSave with zero demo bank leakage', () => {
  const src = readUi('integration/shererp-live-store.ts');
  assert.match(src, /sanitizeSettingsForLiveSave/, 'shererp-live-store must sanitize settings payload before live save');
  assert.match(src, /defaultBankId/, 'shererp-live-store must hydrate/persist defaultBankId');
  assert.match(src, /defaultMobileId/, 'shererp-live-store must hydrate/persist defaultMobileId');
  assert.match(src, /enabledPaymentMethods/, 'shererp-live-store must hydrate/persist enabledPaymentMethods');
  assert.match(src, /defaultMfsFeePercent/, 'shererp-live-store must hydrate/persist defaultMfsFeePercent');
  assert.match(src, /requireCustomerForDue/, 'shererp-live-store must hydrate/persist requireCustomerForDue');
});

test('W1-CLEAN-04: TenantSettingsPage suppresses "Discard preview and continue" in live mode', () => {
  const src = readUi('settings/TenantSettingsPage.tsx');
  assert.match(
    src,
    /isSherErpLiveModeActive\(\)\s*\?\s*["']Discard changes and continue["']/,
    'TenantSettingsPage must say "Discard changes and continue" in live mode instead of "Discard preview and continue"',
  );
});

test('W1-CLEAN-05: ChequeDialogs removes hardcoded demo bank placeholder and suppresses "this preview" copy in live mode', () => {
  const src = readUi('components/finance/ChequeDialogs.tsx');
  assert.doesNotMatch(
    src,
    /Dutch-Bangla Bank · 4582/,
    'ChequeDialogs must not use hardcoded demo bank name as placeholder',
  );
  assert.match(src, /isSherErpLiveModeActive/, 'ChequeDialogs must check live mode before showing preview attachment copy');
});

test('W1-CLEAN-06: PageHeader allows non-compact headings to wrap cleanly on 320px phones while keeping compact single-line parity', () => {
  const src = readUi('components/PageHeader.tsx');
  assert.match(
    src,
    /break-words.*sm:whitespace-nowrap|\[text-wrap:balance\].*sm:whitespace-nowrap/,
    'Non-compact PageHeader h1 must wrap cleanly on narrow (<640px) phones instead of overflowing 320px viewports',
  );
});

test('W1-CLEAN-07: model.ts saveSection accepts, persists, diffs, and validates Wave 1 optional MoneySettings fields', async () => {
  const { defaults, saveSection } = await import('../frontend/hisabiq-ui/src/settings/model.ts');
  const base = defaults('tenant-clean-07');
  const updated = {
    ...base.sections.money,
    defaultBank: 'BNK-000101',
    defaultMobile: 'BNK-000202',
    enabledPaymentMethods: ['Cash', 'Bank', 'Mobile Banking'],
    defaultMfsFeePercent: 1.5,
    backdateDays: 14,
    requireCustomerForDue: true,
  };
  const saved = saveSection(base, 'mahmud', 'money', updated, base.revision, '2026-12-31T04:00:00.000Z');
  assert.equal(saved.ok, true);
  assert.equal(saved.state.revision, base.revision + 1);
  assert.equal(saved.state.sections.money.defaultBank, 'BNK-000101');
  assert.equal(saved.state.sections.money.defaultMobile, 'BNK-000202');
  assert.deepEqual(saved.state.sections.money.enabledPaymentMethods, ['Cash', 'Bank', 'Mobile Banking']);
  assert.equal(saved.state.sections.money.defaultMfsFeePercent, 1.5);
  assert.equal(saved.state.sections.money.backdateDays, 14);
  assert.equal(saved.state.sections.money.requireCustomerForDue, true);

  // Changing ONLY an optional Wave 1 field on an existing baseline must still bump revision
  const second = saveSection(
    saved.state,
    'mahmud',
    'money',
    { ...saved.state.sections.money, requireCustomerForDue: false },
    saved.state.revision,
    '2026-12-31T04:01:00.000Z',
  );
  assert.equal(second.ok, true);
  assert.equal(second.state.revision, saved.state.revision + 1);
  assert.equal(second.state.sections.money.requireCustomerForDue, false);

  // Invalid bounds rejected
  const badFee = saveSection(
    second.state,
    'mahmud',
    'money',
    { ...second.state.sections.money, defaultMfsFeePercent: 30 },
    second.state.revision,
    '2026-12-31T04:02:00.000Z',
  );
  assert.equal(badFee.ok, false);
  const badBackdate = saveSection(
    second.state,
    'mahmud',
    'money',
    { ...second.state.sections.money, backdateDays: -1 },
    second.state.revision,
    '2026-12-31T04:02:00.000Z',
  );
  assert.equal(badBackdate.ok, false);
});

test('W1-CLEAN-08: hydrateSherErpLiveStores & persistSherErpSettingsSection("money") round-trip Wave 1 fields and strip demo banks', async () => {
  const { createMemoryOfflineDb } = await import(
    '../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
  );
  const {
    hydrateSherErpLiveStores,
    getHydratedSherErpSettings,
    persistSherErpSettingsSection,
  } = await import('../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');

  const posted = [];
  const db = createMemoryOfflineDb();
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init.method || 'GET').toUpperCase();
    if (url === '/api/owner/settings' && method === 'GET') {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            settings: {
              'Shop Name': 'Clean QA Shop',
              'Default Bank Account': 'Dutch-Bangla Bank · 4582',
              defaultBankId: 'BNK-000101',
              defaultMobileId: 'BNK-000202',
              enabledPaymentMethods: JSON.stringify(['Cash', 'Bank']),
              defaultMfsFeePercent: '1.5',
              backdateDays: '12',
              requireCustomerForDue: 'true',
              'Require Cash Session': 'false',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url === '/api/owner/settings' && method === 'POST') {
      posted.push(JSON.parse(String(init.body || '{}')));
      return new Response(JSON.stringify({ success: true, data: { saved: true } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === '/api/owner/settings/invoice-design') {
      return new Response(JSON.stringify({ success: true, data: { settings: {} } }), { status: 200 });
    }
    if (url === '/api/owner/cash-session') {
      return new Response(JSON.stringify({ success: true, data: { session: null } }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
  };

  await hydrateSherErpLiveStores({
    shopId: '22222222-2222-4222-8222-222222222222',
    businessName: 'Clean QA Shop',
    displayName: 'Owner',
    fetchImpl,
    offlineDb: db,
    isOnline: () => true,
  });

  const hydrated = getHydratedSherErpSettings();
  assert.equal(hydrated?.defaultBankAccount, '', 'Demo Default Bank Account must be stripped on hydrate');
  assert.equal(hydrated?.defaultBankId, 'BNK-000101');
  assert.equal(hydrated?.defaultMobileId, 'BNK-000202');
  assert.deepEqual(hydrated?.enabledPaymentMethods, ['Cash', 'Bank']);
  assert.equal(hydrated?.defaultMfsFeePercent, 1.5);
  assert.equal(hydrated?.backdateDays, 12);
  assert.equal(hydrated?.requireCustomerForDue, true);

  persistSherErpSettingsSection('money', {
    defaultBank: 'BNK-000303',
    defaultMobile: 'BNK-000404',
    enabledPaymentMethods: ['Bank', 'Mobile Banking'],
    defaultMfsFeePercent: 1.75,
    backdateDays: 10,
    requireCustomerForDue: false,
    cashSession: true,
  });
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(posted.length, 1);
  assert.equal(posted[0].defaultBankId, 'BNK-000303');
  assert.equal(posted[0].defaultMobileId, 'BNK-000404');
  assert.deepEqual(posted[0].enabledPaymentMethods, ['Cash', 'Bank', 'Mobile Banking']);
  assert.equal(posted[0].defaultMfsFeePercent, 1.75);
  assert.equal(posted[0].backdateDays, 10);
  assert.equal(posted[0].requireCustomerForDue, false);
  assert.equal(posted[0]['Require Cash Session'], true);

  const afterSave = getHydratedSherErpSettings();
  assert.equal(afterSave?.defaultBankId, 'BNK-000303');
  assert.equal(afterSave?.defaultMobileId, 'BNK-000404');
  assert.equal(afterSave?.defaultMfsFeePercent, 1.75);
  assert.equal(afterSave?.backdateDays, 10);
  assert.equal(afterSave?.requireCustomerForDue, false);

  // Demo values must be stripped completely
  persistSherErpSettingsSection('money', {
    defaultBank: 'Dutch-Bangla Bank · 4582',
    defaultMobile: 'acc-bkash',
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(posted.length, 1, 'Demo-only bank/mobile save must not POST invalid demo IDs');
});
