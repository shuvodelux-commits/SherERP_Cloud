/**
 * M05/M06 (M13-W5 TypeScript): Owner Live Tile Square-Feet (Sqft) Calculator & Validator.
 * Reuses the exact BigInt rational engine in src/modules/tile-quantity-contract.js
 * so live Shop D1 Products, POS V2 Sales, and Quotations never suffer float drift.
 */
import { resolveTileQuantity, priceTileQuantity } from './tile-quantity-contract.js';

export type TileDimensionUnit = 'in' | 'cm' | 'mm';
export type TileCoveragePolicy = 'nominal' | 'manufacturer';
export type TileFulfillmentMode = 'loose' | 'box-only';
export type TilePricingUnit = 'Sqft' | 'Box' | 'Pcs';

export interface OwnerTileSpec {
  readonly enabled: true;
  readonly length: string;
  readonly width: string;
  readonly dimensionUnit: TileDimensionUnit;
  readonly piecesPerBox: number;
  readonly boxUnitName: string;
  readonly coveragePolicy: TileCoveragePolicy;
  readonly manufacturerSqftPerBox: string | null;
  readonly defaultFulfillment: TileFulfillmentMode;
  readonly sellingPricingUnit: TilePricingUnit;
  readonly purchasePricingUnit: TilePricingUnit;
  readonly sellingSqftPricePaisa: number | null;
  readonly purchaseSqftPricePaisa: number | null;
  readonly sellingSqftPrice: number | null;
  readonly purchaseSqftPrice: number | null;
}

export interface TileStockProjection {
  readonly pieces: number;
  readonly boxes: number;
  readonly extraPieces: number;
  readonly boxUnitName: string;
  readonly displaySqft: string;
  readonly sqftPerBoxDisplay: string;
  readonly sqftPerPieceDisplay: string;
}

export interface OwnerTileLineSnapshot {
  readonly mode: 'area' | 'pack';
  readonly length: string;
  readonly width: string;
  readonly dimensionUnit: TileDimensionUnit | string;
  readonly piecesPerBox: number;
  readonly boxUnitName: string;
  readonly coveragePolicy: string;
  readonly manufacturerSqftPerBox: string | null;
  readonly fulfillment: string | null;
  readonly requestedSqft: string | null;
  readonly wastagePct: number;
  readonly effectiveRequestedSqft: string | null;
  readonly boxes: number;
  readonly extraPieces: number;
  readonly pieces: number;
  readonly actualSqft: unknown;
  readonly displaySqft: string;
  readonly pricingUnit: TilePricingUnit;
  readonly unitRatePaisa: number;
  readonly unitRate: number;
  readonly lineTotalPaisa: number;
  readonly displayQuantityAmountDeltaMinor: number;
}

export interface ComputedOwnerTileLine {
  readonly pieces: number;
  readonly qtyMicro: number;
  readonly lineTotalPaisa: number;
  readonly effectiveUnitPricePerPiecePaisa: number;
  readonly snapshot: OwnerTileLineSnapshot;
}

interface ResolvedTileQuantityLike {
  readonly pieces: number | string;
  readonly boxes: number | string;
  readonly extraPieces: number | string;
  readonly actualSqft: unknown;
  readonly displaySqft: string;
}

interface PricedTileQuantityLike {
  readonly quantity: ResolvedTileQuantityLike;
  readonly lineAmountMinor: number | string | bigint;
  readonly displayQuantityAmountDeltaMinor: number | string | bigint;
}

const POS_DEC_RE = /^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,6})?$/u;
const DIMENSION_UNITS: ReadonlySet<string> = new Set(['in', 'cm', 'mm']);
const COVERAGE_POLICIES: ReadonlySet<string> = new Set(['nominal', 'manufacturer']);
const FULFILLMENTS: ReadonlySet<string> = new Set(['loose', 'box-only']);
const PRICING_UNITS: ReadonlySet<string> = new Set(['Sqft', 'Box', 'Pcs']);

function cleanDecimalText(
  raw: unknown,
  { positive = false, maxDecimals = 6 }: { readonly positive?: boolean; readonly maxDecimals?: number } = {},
): string | null {
  if (raw === null || raw === undefined) return null;
  let str = typeof raw === 'number'
    ? (Number.isFinite(raw) ? String(raw) : '')
    : (typeof raw === 'string' ? raw.trim() : '');
  if (!str) return null;
  if (/^\.[0-9]+$/.test(str)) str = '0' + str;
  if (!POS_DEC_RE.test(str)) return null;
  const parts = str.split('.');
  if (parts[1] && parts[1].length > maxDecimals) return null;
  if (positive && !/[1-9]/.test(str)) return null;
  return str;
}

