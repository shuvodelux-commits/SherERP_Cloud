/**
 * Exact BigInt rational tile Square-Feet (Sqft) calculator for HisabIQ UI.
 * Mirrors `src/modules/tile-quantity-contract.js` and `src/modules/m05-owner-tile-calculator.js`
 * so live UI previews match Cloudflare D1 Worker commits to the exact paisa and whole piece.
 */

export type TileDimensionUnit = 'in' | 'cm' | 'mm';
export type TileCoveragePolicy = 'nominal' | 'manufacturer';
export type TileFulfillment = 'loose' | 'box-only';
export type TilePricingUnit = 'Sqft' | 'Box' | 'Pcs';

export type ProductTileSpec = {
  enabled: boolean;
  length: string;
  width: string;
  dimensionUnit: TileDimensionUnit;
  piecesPerBox: number;
  boxUnitName: string;
  coveragePolicy: TileCoveragePolicy;
  manufacturerSqftPerBox?: string | null;
  defaultFulfillment: TileFulfillment;
  sellingPricingUnit: TilePricingUnit;
  purchasePricingUnit?: TilePricingUnit;
  sellingSqftPricePaisa?: number | null;
  purchaseSqftPricePaisa?: number | null;
  sellingSqftPrice?: number | null;
  purchaseSqftPrice?: number | null;
};

export type TileStockProjection = {
  pieces: number;
  boxes: number;
  extraPieces: number;
  boxUnitName: string;
  displaySqft: string;
  sqftPerBoxDisplay: string;
  sqftPerPieceDisplay: string;
};

export type TileLineRequest = {
  mode: 'area' | 'pack';
  requestedSqft?: string;
  wastagePct?: string;
  fulfillment?: TileFulfillment;
  boxes?: number;
  extraPieces?: number;
  pricingUnit?: TilePricingUnit;
  unitRate?: number;
  unitRatePaisa?: number;
};

export type TileLineSnapshot = {
  mode: 'area' | 'pack';
  length: string;
  width: string;
  dimensionUnit: TileDimensionUnit;
  piecesPerBox: number;
  boxUnitName: string;
  coveragePolicy: TileCoveragePolicy;
  manufacturerSqftPerBox: string | null;
  fulfillment: TileFulfillment | null;
  requestedSqft: string | null;
  wastagePct: number;
  effectiveRequestedSqft: string | null;
  boxes: number;
  extraPieces: number;
  pieces: number;
  actualSqft: { numerator: string; denominator: string };
  displaySqft: string;
  pricingUnit: TilePricingUnit;
  unitRatePaisa: number;
  unitRate: number;
  lineTotalPaisa: number;
  displayQuantityAmountDeltaMinor: number;
};

export type TileSizePreset = {
  label: string;
  length: string;
  width: string;
  dimensionUnit: TileDimensionUnit;
  piecesPerBox: number;
};

export const TILE_SIZE_PRESETS: readonly TileSizePreset[] = [
  { label: '8×12"', length: '12', width: '8', dimensionUnit: 'in', piecesPerBox: 25 },
  { label: '12×12"', length: '12', width: '12', dimensionUnit: 'in', piecesPerBox: 10 },
  { label: '12×24"', length: '24', width: '12', dimensionUnit: 'in', piecesPerBox: 6 },
  { label: '16×16"', length: '16', width: '16', dimensionUnit: 'in', piecesPerBox: 6 },
  { label: '24×24"', length: '24', width: '24', dimensionUnit: 'in', piecesPerBox: 4 },
  { label: '24×48"', length: '48', width: '24', dimensionUnit: 'in', piecesPerBox: 2 },
];

type Fraction = { n: bigint; d: bigint };

const POS_DEC_RE = /^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,10})?$/u;
const SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function frac(n: bigint, d = 1n): Fraction {
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

const mul = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.n, a.d * b.d);
const div = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d, a.d * b.n);
const ceilFrac = (a: Fraction): bigint => (a.n + a.d - 1n) / a.d;
const roundMinor = (a: Fraction): bigint => (a.n * 200n + a.d) / (a.d * 2n);

