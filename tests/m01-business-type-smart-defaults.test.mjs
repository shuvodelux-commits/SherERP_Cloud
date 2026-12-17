import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createRealD1Adapter } from './fixtures/m03-owner-real-sqlite-harness.mjs';
import { loadShopBootstrapSql } from '../scripts/build-admin-control-deploy.mjs';

test('Business-type presets: covers Fabric & Cloth Shop, Pharmacy & Medicine, Tiles & Ceramics, Electronics & all 15 BD categories', async () => {
  const {
    BD_BUSINESS_CATEGORIES,
    DEFAULT_BUSINESS_CATEGORY,
    getBusinessTypePreset,
    buildInitialBusinessProfileV1,
    normalizeHisabiqBusinessProfileV1,
  } = await import('../src/modules/business-type-presets.js');

  assert.ok(BD_BUSINESS_CATEGORIES.includes('Fabric & Cloth Shop'));
  assert.ok(BD_BUSINESS_CATEGORIES.includes('Pharmacy & Medicine'));
  assert.ok(BD_BUSINESS_CATEGORIES.includes('Tiles & Ceramics'));
  assert.ok(BD_BUSINESS_CATEGORIES.includes('Hardware & Sanitary'));
  assert.ok(BD_BUSINESS_CATEGORIES.includes('Electronics & Mobile'));
  assert.equal(BD_BUSINESS_CATEGORIES.length, 15);
  assert.equal(DEFAULT_BUSINESS_CATEGORY, 'Other');

  // Fabric shop defaults: Gira unit, expiry off
  const fabric = getBusinessTypePreset('Fabric & Cloth Shop');
  assert.equal(fabric.products.defaultUnit, 'Gira');
  assert.equal(fabric.products.expiry, false);
  assert.equal(fabric.products.allocation, 'FIFO');

  // Pharmacy defaults: Strip unit, expiry ON (90d), FEFO
  const pharma = getBusinessTypePreset('Pharmacy & Medicine');
  assert.equal(pharma.products.defaultUnit, 'Strip');
  assert.equal(pharma.products.expiry, true);
  assert.equal(pharma.products.expiryDays, 90);
  assert.equal(pharma.products.allocation, 'FEFO');

  // Tiles defaults: Pcs unit, tileByDefault ON
  const tiles = getBusinessTypePreset('Tiles & Ceramics');
  assert.equal(tiles.products.defaultUnit, 'Pcs');
  assert.equal(tiles.products.tileByDefault, true);

  // Electronics defaults: Pcs, serial Optional, warranty ON
  const elec = getBusinessTypePreset('Electronics & Mobile');
  assert.equal(elec.products.serial, 'Optional');
  assert.equal(elec.products.warranty, true);

  // Normalizer validates and rejects bad category/unit
  const seed = buildInitialBusinessProfileV1('Pharmacy & Medicine');
  const valid = normalizeHisabiqBusinessProfileV1(seed);
  assert.equal(valid.ok, true);
  assert.equal(valid.value.businessCategory, 'Pharmacy & Medicine');
  assert.equal(valid.value.products.expiry, true);

  const bad = normalizeHisabiqBusinessProfileV1({ businessCategory: 'Invalid Category', products: {} });
  assert.equal(bad.ok, false);
});

test('Pool shop bootstrap auto-seeds Shop Name and HisabIQ Business Profile v1 for newly approved shop', async () => {
  const { bootstrapPoolShopDatabase } = await import('../src/provisioning/shop-pool-bootstrap.js');
  const { BUSINESS_PROFILE_V1_KEY } = await import('../src/db/m03-owner-settings.js');
  const sql = await loadShopBootstrapSql();

  const sqlite = new DatabaseSync(':memory:');
  const shopDb = createRealD1Adapter(sqlite);
  const shopId = '11111111-2222-4333-8444-555555555555';
  const databaseId = '22222222-3333-4444-8555-666666666666';
  const databaseMarker = '33333333-4444-4555-8666-777777777777';

  const res = await bootstrapPoolShopDatabase({
    shopDb,
    shopId,
    databaseId,
    databaseMarker,
    identitySql: sql.identitySql,
    schemaSql: sql.schemaSql,
    upgradeSql: sql.upgradeSql,
    businessName: 'Dhaka Cloth Emporium',
    businessCategory: 'Fabric & Cloth Shop',
  });
  assert.equal(res.status, 'bootstrapped');

  const rows = sqlite.prepare('SELECT key, value FROM settings').all();
  const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
  assert.equal(map['Shop Name'], 'Dhaka Cloth Emporium');
  assert.ok(map[BUSINESS_PROFILE_V1_KEY], 'Expected HisabIQ Business Profile v1 to be seeded');
  const profile = JSON.parse(map[BUSINESS_PROFILE_V1_KEY]);
  assert.equal(profile.businessCategory, 'Fabric & Cloth Shop');
  assert.equal(profile.products.defaultUnit, 'Gira');
  assert.equal(profile.products.expiry, false);
});

