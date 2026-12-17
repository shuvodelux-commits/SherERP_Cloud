import type { Product } from '../types/erp.ts';
import type { ProductDraft } from '../types/productForm.ts';
import type { ProductSettings } from '../settings/model.ts';

const blankDraft: ProductDraft = {
  kind: 'Stock',
  name: '',
  nameBn: '',
  brand: 'Generic / No brand',
  category: 'Hardware',
  unit: 'Pcs',
  buy: '',
  buyUnit: 'Pcs',
  sell: '',
  sellUnit: 'Pcs',
  useDefaultPriceForAllLots: false,
  openingQty: '',
  openingUnit: 'Pcs',
  minQty: '',
  minUnit: 'Pcs',
  multiUnit: false,
  unitLevels: [],
  stockViewUnit: 'Pcs',
  warrantyEnabled: false,
  warrantyDuration: '12',
  warrantyDurationUnit: 'Months',
  warrantyType: 'Seller',
  warrantyTerms: '',
  serialTracking: 'Off',
  openingSerialText: '',
  expiryEnabled: false,
  expiryDateRequired: false,
  expiryWarningDays: '30',
  allocationMethod: 'FIFO',
  batchNumber: '',
  manufactureDate: '',
  expiryDate: '',
  tileEnabled: false,
  tileLength: '24',
  tileWidth: '24',
  tileDimensionUnit: 'in',
  tilePiecesPerBox: '4',
  tileBoxUnitName: 'Box',
  tileCoveragePolicy: 'nominal',
  tileManufacturerSqftPerBox: '',
  tileDefaultFulfillment: 'loose',
  tileSellingPricingUnit: 'Sqft',
  tileSellingSqftPrice: '',
  barcode: '',
  photos: []
};


export function initialProductDraft(defaults: ProductSettings, product?: Product | null): ProductDraft {
  if (!product) {
    const unit = defaults.defaultUnit || 'Pcs';
    const tileEligible = /^(pcs|pc|piece|pieces|sqft|sq\.?ft|box)$/i.test(unit.trim());
    return {
      ...blankDraft, unitLevels: [], photos: [], unit,
      buyUnit: unit, sellUnit: unit, openingUnit: unit,
      minUnit: unit, stockViewUnit: unit,
      warrantyEnabled: defaults.warranty, warrantyDuration: String(defaults.warrantyMonths),
      serialTracking: defaults.serial, expiryEnabled: defaults.expiry,
      expiryWarningDays: String(defaults.expiryDays), allocationMethod: defaults.allocation,
      tileEnabled: Boolean(defaults.tileByDefault && tileEligible),
    };
  }
  const relations = product.unitRelations ?? (product.altUnit ? [{ leftUnit: product.altUnit.unit, rightUnit: product.unit, quantity: product.altUnit.factor }] : []);
  return {
    ...blankDraft, kind: product.kind ?? 'Stock', name: product.name, nameBn: product.nameBn ?? '',
    brand: product.brand ?? blankDraft.brand, category: product.category, unit: product.unit,
    buy: String(product.purchasePrice), sell: String(product.sellPrice), buyUnit: product.unit, sellUnit: product.unit,
    useDefaultPriceForAllLots: product.useDefaultPriceForAllLots ?? false,
    openingQty: '', openingUnit: product.unit, minQty: String(product.minStock), minUnit: product.unit,
    multiUnit: Boolean(relations.length), unitLevels: [...relations].reverse().map((relation, index) => ({
      id: `saved-${index}`, unit: relation.leftUnit, factor: String(relation.quantity),
      price: String(product.unitSellPrices?.[relation.leftUnit] ?? (product.altUnit?.unit === relation.leftUnit ? product.altUnit.price ?? '' : '')),
      purchasePrice: String(product.unitPurchasePrices?.[relation.leftUnit] ?? '')
    })),
    basePrice: String(product.unitSellPrices?.[product.unit] ?? ''), basePurchasePrice: String(product.unitPurchasePrices?.[product.unit] ?? ''),
    stockViewUnit: product.stockViewUnit ?? product.unit,
    warrantyEnabled: Boolean(product.warranty?.enabled), warrantyDuration: String(product.warranty?.duration ?? 12),
    warrantyDurationUnit: product.warranty?.durationUnit ?? 'Months', warrantyType: product.warranty?.type ?? 'Seller', warrantyTerms: product.warranty?.terms ?? '',
    serialTracking: product.serialTracking ?? 'Off', expiryEnabled: Boolean(product.expiry?.enabled),
    expiryDateRequired: product.expiry?.dateRequired ?? false, expiryWarningDays: String(product.expiry?.warningDays ?? 30), allocationMethod: product.expiry?.allocationMethod ?? 'FIFO',
    tileEnabled: Boolean(product.tileSpec?.enabled),
    tileLength: product.tileSpec?.length ?? '24',
    tileWidth: product.tileSpec?.width ?? '24',
    tileDimensionUnit: product.tileSpec?.dimensionUnit ?? 'in',
    tilePiecesPerBox: product.tileSpec ? String(product.tileSpec.piecesPerBox) : '4',
    tileBoxUnitName: product.tileSpec?.boxUnitName ?? 'Box',
    tileCoveragePolicy: product.tileSpec?.coveragePolicy ?? 'nominal',
    tileManufacturerSqftPerBox: product.tileSpec?.manufacturerSqftPerBox ?? '',
    tileDefaultFulfillment: product.tileSpec?.defaultFulfillment ?? 'loose',
    tileSellingPricingUnit: product.tileSpec?.sellingPricingUnit ?? 'Sqft',
    tileSellingSqftPrice: product.tileSpec?.sellingSqftPrice !== null && product.tileSpec?.sellingSqftPrice !== undefined ? String(product.tileSpec.sellingSqftPrice) : '',
    barcode: product.sku, photos: product.images?.length ? [...product.images] : product.image ? [product.image] : []
  };
}