function toPaisaNullable(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0 || n > 99_999_999_999) return undefined;
  return Math.round(n * 100);
}

function paisaToDecimalText(paisa: number): string {
  const safe = Math.max(0, Math.round(Number(paisa) || 0));
  const whole = Math.floor(safe / 100);
  const frac = safe % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Multiply exact decimal string `baseText` (up to 6 decimals) by `(100 + wastagePct) / 100`
 * (where wastagePct has up to 2 decimals) using BigInt, returning an exact decimal string
 * with at most 10 fractional digits (guaranteed valid for tile-quantity-contract.js).
 */
export function applyWastageExact(requestedSqftText: unknown, wastagePctText: unknown = '0'): string {
  const req = cleanDecimalText(requestedSqftText, { positive: true, maxDecimals: 6 });
  if (!req) throw new TypeError('Requested Sqft must be a positive decimal.');
  const wast = cleanDecimalText(wastagePctText ?? '0', { positive: false, maxDecimals: 2 });
  if (wast === null) throw new TypeError('Wastage percent must be a non-negative decimal (0–100).');

  const [wWhole, wPart = ''] = wast.split('.');
  const wastScaled = BigInt(wWhole + wPart.padEnd(2, '0')); // scaled by 100 (so 100% = 10000)
  if (wastScaled > 10000n) throw new RangeError('Wastage percent cannot exceed 100%.');
  if (wastScaled === 0n) return req;

  const [rWhole, rPart = ''] = req.split('.');
  const rDigits = BigInt(rWhole + rPart);
  const factorNum = 10000n + wastScaled; // multiplier is factorNum / 10000
  const totalDigits = rDigits * factorNum;
  const totalFracLen = rPart.length + 4; // <= 10 decimals

  const rawStr = String(totalDigits).padStart(totalFracLen + 1, '0');
  const intPart = rawStr.slice(0, rawStr.length - totalFracLen);
  const fracPart = rawStr.slice(rawStr.length - totalFracLen).replace(/0+$/, '');
  return fracPart ? `${intPart}.${fracPart}` : intPart;
}

export function normalizeOwnerTileSpec(raw: unknown, baseUnit: string = 'Pcs'): OwnerTileSpec | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('Invalid tileSpec payload.');
  }
  const rec = raw as Record<string, unknown>;
  if (rec.enabled === false) return null;

  const unitLower = String(baseUnit || '').trim().toLowerCase();
  if (unitLower && unitLower !== 'pcs' && unitLower !== 'pc' && unitLower !== 'piece' && unitLower !== 'pieces') {
    throw new TypeError('Tile products must use Pcs as their base stock unit.');
  }

  const lengthText = cleanDecimalText(rec.length ?? rec.lengthText, { positive: true, maxDecimals: 6 });
  const widthText = cleanDecimalText(rec.width ?? rec.widthText, { positive: true, maxDecimals: 6 });
  if (!lengthText || !widthText) {
    throw new TypeError('Tile length and width must be positive decimals.');
  }

  const dimensionUnit = String(rec.dimensionUnit || 'in').trim().toLowerCase();
  if (!DIMENSION_UNITS.has(dimensionUnit)) {
    throw new TypeError('Tile dimensionUnit must be in, cm, or mm.');
  }

  const piecesPerBox = Number(rec.piecesPerBox);
  if (!Number.isSafeInteger(piecesPerBox) || piecesPerBox < 1) {
    throw new TypeError('Tile piecesPerBox must be a positive whole number.');
  }

  const boxUnitName = String(rec.boxUnitName || 'Box').trim() || 'Box';
  if (boxUnitName.length > 40 || boxUnitName.toLowerCase() === 'pcs') {
    throw new TypeError('Tile boxUnitName must be 1–40 characters and distinct from Pcs.');
  }

  const coveragePolicy = String(rec.coveragePolicy || 'nominal').trim().toLowerCase();
  if (!COVERAGE_POLICIES.has(coveragePolicy)) {
    throw new TypeError('Tile coveragePolicy must be nominal or manufacturer.');
  }

  let manufacturerSqftPerBoxText = '';
  if (
    rec.manufacturerSqftPerBox !== undefined &&
    rec.manufacturerSqftPerBox !== null &&
    String(rec.manufacturerSqftPerBox).trim() !== ''
  ) {
    const parsedMfr = cleanDecimalText(rec.manufacturerSqftPerBox, { positive: true, maxDecimals: 6 });
    if (!parsedMfr) throw new TypeError('manufacturerSqftPerBox must be a positive decimal.');
    manufacturerSqftPerBoxText = parsedMfr;
  }
  if (coveragePolicy === 'manufacturer' && !manufacturerSqftPerBoxText) {
    throw new TypeError('manufacturerSqftPerBox is required when coveragePolicy is manufacturer.');
  }

  const defaultFulfillment = String(rec.defaultFulfillment || 'loose').trim().toLowerCase();
  if (!FULFILLMENTS.has(defaultFulfillment)) {
    throw new TypeError('defaultFulfillment must be loose or box-only.');
  }

  const sellingPricingUnit = String(rec.sellingPricingUnit || 'Sqft').trim();
  const purchasePricingUnit = String(rec.purchasePricingUnit || 'Sqft').trim();
  if (!PRICING_UNITS.has(sellingPricingUnit) || !PRICING_UNITS.has(purchasePricingUnit)) {
    throw new TypeError('Tile pricing unit must be Sqft, Box, or Pcs.');
  }

  const sellingSqftPricePaisa: number | null | undefined = rec.sellingSqftPricePaisa !== undefined
    ? (rec.sellingSqftPricePaisa === null
      ? null
      : (typeof rec.sellingSqftPricePaisa === 'number' &&
          Number.isSafeInteger(rec.sellingSqftPricePaisa) &&
          rec.sellingSqftPricePaisa >= 0
          ? rec.sellingSqftPricePaisa
          : undefined))
    : toPaisaNullable(rec.sellingSqftPrice);
  const purchaseSqftPricePaisa: number | null | undefined = rec.purchaseSqftPricePaisa !== undefined
    ? (rec.purchaseSqftPricePaisa === null
      ? null
      : (typeof rec.purchaseSqftPricePaisa === 'number' &&
          Number.isSafeInteger(rec.purchaseSqftPricePaisa) &&
          rec.purchaseSqftPricePaisa >= 0
          ? rec.purchaseSqftPricePaisa
          : undefined))
    : toPaisaNullable(rec.purchaseSqftPrice);

  if (sellingSqftPricePaisa === undefined || purchaseSqftPricePaisa === undefined) {
    throw new TypeError('Tile Sqft price must be a non-negative number.');
  }

  return {
    enabled: true,
    length: lengthText,
    width: widthText,
    dimensionUnit: dimensionUnit as TileDimensionUnit,
    piecesPerBox,
    boxUnitName,
    coveragePolicy: coveragePolicy as TileCoveragePolicy,
    manufacturerSqftPerBox: manufacturerSqftPerBoxText || null,
    defaultFulfillment: defaultFulfillment as TileFulfillmentMode,
    sellingPricingUnit: sellingPricingUnit as TilePricingUnit,
    purchasePricingUnit: purchasePricingUnit as TilePricingUnit,
    sellingSqftPricePaisa,
    purchaseSqftPricePaisa,
    sellingSqftPrice: sellingSqftPricePaisa !== null ? Number((sellingSqftPricePaisa / 100).toFixed(2)) : null,
    purchaseSqftPrice: purchaseSqftPricePaisa !== null ? Number((purchaseSqftPricePaisa / 100).toFixed(2)) : null,
  };
}