test('Frontend businessProfiles & initialProductDraft apply category-specific defaults & bilingual placeholders', async () => {
  const {
    BUSINESS_CATEGORIES,
    getBusinessProfilePreset,
    applyBusinessProfileToProducts,
  } = await import('../frontend/hisabiq-ui/src/settings/businessProfiles.ts');
  const { initialProductDraft } = await import('../frontend/hisabiq-ui/src/utils/productFormInitial.ts');
  const { defaults } = await import('../frontend/hisabiq-ui/src/settings/model.ts');

  assert.ok(BUSINESS_CATEGORIES.includes('Fabric & Cloth Shop'));
  assert.equal(defaults().sections.products.defaultUnit, 'Pcs');

  const fabricPreset = getBusinessProfilePreset('Fabric & Cloth Shop');
  assert.equal(fabricPreset.products.defaultUnit, 'Gira');
  assert.match(fabricPreset.placeholders.productNameEn, /Cotton|Poplin|Fabric|Cloth/i);
  assert.match(fabricPreset.placeholders.productNameBn, /কটন|পপলিন|কাপড়/);

  const pharmaPreset = getBusinessProfilePreset('Pharmacy & Medicine');
  assert.equal(pharmaPreset.products.defaultUnit, 'Strip');
  assert.equal(pharmaPreset.products.expiry, true);
  assert.equal(pharmaPreset.products.allocation, 'FEFO');
  assert.match(pharmaPreset.placeholders.productNameEn, /Napa|Tablet|Paracetamol/i);

  const pharmaProducts = applyBusinessProfileToProducts(defaults().sections.products, 'Pharmacy & Medicine');
  const pharmaDraft = initialProductDraft(pharmaProducts);
  assert.equal(pharmaDraft.unit, 'Strip');
  assert.equal(pharmaDraft.expiryEnabled, true);
  assert.equal(pharmaDraft.allocationMethod, 'FEFO');
  assert.equal(pharmaDraft.expiryWarningDays, '90');

  const tilesProducts = applyBusinessProfileToProducts(defaults().sections.products, 'Tiles & Ceramics');
  const tilesDraft = initialProductDraft(tilesProducts);
  assert.equal(tilesDraft.unit, 'Pcs');
  assert.equal(tilesDraft.tileEnabled, true);

  // Verify ProductDetailsSection uses dynamic business profile placeholders instead of hardcoded LED Bulb
  const detailsSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/components/products/form/ProductDetailsSection.tsx', import.meta.url),
    'utf8',
  );
  assert.match(detailsSrc, /getBusinessProfilePreset/);
  assert.doesNotMatch(detailsSrc, /e\.g\. LED Bulb 12W/);
  assert.doesNotMatch(detailsSrc, /যেমন এলইডি বাল্ব ১২ ওয়াট/);

  // Verify Settings page exposes businessCategory and non-destructive Apply business defaults action
  const settingsPageSrc = readFileSync(
    new URL('../frontend/hisabiq-ui/src/settings/TenantSettingsPage.tsx', import.meta.url),
    'utf8',
  );
  assert.match(settingsPageSrc, /businessCategory/);
  assert.match(settingsPageSrc, /applyBusinessProfileToProducts/);

  // Verify backend route /api/owner/settings/business-profile is mounted
  const routesSrc = readFileSync(
    new URL('../src/modules/m09-owner-settings-routes.js', import.meta.url),
    'utf8',
  );
  assert.match(routesSrc, /\/api\/owner\/settings\/business-profile/);
});
