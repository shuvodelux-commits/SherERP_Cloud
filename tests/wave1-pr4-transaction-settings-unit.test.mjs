/**
 * Wave 1 · Lane 4 (`W1-PR4-S01`..`W1-PR4-S10`):
 * Pure unit & route tests for live Transaction Settings, payment method toggles,
 * MFS fee percent auto-prefill, backdate limits, requireCustomerForDue,
 * Require Cash Session live sync, compact 2-click layout contract, D1 reload persistence,
 * Staff write block (403), and zero demo bank persistence in live mode.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import {
  CANONICAL_PAYMENT_METHODS,
  COMPACT_SETTINGS_LAYOUT,
  resolveLiveDefaultAccountId,
  sanitizeSettingsForLiveSave,
  normalizeEnabledPaymentMethods,
  isPaymentMethodEnabled,
  computeDefaultMfsFee,
  validateBackdateAccess,
  shouldRequireCustomerForDue,
  syncCashSessionRequirement,
} from '../frontend/hisabiq-ui/src/settings/transactionSettings.ts';
import { registerOwnerSettingsRoutes } from '../src/modules/m09-owner-settings-routes.ts';
import { openRealOwnerShopDb } from './fixtures/m03-owner-real-sqlite-harness.mjs';

test('W1-PR4-S01: Live defaultBankId/defaultMobileId accepts BNK- IDs only and falls back gracefully when deactivated or demo', () => {
  const accounts = [
    { id: 'BNK-0001', type: 'Bank', status: 'Active', name: 'DBBL Main' },
    { id: 'BNK-0002', type: 'Bank', status: 'Inactive', name: 'Old Bank' },
    { id: 'BNK-0003', type: 'MFS', status: 'Active', name: 'bKash Biz' },
    { id: 'BNK-0004', type: 'Mobile Banking', status: 'Inactive', name: 'Old Nagad' },
  ];

  // Active BNK- IDs preserved
  assert.equal(resolveLiveDefaultAccountId('BNK-0001', accounts, 'Bank'), 'BNK-0001');
  assert.equal(resolveLiveDefaultAccountId('BNK-0003', accounts, 'MFS'), 'BNK-0003');

  // Deactivated BNK- falls back to first active matching type
  assert.equal(resolveLiveDefaultAccountId('BNK-0002', accounts, 'Bank'), 'BNK-0001');
  assert.equal(resolveLiveDefaultAccountId('BNK-0004', accounts, 'MFS'), 'BNK-0003');

  // Demo label / acc-* rejected -> falls back to active BNK- (or '' if none)
  assert.equal(resolveLiveDefaultAccountId('Dutch-Bangla Bank · 4582', accounts, 'Bank'), 'BNK-0001');
  assert.equal(resolveLiveDefaultAccountId('acc-bkash', accounts, 'MFS'), 'BNK-0003');
  assert.equal(resolveLiveDefaultAccountId('Dutch-Bangla Bank · 4582', [], 'Bank'), '');
});

test('W1-PR4-S02: enabledPaymentMethods hides disabled methods across ERP pickers and Cash can never be disabled', () => {
  assert.deepEqual(CANONICAL_PAYMENT_METHODS, ['Cash', 'Bank', 'Mobile Banking', 'Card', 'Cheque']);

  // Attempting to omit Cash still forces Cash ON
  const normalized = normalizeEnabledPaymentMethods(['Bank', 'UnknownMethod']);
  assert.deepEqual(normalized, ['Cash', 'Bank']);
  assert.equal(isPaymentMethodEnabled(normalized, 'Cash'), true);
  assert.equal(isPaymentMethodEnabled(normalized, 'Bank'), true);
  assert.equal(isPaymentMethodEnabled(normalized, 'Card'), false);
  assert.equal(isPaymentMethodEnabled(normalized, 'Cheque'), false);
  assert.equal(isPaymentMethodEnabled(normalized, 'Mobile Banking'), false);

  // Empty array / null still keeps Cash enabled
  assert.deepEqual(normalizeEnabledPaymentMethods([]), ['Cash']);
  assert.deepEqual(normalizeEnabledPaymentMethods(null), ['Cash', 'Bank', 'Mobile Banking', 'Card', 'Cheque']);
});

test('W1-PR4-S03: defaultMfsFeePercent auto-prefills exact fee (1.85% on 10,000 -> 185), editable, bounds 0..25%', () => {
  const auto = computeDefaultMfsFee(10000, 1.85);
  assert.equal(auto.valid, true);
  assert.equal(auto.feeAmount, 185);
  assert.equal(auto.feePercent, 1.85);

  // Editable per-transfer override wins over auto-prefill
  const overridden = computeDefaultMfsFee(10000, 1.85, 120);
  assert.equal(overridden.valid, true);
  assert.equal(overridden.feeAmount, 120);
  assert.equal(overridden.isOverridden, true);

  // Fractional rounding to exact 2 decimals
  const frac = computeDefaultMfsFee(1000, 1.855);
  assert.equal(frac.valid, true);
  assert.equal(frac.feeAmount, 18.55);

  // Boundary enforcement 0..25%
  assert.equal(computeDefaultMfsFee(10000, 0).feeAmount, 0);
  assert.equal(computeDefaultMfsFee(10000, 25).feeAmount, 2500);
  assert.equal(computeDefaultMfsFee(10000, -0.5).valid, false);
  assert.equal(computeDefaultMfsFee(10000, 25.01).valid, false);
});

test('W1-PR4-S04: backdateDays blocks Staff past limit while allowing Owner override up to lockDate', () => {
  // Today 2026-12-30, backdateDays=7 -> Staff allowed >= 2026-12-23
  assert.equal(
    validateBackdateAccess({ targetDate: '2026-12-25', todayIso: '2026-12-30', backdateDays: 7, lockDate: '', isOwner: false }).allowed,
    true,
  );
  const staffBlocked = validateBackdateAccess({
    targetDate: '2026-12-20',
    todayIso: '2026-12-30',
    backdateDays: 7,
    lockDate: '',
    isOwner: false,
  });
  assert.equal(staffBlocked.allowed, false);
  assert.equal(staffBlocked.code, 'BACKDATE_LIMIT_EXCEEDED');

  // Owner allowed past backdateDays as long as > lockDate
  const ownerAllowed = validateBackdateAccess({
    targetDate: '2026-12-10',
    todayIso: '2026-12-30',
    backdateDays: 7,
    lockDate: '2026-12-01',
    isOwner: true,
  });
  assert.equal(ownerAllowed.allowed, true);
  assert.equal(ownerAllowed.requiresOverride, false);

  // Owner on/before lockDate requires override
  const ownerLocked = validateBackdateAccess({
    targetDate: '2026-11-30',
    todayIso: '2026-12-30',
    backdateDays: 7,
    lockDate: '2026-12-01',
    isOwner: true,
  });
  assert.equal(ownerLocked.allowed, false);
  assert.equal(ownerLocked.code, 'LOCK_DATE_OVERRIDE_REQUIRED');
  assert.equal(ownerLocked.requiresOverride, true);
});

test('W1-PR4-S05: requireCustomerForDue enforces customer selection when due > 0 and allows cash walk-in', () => {
  assert.equal(shouldRequireCustomerForDue({ requireCustomerForDue: true, dueAmount: 0, customerId: '' }), false);
  assert.equal(shouldRequireCustomerForDue({ requireCustomerForDue: true, dueAmount: 500, customerId: '' }), true);
  assert.equal(shouldRequireCustomerForDue({ requireCustomerForDue: true, dueAmount: 500, customerId: 'CUS-500001' }), false);
  assert.equal(shouldRequireCustomerForDue({ requireCustomerForDue: false, dueAmount: 500, customerId: '' }), false);
});

test('W1-PR4-S06: Require Cash Session live sync updates Settings, CashSessionContext, and D1 settings together', async () => {
  const persisted = new Map();
  let contextEnabled = true;

  const syncedOff = await syncCashSessionRequirement({
    settingValue: false,
    setContextEnabled: (v) => { contextEnabled = v; },
    persistSetting: async (key, val) => { persisted.set(key, val); },
  });
  assert.equal(syncedOff.requireCashSession, false);
  assert.equal(contextEnabled, false);
  assert.equal(persisted.get('Require Cash Session'), 'false');

  const syncedOn = await syncCashSessionRequirement({
    settingValue: true,
    setContextEnabled: (v) => { contextEnabled = v; },
    persistSetting: async (key, val) => { persisted.set(key, val); },
  });
  assert.equal(syncedOn.requireCashSession, true);
  assert.equal(contextEnabled, true);
  assert.equal(persisted.get('Require Cash Session'), 'true');
});

test('W1-PR4-S07: Compact 2-click layout separates Daily Essentials (all tiers) from Advanced Controls (Pro/Plus badges)', () => {
  assert.equal(COMPACT_SETTINGS_LAYOUT.maxClicksToEssential, 2);
  assert.deepEqual(
    COMPACT_SETTINGS_LAYOUT.dailyEssentials.map((i) => i.key),
    ['defaultBankId', 'defaultMobileId', 'enabledPaymentMethods', 'Require Cash Session', 'requireCustomerForDue'],
  );
  const advKeys = COMPACT_SETTINGS_LAYOUT.advancedControls.map((i) => i.key);
  assert.ok(advKeys.includes('defaultMfsFeePercent'));
  assert.ok(advKeys.includes('backdateDays'));
  assert.ok(advKeys.includes('lockDate'));
  assert.ok(COMPACT_SETTINGS_LAYOUT.advancedControls.every((i) => i.tierBadge === 'Pro' || i.tierBadge === 'Plus'));
  assert.ok(COMPACT_SETTINGS_LAYOUT.dailyEssentials.every((i) => i.tierBadge === null));

  const cardSrc = readFileSync(join(process.cwd(), 'frontend/hisabiq-ui/src/settings/TransactionSettingsCard.tsx'), 'utf8');
  assert.match(cardSrc, /Daily Essentials/);
  assert.match(cardSrc, /Advanced Controls/);
  assert.match(cardSrc, /PlanUpgradeModal/);
});

test('W1-PR4-S08 & S09: D1 reload persistence for Wave 1 transaction settings and non-owner Staff write block (403)', async () => {
  const shop = await openRealOwnerShopDb();
  try {
    const app = new Hono();
    let currentCtx = { scope: shop.scope, token: shop.token, ownerSubject: shop.ownerSubject, isStaff: false };
    registerOwnerSettingsRoutes(app, {
      protectLogin: async (_c, next) => next(),
      limitBody: async (_c, next) => next(),
      limitLogoBody: async (_c, next) => next(),
      currentOwnerContext: async () => currentCtx,
    });
    const env = { OWNER_SETTINGS_ENABLED: 'true', OWNER_WRITE_GRANTS_ENABLED: 'true' };

    // 1. Owner persists Wave 1 transaction settings to real D1 `settings` table
    const saveRes = await app.request(
      'http://localhost/api/owner/settings',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultBankId: 'BNK-000101',
          defaultMobileId: 'BNK-000202',
          enabledPaymentMethods: ['Cash', 'Bank', 'Mobile Banking'],
          defaultMfsFeePercent: 1.85,
          backdateDays: 14,
          requireCustomerForDue: true,
          'Require Cash Session': 'false',
        }),
      },
      env,
    );
    assert.equal(saveRes.status, 200);

    // 2. Reload via GET /api/owner/settings verifies exact D1 persistence
    const reloadRes = await app.request('http://localhost/api/owner/settings', { method: 'GET' }, env);
    assert.equal(reloadRes.status, 200);
    const reloadJson = await reloadRes.json();
    assert.equal(reloadJson.data.settings.defaultBankId, 'BNK-000101');
    assert.equal(reloadJson.data.settings.defaultMobileId, 'BNK-000202');
    assert.equal(reloadJson.data.settings.defaultMfsFeePercent, '1.85');
    assert.equal(reloadJson.data.settings.backdateDays, '14');
    assert.equal(reloadJson.data.settings.requireCustomerForDue, 'true');
    assert.equal(reloadJson.data.settings['Require Cash Session'], 'false');

    // 3. Rejects disabling Cash (400) and invalid fee percent > 25 (400)
    const badCash = await app.request(
      'http://localhost/api/owner/settings',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabledPaymentMethods: ['Bank'] }),
      },
      env,
    );
    assert.equal(badCash.status, 400);

    const badFee = await app.request(
      'http://localhost/api/owner/settings',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaultMfsFeePercent: 30 }),
      },
      env,
    );
    assert.equal(badFee.status, 400);

    // 4. Non-owner Staff write MUST fail closed with 403 OWNER_ONLY
    currentCtx = { ...currentCtx, isStaff: true };
    const staffSave = await app.request(
      'http://localhost/api/owner/settings',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backdateDays: 365 }),
      },
      env,
    );
    assert.equal(staffSave.status, 403);
    const staffJson = await staffSave.json();
    assert.equal(staffJson.code, 'OWNER_ONLY');
  } finally {
    shop.sqlite.close();
  }
});

test('W1-PR4-S10: Zero demo bank persistence in live mode (strips preview bank labels and acc-* IDs)', () => {
  const sanitized = sanitizeSettingsForLiveSave(
    {
      defaultBank: 'Dutch-Bangla Bank · 4582',
      defaultMobile: 'bKash Business · 01711•••412',
      defaultBankId: 'acc-dbl',
      defaultMobileId: 'BNK-000202',
      'Default Bank Account': 'Dutch-Bangla Bank · 4582',
      'Require Cash Session': 'true',
    },
    'shererp',
  );
  assert.equal(sanitized.defaultBank, undefined);
  assert.equal(sanitized.defaultMobile, undefined);
  assert.equal(sanitized.defaultBankId, undefined);
  assert.equal(sanitized['Default Bank Account'], undefined);
  assert.equal(sanitized.defaultMobileId, 'BNK-000202');
  assert.equal(sanitized['Require Cash Session'], 'true');

  // Demo mode stays untouched
  const demo = sanitizeSettingsForLiveSave({ defaultBank: 'Dutch-Bangla Bank · 4582' }, 'preview');
  assert.equal(demo.defaultBank, 'Dutch-Bangla Bank · 4582');
});