export function formatTileSpecRow(row: Record<string, unknown> | null | undefined): OwnerTileSpec | null {
  if (!row || Number(row.enabled) !== 1) return null;
  const sellPaisa = row.selling_sqft_price_paisa !== null && row.selling_sqft_price_paisa !== undefined
    ? Number(row.selling_sqft_price_paisa)
    : null;
  const buyPaisa = row.purchase_sqft_price_paisa !== null && row.purchase_sqft_price_paisa !== undefined
    ? Number(row.purchase_sqft_price_paisa)
    : null;
  return {
    enabled: true,
    length: String(row.length_text),
    width: String(row.width_text),
    dimensionUnit: String(row.dimension_unit || 'in') as TileDimensionUnit,
    piecesPerBox: Number(row.pieces_per_box),
    boxUnitName: String(row.box_unit_name || 'Box'),
    coveragePolicy: String(row.coverage_policy || 'nominal') as TileCoveragePolicy,
    manufacturerSqftPerBox: row.manufacturer_sqft_per_box_text ? String(row.manufacturer_sqft_per_box_text) : null,
    defaultFulfillment: String(row.default_fulfillment || 'loose') as TileFulfillmentMode,
    sellingPricingUnit: String(row.selling_pricing_unit || 'Sqft') as TilePricingUnit,
    purchasePricingUnit: String(row.purchase_pricing_unit || 'Sqft') as TilePricingUnit,
    sellingSqftPricePaisa: sellPaisa,
    purchaseSqftPricePaisa: buyPaisa,
    sellingSqftPrice: sellPaisa !== null ? Number((sellPaisa / 100).toFixed(2)) : null,
    purchaseSqftPrice: buyPaisa !== null ? Number((buyPaisa / 100).toFixed(2)) : null,
  };
}

