/**
 * Frontend 3-mode Lot Selling Price definitions & pure POS pricing helper.
 * Mirrors `src/db/m05-lot-pricing-and-draws.ts` byte-for-byte.
 */

export const LOT_SELLING_PRICE_SETTING_KEY = 'Lot Selling Price Mode';

export type LotSellingPriceMode = 'master_price' | 'per_lot_price' | 'latest_lot_price';

export interface LotSellingPriceModeOption {
  readonly value: LotSellingPriceMode;
  readonly labelEn: string;
  readonly labelBn: string;
  readonly summaryEn: string;
  readonly summaryBn: string;
  readonly exampleEn: string;
}

export const LOT_SELLING_PRICE_MODE_OPTIONS: readonly LotSellingPriceModeOption[] = [
  {
    value: 'master_price',
    labelEn: 'Master Product Price',
    labelBn: 'পণ্যের নির্ধারিত বিক্রয় মূল্য',
    summaryEn: 'Sell every lot at the single selling price set in Edit Product. New purchases keep their own cost lot without overwriting your product selling price.',
    summaryBn: 'সব লটের পণ্য এডিট প্রোডাক্টে নির্ধারিত একটি বিক্রয় মূল্যে বিক্রি হবে। নতুন পারচেজ করলে লটের কেনা দাম আলাদা থাকবে।',
    exampleEn: 'All lots sell at Product Selling Price (FIFO lot cost stays exact).',
  },
  {
    value: 'per_lot_price',
    labelEn: 'Specific Lot Price',
    labelBn: 'লট অনুযায়ী আলাদা বিক্রয় মূল্য',
    summaryEn: 'Each purchase lot carries its own selling price. POS auto-splits lines if a sale crosses multiple lots and lets you pick a specific lot.',
    summaryBn: 'প্রতিটি লটের আলাদা বিক্রয় মূল্য থাকবে। বিক্রি একাধিক লটে গেলে পিওএস অটো আলাদা লাইন তৈরি করবে।',
    exampleEn: 'LOT-101 sells @ ৳600, LOT-102 sells @ ৳720.',
  },
  {
    value: 'latest_lot_price',
    labelEn: 'Latest Lot Market Price (Auto-Update)',
    labelBn: 'সর্বশেষ লটের বিক্রয় মূল্য (অটো আপডেট)',
    summaryEn: 'Automatically updates product selling price to the newest lot price. Older cheaper lots (including returned stock) sell at the latest market price for higher profit.',
    summaryBn: 'নতুন লট কিনলে বিক্রয় মূল্য অটো আপডেট হবে। আগের কম দামের বা রিটার্ন হওয়া লটও বর্তমান বাজার দরে বিক্রি হয়ে লাভ বাড়বে।',
    exampleEn: 'Old ৳500-cost LOT-101 sells @ latest LOT-103 price ৳850 → ৳350 profit/pcs.',
  },
] as const;

export interface ClientStockLot {
  readonly lotId: string;
  readonly purchasedOn: string;
  readonly remainingQty: number;
  readonly unitCost: number;
  readonly unitSell: number;
}

export interface ClientPosLotLine {
  readonly lotId: string | null;
  readonly qty: number;
  readonly unitSell: number;
  readonly unitCost: number;
  readonly lineRevenue: number;
  readonly lineCost: number;
}

export interface ClientPosLotPricingResult {
  readonly mode: LotSellingPriceMode;
  readonly effectiveSellPrice: number;
  readonly totalRevenue: number;
  readonly totalCost: number;
  readonly grossProfit: number;
  readonly lines: readonly ClientPosLotLine[];
}

export function normalizeLotSellingPriceMode(raw: unknown): LotSellingPriceMode {
  if (raw === 'master_price' || raw === 'per_lot_price' || raw === 'latest_lot_price') {
    return raw;
  }
  return 'latest_lot_price';
}

