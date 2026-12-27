import type { Product, ProductOffer, StockLot } from '../types/erp.ts';
import { productUnitFactor } from './unitChain.ts';
import { priceFor } from './units.ts';
import { activeOfferFor, allocateLotQuantity, effectivePriceForUnit } from './productFeatures.ts';
import {
  normalizeLotSellingPriceMode,
  resolveClientPosLotPricing,
  type ClientStockLot,
  type LotSellingPriceMode,
} from './lotPricing.ts';

export type ResolveLotSalePriceOptions = {
  readonly mode?: LotSellingPriceMode;
  readonly preferredLotId?: string | null;
};

function lotSortDateKey(raw: string): string {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  return s;
}

/** Product default is always used for opening stock and when no lot price was explicitly entered. */
export function sellingPriceForStockLot(product: Product, lot: StockLot, unit: string): number {
  if (product.useDefaultPriceForAllLots || lot.source === 'Opening' || lot.sellingPrice === undefined)
    return priceFor(product, unit);
  return lot.sellingPrice * productUnitFactor(product, unit);
}

function offeredPrice(product: Product, unit: string, base: number, offers: ProductOffer[]): number {
  const offer = activeOfferFor(product.id, offers);
  if (!offer) return base;
  if (offer.discountType === 'Percentage') return Math.max(0, base * (1 - offer.value / 100));
  const factor = productUnitFactor(product, unit);
  const offerFactor = productUnitFactor(product, offer.priceUnit);
  return Math.max(0, base - offer.value * factor / offerFactor);
}

/** POS preview's selected unit price, honoring the shop's 3-mode Lot Selling Price setting
 * (`master_price`, `per_lot_price`, `latest_lot_price`) with backend parity via `resolveClientPosLotPricing`.
 */
export function resolveLotSalePrice(
  product: Product,
  unit: string,
  requestedBaseQty: number,
  lots: StockLot[],
  offers: ProductOffer[] = [],
  options?: ResolveLotSalePriceOptions,
): { price: number; mixed: boolean; source: 'product' | 'lot' } {
  const defaultPrice = effectivePriceForUnit(product, activeOfferFor(product.id, offers), unit);
  if (product.kind === 'Bundle' || product.kind === 'Service' || product.useDefaultPriceForAllLots)
    return { price: defaultPrice, mixed: false, source: 'product' };

  const mode: LotSellingPriceMode =
    options?.mode !== undefined ? normalizeLotSellingPriceMode(options.mode) : 'per_lot_price';

  if (mode === 'master_price') {
    return { price: defaultPrice, mixed: false, source: 'product' };
  }

  const factor = productUnitFactor(product, unit) || 1;
  const baseMaster = priceFor(product, product.unit);
  const productLots = lots.filter((lot) => lot.productId === product.id);
  const clientLots: ClientStockLot[] = productLots.map((lot) => ({
    lotId: lot.id,
    purchasedOn: lotSortDateKey(lot.receivedAt),
    remainingQty: Math.max(0, lot.available),
    unitCost: lot.unitCost,
    unitSell: lot.source === 'Opening' || lot.sellingPrice === undefined ? 0 : lot.sellingPrice,
  }));

  if (mode === 'latest_lot_price') {
    const priced = resolveClientPosLotPricing({
      mode: 'latest_lot_price',
      masterSellPrice: baseMaster,
      lots: clientLots,
      qty: Math.max(requestedBaseQty, 1),
      fallbackUnitCost: product.purchasePrice,
    });
    const hasExplicitLotSell = clientLots.some((l) => l.unitSell > 0);
    const unitSell = Number((priced.effectiveSellPrice * factor).toFixed(6));
    return {
      price: offeredPrice(product, unit, unitSell, offers),
      mixed: false,
      source: hasExplicitLotSell ? 'lot' : 'product',
    };
  }

  // Mode 2: per_lot_price
  if (!product.expiry?.enabled || options?.preferredLotId) {
    const priced = resolveClientPosLotPricing({
      mode: 'per_lot_price',
      masterSellPrice: baseMaster,
      lots: clientLots,
      qty: Math.max(requestedBaseQty, 1),
      preferredLotId: options?.preferredLotId ?? null,
      fallbackUnitCost: product.purchasePrice,
    });
    if (!priced.lines.length) return { price: defaultPrice, mixed: false, source: 'product' };
    const prices = priced.lines.map((ln) =>
      offeredPrice(product, unit, Number((ln.unitSell * factor).toFixed(6)), offers),
    );
    const mixed = prices.length > 1 && prices.some((p) => Math.abs(p - prices[0]) > 0.000001);
    const firstLot = priced.lines[0].lotId
      ? productLots.find((l) => l.id === priced.lines[0].lotId)
      : undefined;
    const isLotSource = Boolean(
      firstLot && firstLot.source !== 'Opening' && firstLot.sellingPrice !== undefined && firstLot.sellingPrice > 0,
    );
    return { price: prices[0], mixed, source: isLotSource ? 'lot' : 'product' };
  }

  const allocation = allocateLotQuantity(product, lots, requestedBaseQty);
  const sources = allocation.allocations.map(({ lotId }) => lots.find(lot => lot.id === lotId)).filter((lot): lot is StockLot => !!lot);
  if (!sources.length) return { price: defaultPrice, mixed: false, source: 'product' };
  const prices = sources.map(lot => offeredPrice(product, unit, sellingPriceForStockLot(product, lot, unit), offers));
  const mixed = prices.some(price => Math.abs(price - prices[0]) > 0.000001);
  const first = sources[0];
  return { price: prices[0], mixed, source: first.source === 'Opening' || first.sellingPrice === undefined ? 'product' : 'lot' };
}