function formatMinor2(minor: bigint): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  return `${neg ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

function parseDecimal(raw: string | number | null | undefined, positive = false, maxDecimals = 10): Fraction | null {
  if (raw === null || raw === undefined) return null;
  let str = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : String(raw).trim();
  if (!str) return null;
  if (/^\.[0-9]+$/.test(str)) str = '0' + str;
  if (!POS_DEC_RE.test(str)) return null;
  const [whole, part = ''] = str.split('.');
  if (part.length > maxDecimals) return null;
  const value = frac(BigInt(whole + part), 10n ** BigInt(part.length));
  if (positive && value.n === 0n) return null;
  return value;
}

function cleanDecimalStr(raw: string | number | null | undefined, positive = false, maxDecimals = 6): string | null {
  if (raw === null || raw === undefined) return null;
  let str = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : String(raw).trim();
  if (!str) return null;
  if (/^\.[0-9]+$/.test(str)) str = '0' + str;
  if (!POS_DEC_RE.test(str)) return null;
  const parts = str.split('.');
  if (parts[1] && parts[1].length > maxDecimals) return null;
  if (positive && !/[1-9]/.test(str)) return null;
  return str;
}

function paisaToDecimalStr(paisa: number): string {
  const safe = Math.max(0, Math.round(Number(paisa) || 0));
  const whole = Math.floor(safe / 100);
  const rem = safe % 100;
  return rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, '0')}`;
}

export function isTileBaseUnit(unit: string | undefined | null): boolean {
  const u = String(unit || '').trim().toLowerCase();
  return u === 'pcs' || u === 'pc' || u === 'piece' || u === 'pieces';
}

export function applyWastageExact(requestedSqftText: string, wastagePctText = '0'): string {
  const req = cleanDecimalStr(requestedSqftText, true, 6);
  if (!req) throw new TypeError('Requested Sqft must be a positive decimal.');
  const wast = cleanDecimalStr(wastagePctText ?? '0', false, 2);
  if (wast === null) throw new TypeError('Wastage percent must be between 0 and 100.');
  const [wWhole, wPart = ''] = wast.split('.');
  const wastScaled = BigInt(wWhole + wPart.padEnd(2, '0'));
  if (wastScaled > 10000n) throw new RangeError('Wastage percent cannot exceed 100%.');
  if (wastScaled === 0n) return req;

  const [rWhole, rPart = ''] = req.split('.');
  const rDigits = BigInt(rWhole + rPart);
  const totalDigits = rDigits * (10000n + wastScaled);
  const totalFracLen = rPart.length + 4;
  const rawStr = String(totalDigits).padStart(totalFracLen + 1, '0');
  const intPart = rawStr.slice(0, rawStr.length - totalFracLen);
  const fracPart = rawStr.slice(rawStr.length - totalFracLen).replace(/0+$/, '');
  return fracPart ? `${intPart}.${fracPart}` : intPart;
}

function resolveEffectiveAreaPerPiece(spec: ProductTileSpec): { pack: bigint; nominal: Fraction; effective: Fraction } | null {
  if (!spec || !spec.enabled) return null;
  if (!Number.isSafeInteger(spec.piecesPerBox) || spec.piecesPerBox < 1) return null;
  const pack = BigInt(spec.piecesPerBox);
  const scaleMap: Record<TileDimensionUnit, Fraction> = {
    in: frac(1n),
    cm: frac(50n, 127n),
    mm: frac(5n, 127n),
  };
  const scale = scaleMap[spec.dimensionUnit];
  if (!scale) return null;
  const len = parseDecimal(spec.length, true, 6);
  const wid = parseDecimal(spec.width, true, 6);
  if (!len || !wid) return null;
  const nominal = div(mul(mul(len, scale), mul(wid, scale)), frac(144n));
  if (spec.coveragePolicy === 'manufacturer') {
    const mfr = parseDecimal(spec.manufacturerSqftPerBox, true, 6);
    if (!mfr) return null;
    return { pack, nominal, effective: div(mfr, frac(pack)) };
  }
  return { pack, nominal, effective: nominal };
}