export function resolveClientPosLotPricing({
  mode,
  masterSellPrice,
  lots,
  qty,
  preferredLotId = null,
  fallbackUnitCost = 0,
}: {
  readonly mode: LotSellingPriceMode;
  readonly masterSellPrice: number;
  readonly lots: readonly ClientStockLot[];
  readonly qty: number;
  readonly preferredLotId?: string | null;
  readonly fallbackUnitCost?: number;
}): ClientPosLotPricingResult {
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 0;
  const safeMaster = Number.isFinite(masterSellPrice) && masterSellPrice >= 0 ? masterSellPrice : 0;
  const safeFallbackCost = Number.isFinite(fallbackUnitCost) && fallbackUnitCost >= 0 ? fallbackUnitCost : 0;

  if (safeQty === 0) {
    return {
      mode,
      effectiveSellPrice: safeMaster,
      totalRevenue: 0,
      totalCost: 0,
      grossProfit: 0,
      lines: [],
    };
  }

  const active = lots.filter((l) => l.remainingQty > 0);
  const fifoOrdered = [...active].sort((a, b) => {
    if (mode === 'per_lot_price' && preferredLotId) {
      const aPref = a.lotId === preferredLotId;
      const bPref = b.lotId === preferredLotId;
      if (aPref !== bPref) return aPref ? -1 : 1;
    }
    const d = a.purchasedOn.localeCompare(b.purchasedOn);
    return d !== 0 ? d : a.lotId.localeCompare(b.lotId);
  });

  let remaining = safeQty;
  const draws: Array<{ lotId: string; qty: number; unitCost: number; unitSell: number }> = [];
  for (const lot of fifoOrdered) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.remainingQty);
    if (take <= 0) continue;
    draws.push({ lotId: lot.lotId, qty: take, unitCost: lot.unitCost, unitSell: lot.unitSell });
    remaining -= take;
  }

  if (mode === 'per_lot_price') {
    const lines: ClientPosLotLine[] = draws.map((d) => {
      const sell = d.unitSell > 0 ? d.unitSell : safeMaster;
      return {
        lotId: d.lotId,
        qty: d.qty,
        unitSell: sell,
        unitCost: d.unitCost,
        lineRevenue: Number((d.qty * sell).toFixed(2)),
        lineCost: Number((d.qty * d.unitCost).toFixed(2)),
      };
    });
    if (remaining > 0) {
      lines.push({
        lotId: null,
        qty: remaining,
        unitSell: safeMaster,
        unitCost: safeFallbackCost,
        lineRevenue: Number((remaining * safeMaster).toFixed(2)),
        lineCost: Number((remaining * safeFallbackCost).toFixed(2)),
      });
    }
    const totalRevenue = Number(lines.reduce((s, l) => s + l.lineRevenue, 0).toFixed(2));
    const totalCost = Number(lines.reduce((s, l) => s + l.lineCost, 0).toFixed(2));
    return {
      mode,
      effectiveSellPrice: lines[0]?.unitSell ?? safeMaster,
      totalRevenue,
      totalCost,
      grossProfit: Number((totalRevenue - totalCost).toFixed(2)),
      lines,
    };
  }

  let effectiveSellPrice = safeMaster;
  if (mode === 'latest_lot_price') {
    const newestWithPrice = [...lots]
      .sort((a, b) => b.purchasedOn.localeCompare(a.purchasedOn) || b.lotId.localeCompare(a.lotId))
      .find((l) => l.unitSell > 0);
    if (newestWithPrice) {
      effectiveSellPrice = newestWithPrice.unitSell;
    }
  }

  const totalRevenue = Number((safeQty * effectiveSellPrice).toFixed(2));
  const rawCost =
    draws.reduce((s, d) => s + d.qty * d.unitCost, 0) + remaining * safeFallbackCost;
  const totalCost = Number(rawCost.toFixed(2));

  return {
    mode,
    effectiveSellPrice,
    totalRevenue,
    totalCost,
    grossProfit: Number((totalRevenue - totalCost).toFixed(2)),
    lines: [
      {
        lotId: draws.length === 1 && remaining === 0 ? draws[0].lotId : null,
        qty: safeQty,
        unitSell: effectiveSellPrice,
        unitCost: Number((totalCost / safeQty).toFixed(2)),
        lineRevenue: totalRevenue,
        lineCost: totalCost,
      },
    ],
  };
}