function toContractConfig(productId: unknown, spec: OwnerTileSpec): Record<string, string> {
  const cfg: Record<string, string> = {
    productId: String(productId || 'TILE'),
    revision: '1',
    baseUnit: 'Pcs',
    boxConversionId: 'TILE-BOX',
    boxUnitName: spec.boxUnitName || 'Box',
    length: String(spec.length),
    width: String(spec.width),
    dimensionUnit: spec.dimensionUnit || 'in',
    piecesPerBox: String(spec.piecesPerBox),
    coveragePolicy: spec.coveragePolicy || 'nominal',
  };
  if (spec.manufacturerSqftPerBox) {
    cfg.manufacturerSqftPerBox = String(spec.manufacturerSqftPerBox);
    cfg.manufacturerEvidence = 'owner-product-spec';
  }
  return cfg;
}

export function projectOwnerTileStock(
  productId: unknown,
  spec: OwnerTileSpec | null | undefined,
  stockMicro: unknown,
): TileStockProjection | null {
  if (!spec || !spec.enabled) return null;
  const cfg = toContractConfig(productId, spec);
  const oneBox = resolveTileQuantity(cfg, { mode: 'pack', boxes: '1', extraPieces: '0' }) as ResolvedTileQuantityLike;
  const onePc = resolveTileQuantity(cfg, { mode: 'pack', boxes: '0', extraPieces: '1' }) as ResolvedTileQuantityLike;

  const totalPieces = Math.trunc((Number(stockMicro) || 0) / 1_000_000);
  if (totalPieces === 0) {
    return {
      pieces: 0,
      boxes: 0,
      extraPieces: 0,
      boxUnitName: spec.boxUnitName || 'Box',
      displaySqft: '0.00',
      sqftPerBoxDisplay: oneBox.displaySqft,
      sqftPerPieceDisplay: onePc.displaySqft,
    };
  }
  const neg = totalPieces < 0;
  const absPieces = Math.abs(totalPieces);
  const resolved = resolveTileQuantity(cfg, {
    mode: 'pack',
    boxes: '0',
    extraPieces: String(absPieces),
  }) as ResolvedTileQuantityLike;
  return {
    pieces: totalPieces,
    boxes: neg ? -Number(resolved.boxes) : Number(resolved.boxes),
    extraPieces: neg ? -Number(resolved.extraPieces) : Number(resolved.extraPieces),
    boxUnitName: spec.boxUnitName || 'Box',
    displaySqft: neg ? `-${resolved.displaySqft}` : resolved.displaySqft,
    sqftPerBoxDisplay: oneBox.displaySqft,
    sqftPerPieceDisplay: onePc.displaySqft,
  };
}

/**
 * Authoritatively compute physical Pcs, Box + extra Pcs, exact Sqft, and exact lineTotalPaisa
 * for a V2 Sale or Quotation line using the product's stored tileSpec.
 */
