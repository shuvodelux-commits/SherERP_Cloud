/**
 * Shared Bangladeshi Business-Type Smart Defaults for HisabIQ ERP.
 *
 * Used by:
 * - Public signup category validation (`src/auth/platform-signup-requests.js`)
 * - New Shop D1 pool bootstrap seeding (`src/provisioning/shop-pool-bootstrap.js`)
 * - Owner Settings persistence (`src/db/m03-owner-settings.js`, `POST /api/owner/settings/business-profile`)
 */

export const BUSINESS_PROFILE_V1_KEY = 'HisabIQ Business Profile v1';
export const DEFAULT_BUSINESS_CATEGORY = 'Other';

export const BD_BUSINESS_CATEGORIES = Object.freeze([
  'Hardware & Sanitary',
  'Electronics & Mobile',
  'Fabric & Cloth Shop',
  'Garments & Fashion',
  'Grocery / Super Shop',
  'Pharmacy & Medicine',
  'Tiles & Ceramics',
  'Cosmetics & Stationery',
  'Computer & IT',
  'Furniture & Timber',
  'Auto Parts & Workshop',
  'Restaurant / Bakery & Sweets',
  'Agro & Feed',
  'Wholesale / Trading',
  'Other',
]);

export const ALLOWED_DEFAULT_UNITS = Object.freeze([
  'Pcs', 'Gira', 'Gaj', 'Meter', 'Strip', 'Box', 'Kg', 'Ft', 'Sqft',
  'Bag', 'Coil', 'Pair', 'Dozen', 'Pack', 'L',
]);

const CATEGORY_SET = new Set(BD_BUSINESS_CATEGORIES);
const UNIT_SET = new Set(ALLOWED_DEFAULT_UNITS);
const ALLOCATION_SET = new Set(['FIFO', 'FEFO']);
const SERIAL_SET = new Set(['Off', 'Optional', 'Required']);

const PRESET_MAP = Object.freeze({
  'Hardware & Sanitary': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Electronics & Mobile': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Optional',
      warranty: true,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Fabric & Cloth Shop': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Gira',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Garments & Fashion': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Grocery / Super Shop': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Kg',
      allocation: 'FEFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: true,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Pharmacy & Medicine': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Strip',
      allocation: 'FEFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: true,
      expiryDays: 90,
      tileByDefault: false,
    }),
  }),
  'Tiles & Ceramics': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: true,
    }),
  }),
  'Cosmetics & Stationery': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FEFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: true,
      expiryDays: 60,
      tileByDefault: false,
    }),
  }),
  'Computer & IT': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Required',
      warranty: true,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Furniture & Timber': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: true,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Auto Parts & Workshop': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Optional',
      warranty: true,
      warrantyMonths: 6,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Restaurant / Bakery & Sweets': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Kg',
      allocation: 'FEFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: true,
      expiryDays: 3,
      tileByDefault: false,
    }),
  }),
  'Agro & Feed': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Bag',
      allocation: 'FEFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: true,
      expiryDays: 45,
      tileByDefault: false,
    }),
  }),
  'Wholesale / Trading': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
  'Other': Object.freeze({
    products: Object.freeze({
      defaultUnit: 'Pcs',
      allocation: 'FIFO',
      serial: 'Off',
      warranty: false,
      warrantyMonths: 12,
      expiry: false,
      expiryDays: 30,
      tileByDefault: false,
    }),
  }),
});

export function getBusinessTypePreset(category) {
  const key = typeof category === 'string' && CATEGORY_SET.has(category.trim())
    ? category.trim()
    : DEFAULT_BUSINESS_CATEGORY;
  return PRESET_MAP[key];
}

export function buildInitialBusinessProfileV1(category) {
  const businessCategory = typeof category === 'string' && CATEGORY_SET.has(category.trim())
    ? category.trim()
    : DEFAULT_BUSINESS_CATEGORY;
  const preset = PRESET_MAP[businessCategory];
  return {
    version: 1,
    businessCategory,
    products: { ...preset.products },
  };
}

export function normalizeHisabiqBusinessProfileV1(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Invalid business profile payload.' };
  }
  const businessCategory = typeof input.businessCategory === 'string'
    ? input.businessCategory.trim()
    : '';
  if (!CATEGORY_SET.has(businessCategory)) {
    return { ok: false, message: 'Select a valid business category.' };
  }
  const preset = PRESET_MAP[businessCategory].products;
  const rawProducts = input.products && typeof input.products === 'object' && !Array.isArray(input.products)
    ? input.products
    : {};

  const defaultUnit = rawProducts.defaultUnit !== undefined
    ? String(rawProducts.defaultUnit).trim()
    : preset.defaultUnit;
  if (!UNIT_SET.has(defaultUnit)) {
    return { ok: false, message: `Unsupported default unit: ${defaultUnit || 'empty'}.` };
  }

  const allocation = rawProducts.allocation !== undefined
    ? String(rawProducts.allocation).trim()
    : preset.allocation;
  if (!ALLOCATION_SET.has(allocation)) {
    return { ok: false, message: 'Lot allocation must be FIFO or FEFO.' };
  }

  const serial = rawProducts.serial !== undefined
    ? String(rawProducts.serial).trim()
    : preset.serial;
  if (!SERIAL_SET.has(serial)) {
    return { ok: false, message: 'Serial tracking must be Off, Optional, or Required.' };
  }

  const warranty = rawProducts.warranty !== undefined ? Boolean(rawProducts.warranty) : preset.warranty;
  const warrantyMonths = rawProducts.warrantyMonths !== undefined
    ? Number(rawProducts.warrantyMonths)
    : preset.warrantyMonths;
  if (!Number.isInteger(warrantyMonths) || warrantyMonths < 1 || warrantyMonths > 1200) {
    return { ok: false, message: 'Warranty months must be a whole number between 1 and 1200.' };
  }

  const expiry = rawProducts.expiry !== undefined ? Boolean(rawProducts.expiry) : preset.expiry;
  const expiryDays = rawProducts.expiryDays !== undefined
    ? Number(rawProducts.expiryDays)
    : preset.expiryDays;
  if (!Number.isInteger(expiryDays) || expiryDays < 0 || expiryDays > 3650) {
    return { ok: false, message: 'Expiry warning days must be a whole number between 0 and 3650.' };
  }

  const tileByDefault = rawProducts.tileByDefault !== undefined
    ? Boolean(rawProducts.tileByDefault)
    : preset.tileByDefault;

  return {
    ok: true,
    value: {
      version: 1,
      businessCategory,
      products: {
        defaultUnit,
        allocation,
        serial,
        warranty,
        warrantyMonths,
        expiry,
        expiryDays,
        tileByDefault,
      },
    },
  };
}
