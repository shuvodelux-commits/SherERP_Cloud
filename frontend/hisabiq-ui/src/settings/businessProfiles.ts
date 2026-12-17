import type { ProductSettings } from './model.ts';

export const BUSINESS_CATEGORIES = [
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
] as const;

export type BusinessCategory = (typeof BUSINESS_CATEGORIES)[number];

export const ALLOWED_PRODUCT_UNITS = [
  'Pcs', 'Gira', 'Gaj', 'Meter', 'Strip', 'Box', 'Kg', 'Ft', 'Sqft',
  'Bag', 'Coil', 'Pair', 'Dozen', 'Pack', 'L',
] as const;

export interface BusinessProfilePreset {
  category: BusinessCategory;
  bnLabel: string;
  products: {
    defaultUnit: string;
    allocation: 'FIFO' | 'FEFO';
    serial: 'Off' | 'Optional' | 'Required';
    warranty: boolean;
    warrantyMonths: number;
    expiry: boolean;
    expiryDays: number;
    tileByDefault: boolean;
  };
  placeholders: {
    productNameEn: string;
    productNameBn: string;
    serviceNameEn: string;
    serviceNameBn: string;
  };
  summaryEn: string;
  summaryBn: string;
}

const PRESETS: Record<BusinessCategory, BusinessProfilePreset> = {
  'Hardware & Sanitary': {
    category: 'Hardware & Sanitary',
    bnLabel: 'হার্ডওয়্যার ও স্যানিটারি',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. PVC Pipe 1.5"',
      productNameBn: 'যেমন পিভিসি পাইপ ১.৫ ইঞ্চি',
      serviceNameEn: 'e.g. Sanitary Fitting Charge',
      serviceNameBn: 'যেমন স্যানিটারি ফিটিং চার্জ',
    },
    summaryEn: 'Default unit: Pcs · FIFO stock · Low-stock alerts',
    summaryBn: 'ডিফল্ট একক: Pcs · FIFO স্টক · কম স্টকের সতর্কতা',
  },
  'Electronics & Mobile': {
    category: 'Electronics & Mobile',
    bnLabel: 'ইলেকট্রনিক্স ও মোবাইল',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Optional', warranty: true, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. LED Bulb 12W',
      productNameBn: 'যেমন এলইডি বাল্ব ১২ ওয়াট',
      serviceNameEn: 'e.g. Mobile Display Replacement',
      serviceNameBn: 'যেমন মোবাইল ডিসপ্লে পরিবর্তন',
    },
    summaryEn: 'Default unit: Pcs · Serial Optional · 12-month Warranty ON',
    summaryBn: 'ডিফল্ট একক: Pcs · সিরিয়াল ঐচ্ছিক · ১২ মাসের ওয়ারেন্টি চালু',
  },
  'Fabric & Cloth Shop': {
    category: 'Fabric & Cloth Shop',
    bnLabel: 'কাপড় ও গজ কাপড়ের দোকান',
    products: { defaultUnit: 'Gira', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Cotton Poplin 44"',
      productNameBn: 'যেমন কটন পপলিন ৪৪ ইঞ্চি',
      serviceNameEn: 'e.g. Tailoring / Stitching Charge',
      serviceNameBn: 'যেমন সেলাই ও কাটিং চার্জ',
    },
    summaryEn: 'Default unit: Gira (Gaj/Gira ready) · FIFO stock',
    summaryBn: 'ডিফল্ট একক: Gira (গজ/গিরা হিসাবের উপযোগী) · FIFO স্টক',
  },
  'Garments & Fashion': {
    category: 'Garments & Fashion',
    bnLabel: 'গার্মেন্টস ও ফ্যাশন',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Cotton Panjabi (Size L)',
      productNameBn: 'যেমন কটন পাঞ্জাবি (সাইজ L)',
      serviceNameEn: 'e.g. Alteration Charge',
      serviceNameBn: 'যেমন অল্টারেশন চার্জ',
    },
    summaryEn: 'Default unit: Pcs · FIFO stock · Low-stock alerts',
    summaryBn: 'ডিফল্ট একক: Pcs · FIFO স্টক · কম স্টকের সতর্কতা',
  },
  'Grocery / Super Shop': {
    category: 'Grocery / Super Shop',
    bnLabel: 'মুদি ও সুপার শপ',
    products: { defaultUnit: 'Kg', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Miniket Rice 50kg',
      productNameBn: 'যেমন মিনিকেট চাল ৫০ কেজি',
      serviceNameEn: 'e.g. Home Delivery Charge',
      serviceNameBn: 'যেমন হোম ডেলিভারি চার্জ',
    },
    summaryEn: 'Default unit: Kg · Expiry tracking ON (30d) · FEFO',
    summaryBn: 'ডিফল্ট একক: Kg · মেয়াদ ট্র্যাকিং চালু (৩০ দিন) · FEFO',
  },
  'Pharmacy & Medicine': {
    category: 'Pharmacy & Medicine',
    bnLabel: 'ফার্মেসি ও ওষুধ',
    products: { defaultUnit: 'Strip', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 90, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Napa 500mg Tablet',
      productNameBn: 'যেমন নাপা ৫০০ মি.গ্রা. ট্যাবলেট',
      serviceNameEn: 'e.g. Nebulizer / BP Check',
      serviceNameBn: 'যেমন নেবুলাইজার / প্রেশার চেক',
    },
    summaryEn: 'Default unit: Strip · Expiry & Batch ON (90d warning) · FEFO',
    summaryBn: 'ডিফল্ট একক: Strip · মেয়াদ ও ব্যাচ চালু (৯০ দিন সতর্কতা) · FEFO',
  },
  'Tiles & Ceramics': {
    category: 'Tiles & Ceramics',
    bnLabel: 'টাইলস ও সিরামিকস',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: true },
    placeholders: {
      productNameEn: 'e.g. 24x24 Mirror Polish Tile',
      productNameBn: 'যেমন ২৪×২৪ মিরর পলিশ টাইলস',
      serviceNameEn: 'e.g. Tile Cutting & Delivery',
      serviceNameBn: 'যেমন টাইলস কাটিং ও ডেলিভারি',
    },
    summaryEn: 'Default unit: Pcs · Tile / Sqft calculator ON by default',
    summaryBn: 'ডিফল্ট একক: Pcs · টাইলস / স্কয়ার ফুট ক্যালকুলেটর চালু',
  },
  'Cosmetics & Stationery': {
    category: 'Cosmetics & Stationery',
    bnLabel: 'কসমেটিকস ও স্টেশনারি',
    products: { defaultUnit: 'Pcs', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 60, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Moisturizing Cream 50ml',
      productNameBn: 'যেমন ময়েশ্চারাইজিং ক্রিম ৫০ মি.লি.',
      serviceNameEn: 'e.g. Gift Wrapping Charge',
      serviceNameBn: 'যেমন গিফট র‍্যাপিং চার্জ',
    },
    summaryEn: 'Default unit: Pcs · Expiry tracking ON (60d) · FEFO',
    summaryBn: 'ডিফল্ট একক: Pcs · মেয়াদ ট্র্যাকিং চালু (৬০ দিন) · FEFO',
  },
  'Computer & IT': {
    category: 'Computer & IT',
    bnLabel: 'কম্পিউটার ও আইটি',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Required', warranty: true, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. SSD 512GB NVMe',
      productNameBn: 'যেমন এসএসডি ৫১২ জিবি এনভিএমই',
      serviceNameEn: 'e.g. Laptop OS & Diagnostics',
      serviceNameBn: 'যেমন ল্যাপটপ সার্ভিসিং চার্জ',
    },
    summaryEn: 'Default unit: Pcs · Serial Required · 12-month Warranty ON',
    summaryBn: 'ডিফল্ট একক: Pcs · সিরিয়াল আবশ্যক · ১২ মাসের ওয়ারেন্টি চালু',
  },
  'Furniture & Timber': {
    category: 'Furniture & Timber',
    bnLabel: 'ফার্নিচার ও কাঠ',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: true, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Teak Wood Dining Chair',
      productNameBn: 'যেমন সেগুন কাঠের ডাইনিং চেয়ার',
      serviceNameEn: 'e.g. Custom CNC Carving',
      serviceNameBn: 'যেমন কাস্টম সিএনসি নকশা',
    },
    summaryEn: 'Default unit: Pcs · 12-month Warranty ON · FIFO',
    summaryBn: 'ডিফল্ট একক: Pcs · ১২ মাসের ওয়ারেন্টি চালু · FIFO',
  },
  'Auto Parts & Workshop': {
    category: 'Auto Parts & Workshop',
    bnLabel: 'অটো পার্টস ও ওয়ার্কশপ',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Optional', warranty: true, warrantyMonths: 6, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Engine Oil 10W-40 1L',
      productNameBn: 'যেমন ইঞ্জিন অয়েল ১০ডব্লিউ-৪০ ১ লি.',
      serviceNameEn: 'e.g. Full Engine Servicing',
      serviceNameBn: 'যেমন ইঞ্জিন সার্ভিসিং চার্জ',
    },
    summaryEn: 'Default unit: Pcs · Serial Optional · 6-month Warranty ON',
    summaryBn: 'ডিফল্ট একক: Pcs · সিরিয়াল ঐচ্ছিক · ৬ মাসের ওয়ারেন্টি চালু',
  },
  'Restaurant / Bakery & Sweets': {
    category: 'Restaurant / Bakery & Sweets',
    bnLabel: 'রেস্তোরাঁ / বেকারি ও মিষ্টি',
    products: { defaultUnit: 'Kg', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 3, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Roshogolla 1kg Box',
      productNameBn: 'যেমন রসগোল্লা ১ কেজি বক্স',
      serviceNameEn: 'e.g. Event Catering Service',
      serviceNameBn: 'যেমন ইভেন্ট ক্যাটারিং সার্ভিস',
    },
    summaryEn: 'Default unit: Kg · Expiry tracking ON (3d warning) · FEFO',
    summaryBn: 'ডিফল্ট একক: Kg · মেয়াদ ট্র্যাকিং চালু (৩ দিন সতর্কতা) · FEFO',
  },
  'Agro & Feed': {
    category: 'Agro & Feed',
    bnLabel: 'কৃষি ও ফিড',
    products: { defaultUnit: 'Bag', allocation: 'FEFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: true, expiryDays: 45, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Poultry Starter Feed 50kg',
      productNameBn: 'যেমন পোল্ট্রি স্টার্টার ফিড ৫০ কেজি',
      serviceNameEn: 'e.g. Farm Transport Charge',
      serviceNameBn: 'যেমন পরিবহন চার্জ',
    },
    summaryEn: 'Default unit: Bag · Expiry tracking ON (45d) · FEFO',
    summaryBn: 'ডিফল্ট একক: Bag · মেয়াদ ট্র্যাকিং চালু (৪৫ দিন) · FEFO',
  },
  'Wholesale / Trading': {
    category: 'Wholesale / Trading',
    bnLabel: 'পাইকারি ও ট্রেডিং',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Master Carton Pack',
      productNameBn: 'যেমন মাস্টার কার্টন প্যাক',
      serviceNameEn: 'e.g. Transport & Loading',
      serviceNameBn: 'যেমন পরিবহন ও লোডিং চার্জ',
    },
    summaryEn: 'Default unit: Pcs · FIFO stock · Low-stock alerts',
    summaryBn: 'ডিফল্ট একক: Pcs · FIFO স্টক · কম স্টকের সতর্কতা',
  },
  'Other': {
    category: 'Other',
    bnLabel: 'অন্যান্য ব্যবসা',
    products: { defaultUnit: 'Pcs', allocation: 'FIFO', serial: 'Off', warranty: false, warrantyMonths: 12, expiry: false, expiryDays: 30, tileByDefault: false },
    placeholders: {
      productNameEn: 'e.g. Product name',
      productNameBn: 'যেমন পণ্যের নাম',
      serviceNameEn: 'e.g. Service name',
      serviceNameBn: 'যেমন সেবার নাম',
    },
    summaryEn: 'Default unit: Pcs · FIFO stock',
    summaryBn: 'ডিফল্ট একক: Pcs · FIFO স্টক',
  },
};

export function isBusinessCategory(value: unknown): value is BusinessCategory {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, value);
}

export function getBusinessProfilePreset(category?: string | null): BusinessProfilePreset {
  const key = typeof category === 'string' ? category.trim() : '';
  return isBusinessCategory(key) ? PRESETS[key] : PRESETS['Other'];
}

export function applyBusinessProfileToProducts(
  current: ProductSettings,
  category?: string | null,
): ProductSettings {
  const preset = getBusinessProfilePreset(category).products;
  return {
    ...current,
    defaultUnit: preset.defaultUnit,
    allocation: preset.allocation,
    serial: preset.serial,
    warranty: preset.warranty,
    warrantyMonths: preset.warrantyMonths,
    expiry: preset.expiry,
    expiryDays: preset.expiryDays,
    tileByDefault: preset.tileByDefault,
  };
}
