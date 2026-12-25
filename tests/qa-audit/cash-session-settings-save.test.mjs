/**
 * Regression suite for Dec 19 Cash Session settings save white-screen & persistence bug.
 *
 * Root causes verified:
 * 1. `CashSessionDialog.tsx` called `history.some(...)` without destructuring `history`
 *    from `useCashSession()`, silently referencing `window.history` and throwing
 *    `TypeError: history.some is not a function` outside `<PageBoundary>` the moment
 *    "Use cash sessions" was turned ON and saved (causing a full white screen).
 * 2. `persistSherErpSettingsSection('money', value)` unconditionally sent the preview
 *    fixture `defaultBank: 'Dutch-Bangla Bank · 4582'` as `'Default Bank Account'`,
 *    which `updateOwnerSettings` (`planSettingsUpdate(payload, [])`) rejected with
 *    HTTP 400 (`Selected default bank account no longer exists.`), preventing
 *    `'Require Cash Session'` from persisting to D1.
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

const { createMemoryOfflineDb } = await import(
  '../../frontend/hisabiq-ui/src/integration/shererp-offline-db.ts'
);
const {
  getHydratedSherErpSettings,
  hydrateSherErpLiveStores,
  persistSherErpSettingsSection,
  subscribeSherErpSettings,
} = await import('../../frontend/hisabiq-ui/src/integration/shererp-live-store.ts');
const { defaults, saveSection } = await import(
  '../../frontend/hisabiq-ui/src/settings/model.ts'
);
const { planSettingsUpdate } = await import(
  '../../src/modules/settings-update-preflight.ts'
);

test('CASH-SETTINGS-01: CashSessionDialog destructures history from useCashSession() instead of referencing global window.history', () => {
  const src = readFileSync(
    new URL('../../frontend/hisabiq-ui/src/components/layout/CashSessionDialog.tsx', import.meta.url),
    'utf8',
  );
  const destructureMatch = src.match(/const\s*\{([^}]+)\}\s*=\s*useCashSession\(\)/);
  assert.ok(destructureMatch, 'CashSessionDialog must destructure useCashSession()');
  const bindings = destructureMatch[1]
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  assert.ok(
    bindings.some((binding) => binding === 'history' || /^history\s*:/.test(binding)),
    `CashSessionDialog must destructure \`history\` from useCashSession() so \`history.some(...)\` does not resolve to window.history (got: ${bindings.join(', ')})`,
  );
  assert.match(src, /\bhistory\.some\(/, 'CashSessionDialog still checks same-day closed sessions via history.some(...)');
});

test('CASH-SETTINGS-02: persistSherErpSettingsSection("money") toggles Require Cash Session ON/OFF without sending invalid preview Default Bank Account fixture', async () => {
  const db = createMemoryOfflineDb();
  const postedPayloads = [];
  let rejectNextPost = false;

  const fetchImpl = async (input, init) => {
    const url = typeof input === 'string' ? input : String(input);
    const method = (init?.method || 'GET').toUpperCase();
    if (url === '/api/owner/settings' && method === 'GET') {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            settings: {
              'Shop Name': 'Test Cash Shop',
              'Phone 1': '01700-000000',
              Address: 'Dhaka',
            },
          },
        }),
        { status: 200 },
      );
    }
    if (url === '/api/owner/settings' && method === 'POST') {
      const payload = JSON.parse(String(init?.body || '{}'));
      postedPayloads.push(payload);
      if (rejectNextPost) {
        rejectNextPost = false;
        return new Response(JSON.stringify({ success: false, message: 'Server rejected' }), { status: 500 });
      }
      // Validate with the real server preflight (`updateOwnerSettings` calls `planSettingsUpdate(payload, [])`)
      const plan = planSettingsUpdate(payload, []);
      if (!plan.success) {
        return new Response(JSON.stringify({ success: false, message: plan.message }), { status: 400 });
      }
      return new Response(JSON.stringify({ success: true, data: { saved: true } }), { status: 200 });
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
    shopId: '11111111-1111-4111-8111-111111111111',
    businessName: 'Test Cash Shop',
    displayName: 'Owner',
    fetchImpl,
    offlineDb: db,
    isOnline: () => true,
  });

  // Initial state: Require Cash Session defaults to false when absent in D1 settings
  assert.equal(getHydratedSherErpSettings()?.requireCashSession, false);

  const notifications = [];
  const unsubscribe = subscribeSherErpSettings((live) => {
    notifications.push(live?.requireCashSession);
  });

  try {
    // Simulate Settings -> Money & accounts save (draft starts from defaults() with fixture defaultBank)
    const baseSettings = defaults('11111111-1111-4111-8111-111111111111');
    baseSettings.sections.money.cashSession = false;
    const nextMoney = { ...baseSettings.sections.money, cashSession: true };
    const saved = saveSection(
      baseSettings,
      'mahmud',
      'money',
      nextMoney,
      baseSettings.revision,
      '2026-12-25T11:00:00.000Z',
    );
    assert.equal(saved.ok, true);

    persistSherErpSettingsSection('money', nextMoney);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(postedPayloads.length, 1);
    assert.equal(postedPayloads[0]['Require Cash Session'], true);
    assert.equal(
      Object.hasOwn(postedPayloads[0], 'Default Bank Account'),
      false,
      'Must NOT send preview fixture Default Bank Account when toggling Use cash sessions',
    );
    assert.equal(
      planSettingsUpdate(postedPayloads[0], []).success,
      true,
      'Payload sent to /api/owner/settings must pass server planSettingsUpdate(payload, [])',
    );
    assert.equal(getHydratedSherErpSettings()?.requireCashSession, true);
    assert.equal(notifications.at(-1), true);

    // Toggle back OFF and save again
    const offMoney = { ...nextMoney, cashSession: false };
    persistSherErpSettingsSection('money', offMoney);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(postedPayloads.length, 2);
    assert.equal(postedPayloads[1]['Require Cash Session'], false);
    assert.equal(Object.hasOwn(postedPayloads[1], 'Default Bank Account'), false);
    assert.equal(planSettingsUpdate(postedPayloads[1], []).success, true);
    assert.equal(getHydratedSherErpSettings()?.requireCashSession, false);

    // Rollback on server error
    rejectNextPost = true;
    persistSherErpSettingsSection('money', { ...offMoney, cashSession: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(
      getHydratedSherErpSettings()?.requireCashSession,
      false,
      'Failed /api/owner/settings write must roll back hydrated requireCashSession state',
    );
  } finally {
    unsubscribe();
  }
});