export function projectTileStock(spec: ProductTileSpec | undefined | null, stockPieces: number): TileStockProjection | null {
  if (!spec || !spec.enabled) return null;
  const area = resolveEffectiveAreaPerPiece(spec);
  if (!area) return null;

  const oneBoxSqft = mul(frac(area.pack), area.effective);
  const sqftPerBoxDisplay = formatMinor2(roundMinor(oneBoxSqft));
  const sqftPerPieceDisplay = formatMinor2(roundMinor(area.effective));

  const totalPieces = Math.trunc(Number(stockPieces) || 0);
  if (totalPieces === 0) {
    return {
      pieces: 0,
      boxes: 0,
      extraPieces: 0,
      boxUnitName: spec.boxUnitName || 'Box',
      displaySqft: '0.00',
      sqftPerBoxDisplay,
      sqftPerPieceDisplay,
    };
  }
  const neg = totalPieces < 0;
  const absPieces = BigInt(Math.abs(totalPieces));
  const boxes = absPieces / area.pack;
  const extraPieces = absPieces % area.pack;
  const actual = mul(frac(absPieces), area.effective);
  const displaySqft = `${neg ? '-' : ''}${formatMinor2(roundMinor(actual))}`;
  return {
    pieces: totalPieces,
    boxes: neg ? -Number(boxes) : Number(boxes),
    extraPieces: neg ? -Number(extraPieces) : Number(extraPieces),
    boxUnitName: spec.boxUnitName || 'Box',
    displaySqft,
    sqftPerBoxDisplay,
    sqftPerPieceDisplay,
  };
}

