import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !/\.[a-z0-9]+$/i.test(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const base = resolve(dirname(fileURLToPath(context.parentURL)), specifier);
      for (const ext of ['.ts', '.tsx', '.js', '.mjs']) {
        const candidate = `${base}${ext}`;
        if (existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

function createMemoryStorage(initial = []) {
  const map = new Map(initial);
  return {
    get length() { return map.size; },
    key(index) { return Array.from(map.keys())[index] ?? null; },
    getItem(k) { return map.get(k) ?? null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    _map: map,
  };
}

test('Multi-category demo presets provide 6 rich, realistic Bangladeshi running-shop datasets', async () => {
  const {
    DEMO_SHOP_CATEGORIES,
    getDemoShopPreset,
    resolveDemoCategoryId,
  } = await import('../frontend/hisabiq-ui/src/data/demoShopPresets.ts');

  assert.equal(DEMO_SHOP_CATEGORIES.length, 6);
  const ids = DEMO_SHOP_CATEGORIES.map((c) => c.id);
  assert.deepEqual(ids, ['hardware', 'pharmacy', 'fabric', 'tiles', 'electronics', 'grocery']);

  // Alias / query resolution
  assert.equal(resolveDemoCategoryId('fabric'), 'fabric');
  assert.equal(resolveDemoCategoryId('Fabric & Cloth Shop'), 'fabric');
  assert.equal(resolveDemoCategoryId('medicine'), 'pharmacy');
  assert.equal(resolveDemoCategoryId('Pharmacy & Medicine'), 'pharmacy');
  assert.equal(resolveDemoCategoryId('tiles'), 'tiles');
  assert.equal(resolveDemoCategoryId('unknown-category'), 'hardware');

  // Pharmacy: expiry & FEFO enabled on products + expiryDate lots
  const pharmacy = getDemoShopPreset('pharmacy');
  assert.equal(pharmacy.settingsDefaults.expiry, true);
  assert.equal(pharmacy.settingsDefaults.allocation, 'FEFO');
  assert.equal(pharmacy.settingsDefaults.expiryDays, 90);
  assert.ok(pharmacy.products.some((p) => /Napa|Seclo|Monas/i.test(p.name) && p.expiry?.enabled));
  assert.ok(pharmacy.lots.some((l) => Boolean(l.expiryDate && l.batchNumber)));

  // Fabric: Gira base unit + Gaj (16 Gira) multi-unit
  const fabric = getDemoShopPreset('fabric');
  assert.equal(fabric.settingsDefaults.defaultUnit, 'Gira');
  assert.ok(
    fabric.products.some(
      (p) => p.unit === 'Gira' && p.altUnit?.unit === 'Gaj' && p.altUnit.factor === 16,
    ),
  );

  // Tiles: Tile / Sqft calculator enabled with projected tileStock
  const tiles = getDemoShopPreset('tiles');
  const tileProduct = tiles.products.find((p) => p.tileSpec?.enabled);
  assert.ok(tileProduct, 'Expected at least one Tiles product with tileSpec.enabled');
  assert.ok(tileProduct.tileStock && Number(tileProduct.tileStock.displaySqft) > 0);

  // Electronics: Serial tracking & 12-month warranty
  const electronics = getDemoShopPreset('electronics');
  assert.equal(electronics.settingsDefaults.warranty, true);
  assert.equal(electronics.settingsDefaults.serial, 'Optional');
  assert.ok(electronics.products.some((p) => p.warranty?.enabled && p.serialTracking !== 'Off'));

  // Grocery: Kg unit + FEFO + expiry ON
  const grocery = getDemoShopPreset('grocery');
  assert.equal(grocery.settingsDefaults.defaultUnit, 'Kg');
  assert.equal(grocery.settingsDefaults.expiry, true);
  assert.equal(grocery.settingsDefaults.allocation, 'FEFO');

  // Every preset looks like a rich, active running shop across all ERP modules
  for (const cat of DEMO_SHOP_CATEGORIES) {
    const preset = getDemoShopPreset(cat.id);
    assert.ok(preset.products.length >= 12, `${cat.id} must include >= 12 products`);
    assert.ok(preset.lots.length >= 14, `${cat.id} must include >= 14 stock lots`);
    assert.ok(preset.movements.length >= 24, `${cat.id} must include >= 24 stock movements`);
    assert.ok(preset.parties.length >= 10, `${cat.id} must include >= 10 multi-role parties`);
    assert.ok(preset.ledgerEntries.length >= 15, `${cat.id} must include >= 15 party ledger entries`);
    assert.ok(preset.sales.length >= 12, `${cat.id} must include >= 12 sales invoices`);
    assert.ok(preset.salesReturns.length >= 2, `${cat.id} must include >= 2 sales returns`);
    assert.ok(preset.customerCredits.length >= 2, `${cat.id} must include >= 2 customer credits`);
    assert.ok(preset.quotations.length >= 3, `${cat.id} must include >= 3 quotations`);
    assert.ok(preset.purchases.length >= 5, `${cat.id} must include >= 5 purchases`);
    assert.ok(preset.expenses.length >= 8, `${cat.id} must include >= 8 expenses`);
    assert.ok(preset.financeAccounts.length >= 5, `${cat.id} must include >= 5 finance accounts`);
    assert.ok(preset.financeTransactions.length >= 4, `${cat.id} must include >= 4 finance/loan entries`);
    assert.ok(preset.cheques.length >= 2, `${cat.id} must include >= 2 cheques`);
    assert.ok(preset.notifications.length >= 4, `${cat.id} must include >= 4 operational alerts`);
    assert.ok(
      preset.products.some((p) => p.stock <= p.minStock),
      `${cat.id} should include at least 1 low-stock product for dashboard alerts`,
    );
  }
});

test('Demo sandbox registration, 15-day trial URL builder, value moments, and backup nudge work safely', async () => {
  const {
    DEMO_PROFILE_CHANGED_EVENT,
    DEMO_PROFILE_STORAGE_KEY,
    DEMO_VALUE_STEPS,
    readDemoShopProfile,
    saveDemoShopProfile,
    resolveDemoCategoryFromSearch,
    buildDemoTrialSignupUrl,
    recordDemoAction,
    markDemoStepDone,
    dismissDemoBackupNudge,
    shouldShowBackupNudge,
  } = await import('../frontend/hisabiq-ui/src/utils/demoSandbox.ts');

  assert.equal(DEMO_PROFILE_STORAGE_KEY, 'hisabiq-demo-profile-v1');
  assert.equal(DEMO_PROFILE_CHANGED_EVENT, 'hisabiq:demo-profile-changed');
  assert.equal(DEMO_VALUE_STEPS.length, 3);

  assert.equal(resolveDemoCategoryFromSearch('?demo=fabric'), 'fabric');
  assert.equal(resolveDemoCategoryFromSearch('?category=pharmacy'), 'pharmacy');
  assert.equal(resolveDemoCategoryFromSearch('?demo=invalid'), null);
  assert.equal(resolveDemoCategoryFromSearch(''), null);

  const storage = createMemoryStorage();
  assert.equal(readDemoShopProfile(storage), null);

  const saved = saveDemoShopProfile(
    {
      category: 'fabric',
      shopName: 'Jamuna Cloth House',
      ownerName: 'Rahim',
    },
    storage,
  );
  assert.equal(saved.category, 'fabric');
  assert.equal(saved.shopName, 'Jamuna Cloth House');
  assert.equal(saved.ownerName, 'Rahim');
  assert.equal(readDemoShopProfile(storage)?.shopName, 'Jamuna Cloth House');

  // 15-day trial signup URL pre-fills trial, shop, category, and source safely
  const trialUrl = buildDemoTrialSignupUrl({
    baseUrl: 'https://pos.myhisabiq.com/signup',
    shopName: 'Jamuna Cloth House',
    categoryLabel: 'Fabric & Cloth Shop',
    trialDays: 15,
  });
  const parsed = new URL(trialUrl);
  assert.equal(parsed.origin + parsed.pathname, 'https://pos.myhisabiq.com/signup');
  assert.equal(parsed.searchParams.get('trial'), '15d');
  assert.equal(parsed.searchParams.get('shop'), 'Jamuna Cloth House');
  assert.equal(parsed.searchParams.get('category'), 'Fabric & Cloth Shop');
  assert.equal(parsed.searchParams.get('source'), 'interactive-demo');

  // Unsafe base URL falls back to safe default
  const safeFallback = buildDemoTrialSignupUrl({
    baseUrl: 'javascript:alert(1)',
    shopName: 'Test',
    categoryLabel: 'Pharmacy & Medicine',
  });
  assert.ok(safeFallback.startsWith('https://pos.myhisabiq.com/signup?'));

  // Backup nudge triggers after 3 actions, only once until dismissed
  assert.equal(shouldShowBackupNudge(readDemoShopProfile(storage)), false);
  recordDemoAction(storage);
  recordDemoAction(storage);
  assert.equal(shouldShowBackupNudge(readDemoShopProfile(storage)), false);
  recordDemoAction(storage);
  assert.equal(shouldShowBackupNudge(readDemoShopProfile(storage)), true);
  markDemoStepDone('pos-sale', storage);
  assert.ok(readDemoShopProfile(storage)?.completedSteps.includes('pos-sale'));
  dismissDemoBackupNudge(storage);
  assert.equal(shouldShowBackupNudge(readDemoShopProfile(storage)), false);
});

test('applyDemoShopPreset hydrates all rich running-shop stores and writes valid TenantSettings with demo watermark', async () => {
  const { applyDemoShopPreset } = await import('../frontend/hisabiq-ui/src/utils/applyDemoShopPreset.ts');
  const { getProductImportPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/productImportPreviewStore.ts');
  const { getPartyPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/partyPreviewStore.ts');
  const { getSalesPreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/salesPreviewStore.ts');
  const { getQuoteSnapshot } = await import('../frontend/hisabiq-ui/src/quotations/quotePreviewStore.ts');
  const { getFinancePreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/financePreviewStore.ts');
  const { availablePurchases } = await import('../frontend/hisabiq-ui/src/data/erpDemoStore.ts');
  const { getExpensePreviewSnapshot } = await import('../frontend/hisabiq-ui/src/data/expensePreviewStore.ts');
  const { currentBusinessId, parseSettings, settingsKey } = await import('../frontend/hisabiq-ui/src/settings/model.ts');

  const storage = createMemoryStorage();

  // Apply Pharmacy with custom shop name
  const applied = applyDemoShopPreset(
    {
      category: 'pharmacy',
      shopName: 'Al-Madina Pharmacy',
      ownerName: 'Dr. Kamal',
    },
    storage,
  );
  assert.equal(applied.category, 'pharmacy');

  const prodSnap = getProductImportPreviewSnapshot();
  assert.ok(prodSnap.products.length >= 12);
  assert.ok(prodSnap.movements.length >= 24);
  assert.ok(prodSnap.products.some((p) => /Napa/i.test(p.name)));
  assert.ok(!prodSnap.products.some((p) => /PVC Pipe/i.test(p.name)));
  assert.ok(getPartyPreviewSnapshot().parties.length >= 10);
  assert.ok(getSalesPreviewSnapshot().invoices.length >= 12);
  assert.ok(getSalesPreviewSnapshot().returns.length >= 2);
  assert.ok(getSalesPreviewSnapshot().credits.length >= 2);
  assert.ok(getQuoteSnapshot().quotes.length >= 3);
  assert.ok(getFinancePreviewSnapshot().accounts.length >= 5);
  assert.ok(getFinancePreviewSnapshot().transactions.length >= 4);
  assert.ok(availablePurchases().length >= 5);
  assert.ok(getExpensePreviewSnapshot().expenses.length >= 8);

  // Saved settings pass parseSettings with recovered: false and reflect custom shop name + watermark
  const rawSettings = storage.getItem(settingsKey(currentBusinessId));
  assert.ok(rawSettings, 'Expected demo preset to persist valid TenantSettings');
  const parsed = parseSettings(rawSettings, currentBusinessId);
  assert.equal(parsed.recovered, false, 'Persisted demo settings must pass strict model validation');
  assert.equal(parsed.state.sections.business.name, 'Al-Madina Pharmacy');
  assert.equal(parsed.state.sections.products.expiry, true);
  assert.equal(parsed.state.sections.products.allocation, 'FEFO');
  assert.match(parsed.state.sections.invoices.footer, /15-Day Free Trial|DEMO PREVIEW/i);

  // Switch to Fabric (unlocked test storage) and verify products swap cleanly
  applyDemoShopPreset({ category: 'fabric', shopName: 'Padma Cloth Corner' }, storage);
  const fabricSnap = getProductImportPreviewSnapshot();
  assert.ok(fabricSnap.products.length >= 12);
  assert.ok(fabricSnap.products.some((p) => /Cotton Poplin/i.test(p.name) && p.unit === 'Gira'));
  assert.ok(!fabricSnap.products.some((p) => /Napa/i.test(p.name)));
  const parsedFabric = parseSettings(storage.getItem(settingsKey(currentBusinessId)), currentBusinessId);
  assert.equal(parsedFabric.recovered, false);
  assert.equal(parsedFabric.state.sections.business.name, 'Padma Cloth Corner');
  assert.equal(parsedFabric.state.sections.products.defaultUnit, 'Gira');
});

test('Multi-demo UI wiring: DemoTrialModal, DemoModeBanner & App.tsx stay isolated to preview mode', () => {
  const appSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/App.tsx', import.meta.url),
    'utf8',
  );
  const bannerSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/DemoModeBanner.tsx', import.meta.url),
    'utf8',
  );
  const trialModalSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/layout/DemoTrialModal.tsx', import.meta.url),
    'utf8',
  );

  // App.tsx keeps preview-only gating & remounts cleanly on demo switch
  assert.match(appSrc, /integrationMode === 'preview' && <DemoModeBanner \/>/);
  assert.match(appSrc, /applyDemoShopPreset/);
  assert.match(appSrc, /DEMO_PROFILE_CHANGED_EVENT/);

  // Banner wires locked category badge, 15-day trial modal, sign out, and backup nudge
  assert.match(bannerSrc, /DemoTrialModal/);
  assert.match(bannerSrc, /15-Day Free Trial/);
  assert.match(bannerSrc, /data-demo-banner/);
  assert.match(bannerSrc, /data-demo-locked-category/);
  assert.match(bannerSrc, /data-print-hide/);

  // Trial modal presents 15-day free trial, BDT pricing, and pre-filled trial CTA
  assert.match(trialModalSrc, /15-Day Free Trial/);
  assert.match(trialModalSrc, /১৫ দিনের ফ্রি ট্রায়াল/);
  assert.match(trialModalSrc, /buildDemoTrialSignupUrl/);
  assert.match(trialModalSrc, /Request 15-Day Free Trial/);
});