export type PosLotPickerOption = {
  id: string;
  label: string;
  available: number;
  unitPrice: number;
};

export type PosLotPickerState = {
  /** Strictly true only in Mode 2 (per_lot_price) when multi-lot pricing differs or a lot is pinned. */
  visible: boolean;
  /** Strictly true only in Mode 2 (per_lot_price) when line quantity spans lots with conflicting prices. */
  highlightConflict: boolean;
  options: PosLotPickerOption[];
  lotPrice: { price: number; mixed: boolean; source: 'product' | 'lot' };
};

/** KISS guard for POS lot picker visibility & conflict highlighting.
 * Keeps the picker hidden in master_price and latest_lot_price modes (and for non-conflicting SKUs),
 * highlighting ONLY when a Mode 2 line spans multiple lots with distinct selling prices.
 */
export function resolvePosLotPickerState(
  product: Product,
  unit: string,
  requestedBaseQty: number,
  lots: StockLot[],
  offers: ProductOffer[] = [],
  options?: ResolveLotSalePriceOptions,
): PosLotPickerState {
  const mode: LotSellingPriceMode =
    options?.mode !== undefined ? normalizeLotSellingPriceMode(options.mode) : 'latest_lot_price';
  const effectivePreferredLot = mode === 'per_lot_price' ? options?.preferredLotId ?? null : null;
  const lotPrice = resolveLotSalePrice(product, unit, requestedBaseQty, lots, offers, {
    mode,
    preferredLotId: effectivePreferredLot,
  });

  if (
    mode !== 'per_lot_price' ||
    product.kind === 'Service' ||
    product.kind === 'Bundle' ||
    product.tileSpec?.enabled ||
    product.useDefaultPriceForAllLots
  ) {
    return { visible: false, highlightConflict: false, options: [], lotPrice };
  }

  const activeOptions: PosLotPickerOption[] = lots
    .filter((lot) => lot.productId === product.id && lot.available > 0)
    .map((lot) => ({
      id: lot.id,
      label: lot.label,
      available: lot.available,
      unitPrice: sellingPriceForStockLot(product, lot, unit),
    }));

  if (activeOptions.length <= 1) {
    return { visible: false, highlightConflict: false, options: [], lotPrice };
  }

  const hasDistinctPrices = activeOptions.some(
    (opt) => Math.abs(opt.unitPrice - activeOptions[0].unitPrice) > 0.000001,
  );
  const hasConflict = Boolean(lotPrice.mixed);
  const hasPinnedLot = Boolean(
    effectivePreferredLot && activeOptions.some((opt) => opt.id === effectivePreferredLot),
  );
  const visible = hasDistinctPrices || hasConflict || hasPinnedLot;

  return {
    visible,
    highlightConflict: visible && hasConflict,
    options: visible ? activeOptions : [],
    lotPrice,
  };
}