export function computeTileLine(
  spec: ProductTileSpec,
  request: TileLineRequest,
  fallbackRate?: number,
): TileLineSnapshot | null {
  const area = resolveEffectiveAreaPerPiece(spec);
  if (!area) return null;

  const pricingUnit: TilePricingUnit = request.pricingUnit ?? spec.sellingPricingUnit ?? 'Sqft';
  let ratePaisa: number;
  if (request.unitRatePaisa !== undefined && Number.isSafeInteger(request.unitRatePaisa) && request.unitRatePaisa >= 0) {
    ratePaisa = request.unitRatePaisa;
  } else if (request.unitRate !== undefined && Number.isFinite(request.unitRate) && request.unitRate >= 0) {
    ratePaisa = Math.round(request.unitRate * 100);
  } else if (pricingUnit === 'Sqft' && spec.sellingSqftPricePaisa !== null && spec.sellingSqftPricePaisa !== undefined) {
    ratePaisa = spec.sellingSqftPricePaisa;
  } else if (pricingUnit === 'Sqft' && spec.sellingSqftPrice !== null && spec.sellingSqftPrice !== undefined) {
    ratePaisa = Math.round(spec.sellingSqftPrice * 100);
  } else if (fallbackRate !== undefined && Number.isFinite(fallbackRate) && fallbackRate >= 0) {
    ratePaisa = Math.round(fallbackRate * 100);
  } else {
    ratePaisa = 0;
  }

  let pieces: bigint;
  let requestedSqft: string | null = null;
  let wastagePct = 0;
  let effectiveRequestedSqft: string | null = null;
  let fulfillment: TileFulfillment | null = null;

  if (request.mode === 'area') {
    const cleanReq = cleanDecimalStr(request.requestedSqft, true, 6);
    if (!cleanReq) return null;
    requestedSqft = cleanReq;
    const cleanWastage = cleanDecimalStr(request.wastagePct ?? '0', false, 2);
    if (cleanWastage === null) return null;
    try {
      effectiveRequestedSqft = applyWastageExact(cleanReq, cleanWastage);
    } catch {
      return null;
    }
    wastagePct = Number(cleanWastage);
    const effFrac = parseDecimal(effectiveRequestedSqft, true, 10);
    if (!effFrac) return null;
    fulfillment = request.fulfillment ?? spec.defaultFulfillment ?? 'loose';
    pieces = ceilFrac(div(effFrac, area.effective));
    if (fulfillment === 'box-only') {
      pieces = ceilFrac(frac(pieces, area.pack)) * area.pack;
    }
  } else {
    const b = Math.trunc(Number(request.boxes ?? 0));
    const e = Math.trunc(Number(request.extraPieces ?? 0));
    if (!Number.isSafeInteger(b) || b < 0 || !Number.isSafeInteger(e) || e < 0) return null;
    pieces = BigInt(b) * area.pack + BigInt(e);
  }

  if (pieces <= 0n || pieces > SAFE_INTEGER) return null;

  const boxes = pieces / area.pack;
  const extraPieces = pieces % area.pack;
  const actualSqft = mul(frac(pieces), area.effective);
  const displaySqft = formatMinor2(roundMinor(actualSqft));

  const priceFrac = parseDecimal(paisaToDecimalStr(ratePaisa), false, 6);
  if (!priceFrac) return null;

  const billingQuantity =
    pricingUnit === 'Pcs'
      ? frac(pieces)
      : pricingUnit === 'Box'
        ? frac(pieces, area.pack)
        : actualSqft;

  const exactAmount = mul(billingQuantity, priceFrac);
  const amountMinor = roundMinor(exactAmount);
  const displayAmountMinor = roundMinor(mul(frac(roundMinor(billingQuantity), 100n), priceFrac));

  return {
    mode: request.mode,
    length: spec.length,
    width: spec.width,
    dimensionUnit: spec.dimensionUnit,
    piecesPerBox: spec.piecesPerBox,
    boxUnitName: spec.boxUnitName || 'Box',
    coveragePolicy: spec.coveragePolicy || 'nominal',
    manufacturerSqftPerBox: spec.manufacturerSqftPerBox ?? null,
    fulfillment,
    requestedSqft,
    wastagePct,
    effectiveRequestedSqft,
    boxes: Number(boxes),
    extraPieces: Number(extraPieces),
    pieces: Number(pieces),
    actualSqft: { numerator: String(actualSqft.n), denominator: String(actualSqft.d) },
    displaySqft,
    pricingUnit,
    unitRatePaisa: ratePaisa,
    unitRate: Number((ratePaisa / 100).toFixed(2)),
    lineTotalPaisa: Number(amountMinor),
    displayQuantityAmountDeltaMinor: Number(amountMinor - displayAmountMinor),
  };
}

export function formatTilePackLabel(
  boxes: number,
  extraPieces: number,
  boxUnitName = 'Box',
): string {
  if (boxes > 0 && extraPieces > 0) return `${boxes} ${boxUnitName} + ${extraPieces} Pcs`;
  if (boxes > 0) return `${boxes} ${boxUnitName}`;
  return `${extraPieces} Pcs`;
}

export function formatTileSpecSummary(spec: ProductTileSpec): string | null {
  const proj = projectTileStock(spec, spec.piecesPerBox);
  if (!proj) return null;
  const unitSym = spec.dimensionUnit === 'in' ? '"' : ` ${spec.dimensionUnit}`;
  const rateText =
    spec.sellingSqftPrice !== null && spec.sellingSqftPrice !== undefined
      ? ` · ৳${spec.sellingSqftPrice}/Sqft`
      : '';
  return `${spec.length}×${spec.width}${unitSym} · ${spec.piecesPerBox} Pcs/${proj.boxUnitName} = ${proj.sqftPerBoxDisplay} Sqft/${proj.boxUnitName} (${proj.sqftPerPieceDisplay} Sqft/Pc)${rateText}`;
}