export function computeOwnerTileLine(
  productId: unknown,
  spec: OwnerTileSpec | null | undefined,
  tileRequest: unknown,
  fallbackRatePaisa: number | null = null,
): ComputedOwnerTileLine {
  if (!spec || !spec.enabled) {
    throw new TypeError('Tile spec is not configured for this product.');
  }
  if (!tileRequest || typeof tileRequest !== 'object' || Array.isArray(tileRequest)) {
    throw new TypeError('Invalid tileRequest.');
  }
  const req = tileRequest as Record<string, unknown>;

  const mode = String(req.mode || 'area').trim().toLowerCase();
  const pricingUnit = String(req.pricingUnit || spec.sellingPricingUnit || 'Sqft').trim();
  if (!PRICING_UNITS.has(pricingUnit)) {
    throw new TypeError('Unsupported tile pricingUnit.');
  }

  let ratePaisa: number | null = null;
  if (req.unitRatePaisa !== undefined && req.unitRatePaisa !== null) {
    if (typeof req.unitRatePaisa !== 'number' || !Number.isSafeInteger(req.unitRatePaisa) || req.unitRatePaisa < 0) {
      throw new TypeError('Invalid tile unitRatePaisa.');
    }
    ratePaisa = req.unitRatePaisa;
  } else if (req.unitRate !== undefined && req.unitRate !== null && String(req.unitRate).trim() !== '') {
    const parsed = toPaisaNullable(req.unitRate);
    if (parsed === undefined || parsed === null) throw new TypeError('Invalid tile unitRate.');
    ratePaisa = parsed;
  } else if (pricingUnit === 'Sqft' && spec.sellingSqftPricePaisa !== null && spec.sellingSqftPricePaisa !== undefined) {
    ratePaisa = spec.sellingSqftPricePaisa;
  } else if (fallbackRatePaisa !== null && fallbackRatePaisa !== undefined) {
    ratePaisa = fallbackRatePaisa;
  } else {
    throw new TypeError('Tile unit rate is required.');
  }

  const cfg = toContractConfig(productId, spec);
  let contractRequest: Record<string, string>;
  let requestedSqft: string | null = null;
  let wastagePct = '0';
  let effectiveRequestedSqft: string | null = null;
  let fulfillment: string | null = null;

  if (mode === 'area') {
    const rawReq = cleanDecimalText(req.requestedSqft, { positive: true, maxDecimals: 6 });
    if (!rawReq) throw new TypeError('requestedSqft must be a positive decimal.');
    requestedSqft = rawReq;
    const rawWastage =
      req.wastagePct !== undefined && req.wastagePct !== null && String(req.wastagePct).trim() !== ''
        ? cleanDecimalText(req.wastagePct, { positive: false, maxDecimals: 2 })
        : '0';
    if (rawWastage === null) throw new TypeError('wastagePct must be a valid non-negative decimal.');
    wastagePct = rawWastage;
    effectiveRequestedSqft = applyWastageExact(requestedSqft, wastagePct);
    fulfillment = String(req.fulfillment || spec.defaultFulfillment || 'loose').trim().toLowerCase();
    if (!FULFILLMENTS.has(fulfillment)) throw new TypeError('fulfillment must be loose or box-only.');
    contractRequest = {
      mode: 'area',
      requestedSqft: effectiveRequestedSqft,
      fulfillment,
    };
  } else if (mode === 'pack') {
    const boxesNum = req.boxes === undefined || req.boxes === null || req.boxes === '' ? 0 : Number(req.boxes);
    const extraNum =
      req.extraPieces === undefined || req.extraPieces === null || req.extraPieces === ''
        ? 0
        : Number(req.extraPieces);
    if (!Number.isSafeInteger(boxesNum) || boxesNum < 0 || !Number.isSafeInteger(extraNum) || extraNum < 0) {
      throw new TypeError('boxes and extraPieces must be non-negative whole integers.');
    }
    if (boxesNum === 0 && extraNum === 0) {
      throw new RangeError('Tile pack quantity must be positive.');
    }
    contractRequest = {
      mode: 'pack',
      boxes: String(boxesNum),
      extraPieces: String(extraNum),
    };
  } else {
    throw new TypeError('tileRequest.mode must be area or pack.');
  }

  const priced = priceTileQuantity(
    cfg,
    contractRequest,
    pricingUnit,
    paisaToDecimalText(ratePaisa),
  ) as PricedTileQuantityLike;
  const pieces = Number(priced.quantity.pieces);
  const qtyMicro = pieces * 1_000_000;
  const lineTotalPaisa = Number(priced.lineAmountMinor);
  const effectiveUnitPricePerPiecePaisa = pieces > 0 ? Math.round(lineTotalPaisa / pieces) : 0;

  const snapshot: OwnerTileLineSnapshot = {
    mode: mode as 'area' | 'pack',
    length: spec.length,
    width: spec.width,
    dimensionUnit: spec.dimensionUnit,
    piecesPerBox: spec.piecesPerBox,
    boxUnitName: spec.boxUnitName || 'Box',
    coveragePolicy: spec.coveragePolicy || 'nominal',
    manufacturerSqftPerBox: spec.manufacturerSqftPerBox || null,
    fulfillment,
    requestedSqft,
    wastagePct: mode === 'area' ? Number(wastagePct) : 0,
    effectiveRequestedSqft,
    boxes: Number(priced.quantity.boxes),
    extraPieces: Number(priced.quantity.extraPieces),
    pieces,
    actualSqft: priced.quantity.actualSqft,
    displaySqft: priced.quantity.displaySqft,
    pricingUnit: pricingUnit as TilePricingUnit,
    unitRatePaisa: ratePaisa,
    unitRate: Number((ratePaisa / 100).toFixed(2)),
    lineTotalPaisa,
    displayQuantityAmountDeltaMinor: Number(priced.displayQuantityAmountDeltaMinor),
  };

  return {
    pieces,
    qtyMicro,
    lineTotalPaisa,
    effectiveUnitPricePerPiecePaisa,
    snapshot,
  };
}
