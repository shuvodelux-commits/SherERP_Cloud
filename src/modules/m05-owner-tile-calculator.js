/**
 * M05/M06 Owner Live Tile Square-Feet (Sqft) Calculator & Validator.
 * Reuses the exact BigInt rational engine in src/modules/tile-quantity-contract.js
 * so live Shop D1 Products, POS V2 Sales, and Quotations never suffer float drift.
 */
import { resolveTileQuantity, priceTileQuantity } from './tile-quantity-contract.js';

const POS_DEC_RE = /^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,6})?$/u;
const DIMENSION_UNITS = new Set(['in', 'cm', 'mm']);
const COVERAGE_POLICIES = new Set(['nominal', 'manufacturer']);
const FULFILLMENTS = new Set(['loose', 'box-only']);
const PRICING_UNITS = new Set(['Sqft', 'Box', 'Pcs']);

function cleanDecimalText(raw, { positive = false, maxDecimals = 6 } = {}) {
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

function toPaisaNullable(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || n < 0 || n > 99_999_999_999) return undefined;
  return Math.round(n * 100);
}

function paisaToDecimalText(paisa) {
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
export function applyWastageExact(requestedSqftText, wastagePctText = '0') {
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

export function normalizeOwnerTileSpec(raw, baseUnit = 'Pcs') {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('Invalid tileSpec payload.');
  }
  if (raw.enabled === false) return null;

  const unitLower = String(baseUnit || '').trim().toLowerCase();
  if (unitLower && unitLower !== 'pcs' && unitLower !== 'pc' && unitLower !== 'piece' && unitLower !== 'pieces') {
    throw new TypeError('Tile products must use Pcs as their base stock unit.');
  }

  const lengthText = cleanDecimalText(raw.length ?? raw.lengthText, { positive: true, maxDecimals: 6 });
  const widthText = cleanDecimalText(raw.width ?? raw.widthText, { positive: true, maxDecimals: 6 });
  if (!lengthText || !widthText) {
    throw new TypeError('Tile length and width must be positive decimals.');
  }

  const dimensionUnit = String(raw.dimensionUnit || 'in').trim().toLowerCase();
  if (!DIMENSION_UNITS.has(dimensionUnit)) {
    throw new TypeError('Tile dimensionUnit must be in, cm, or mm.');
  }

  const piecesPerBox = Number(raw.piecesPerBox);
  if (!Number.isSafeInteger(piecesPerBox) || piecesPerBox < 1) {
    throw new TypeError('Tile piecesPerBox must be a positive whole number.');
  }

  const boxUnitName = String(raw.boxUnitName || 'Box').trim() || 'Box';
  if (boxUnitName.length > 40 || boxUnitName.toLowerCase() === 'pcs') {
    throw new TypeError('Tile boxUnitName must be 1–40 characters and distinct from Pcs.');
  }

  const coveragePolicy = String(raw.coveragePolicy || 'nominal').trim().toLowerCase();
  if (!COVERAGE_POLICIES.has(coveragePolicy)) {
    throw new TypeError('Tile coveragePolicy must be nominal or manufacturer.');
  }

  let manufacturerSqftPerBoxText = '';
  if (raw.manufacturerSqftPerBox !== undefined && raw.manufacturerSqftPerBox !== null && String(raw.manufacturerSqftPerBox).trim() !== '') {
    const parsedMfr = cleanDecimalText(raw.manufacturerSqftPerBox, { positive: true, maxDecimals: 6 });
    if (!parsedMfr) throw new TypeError('manufacturerSqftPerBox must be a positive decimal.');
    manufacturerSqftPerBoxText = parsedMfr;
  }
  if (coveragePolicy === 'manufacturer' && !manufacturerSqftPerBoxText) {
    throw new TypeError('manufacturerSqftPerBox is required when coveragePolicy is manufacturer.');
  }

  const defaultFulfillment = String(raw.defaultFulfillment || 'loose').trim().toLowerCase();
  if (!FULFILLMENTS.has(defaultFulfillment)) {
    throw new TypeError('defaultFulfillment must be loose or box-only.');
  }

  const sellingPricingUnit = String(raw.sellingPricingUnit || 'Sqft').trim();
  const purchasePricingUnit = String(raw.purchasePricingUnit || 'Sqft').trim();
  if (!PRICING_UNITS.has(sellingPricingUnit) || !PRICING_UNITS.has(purchasePricingUnit)) {
    throw new TypeError('Tile pricing unit must be Sqft, Box, or Pcs.');
  }

  const sellingSqftPricePaisa = raw.sellingSqftPricePaisa !== undefined
    ? (raw.sellingSqftPricePaisa === null ? null : (Number.isSafeInteger(raw.sellingSqftPricePaisa) && raw.sellingSqftPricePaisa >= 0 ? raw.sellingSqftPricePaisa : undefined))
    : toPaisaNullable(raw.sellingSqftPrice);
  const purchaseSqftPricePaisa = raw.purchaseSqftPricePaisa !== undefined
    ? (raw.purchaseSqftPricePaisa === null ? null : (Number.isSafeInteger(raw.purchaseSqftPricePaisa) && raw.purchaseSqftPricePaisa >= 0 ? raw.purchaseSqftPricePaisa : undefined))
    : toPaisaNullable(raw.purchaseSqftPrice);

  if (sellingSqftPricePaisa === undefined || purchaseSqftPricePaisa === undefined) {
    throw new TypeError('Tile Sqft price must be a non-negative number.');
  }

  return {
    enabled: true,
    length: lengthText,
    width: widthText,
    dimensionUnit,
    piecesPerBox,
    boxUnitName,
    coveragePolicy,
    manufacturerSqftPerBox: manufacturerSqftPerBoxText || null,
    defaultFulfillment,
    sellingPricingUnit,
    purchasePricingUnit,
    sellingSqftPricePaisa,
    purchaseSqftPricePaisa,
    sellingSqftPrice: sellingSqftPricePaisa !== null ? Number((sellingSqftPricePaisa / 100).toFixed(2)) : null,
    purchaseSqftPrice: purchaseSqftPricePaisa !== null ? Number((purchaseSqftPricePaisa / 100).toFixed(2)) : null,
  };
}

export function formatTileSpecRow(row) {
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
    dimensionUnit: String(row.dimension_unit || 'in'),
    piecesPerBox: Number(row.pieces_per_box),
    boxUnitName: String(row.box_unit_name || 'Box'),
    coveragePolicy: String(row.coverage_policy || 'nominal'),
    manufacturerSqftPerBox: row.manufacturer_sqft_per_box_text ? String(row.manufacturer_sqft_per_box_text) : null,
    defaultFulfillment: String(row.default_fulfillment || 'loose'),
    sellingPricingUnit: String(row.selling_pricing_unit || 'Sqft'),
    purchasePricingUnit: String(row.purchase_pricing_unit || 'Sqft'),
    sellingSqftPricePaisa: sellPaisa,
    purchaseSqftPricePaisa: buyPaisa,
    sellingSqftPrice: sellPaisa !== null ? Number((sellPaisa / 100).toFixed(2)) : null,
    purchaseSqftPrice: buyPaisa !== null ? Number((buyPaisa / 100).toFixed(2)) : null,
  };
}

function toContractConfig(productId, spec) {
  const cfg = {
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

export function projectOwnerTileStock(productId, spec, stockMicro) {
  if (!spec || !spec.enabled) return null;
  const cfg = toContractConfig(productId, spec);
  const oneBox = resolveTileQuantity(cfg, { mode: 'pack', boxes: '1', extraPieces: '0' });
  const onePc = resolveTileQuantity(cfg, { mode: 'pack', boxes: '0', extraPieces: '1' });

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
  const resolved = resolveTileQuantity(cfg, { mode: 'pack', boxes: '0', extraPieces: String(absPieces) });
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
export function computeOwnerTileLine(productId, spec, tileRequest, fallbackRatePaisa = null) {
  if (!spec || !spec.enabled) {
    throw new TypeError('Tile spec is not configured for this product.');
  }
  if (!tileRequest || typeof tileRequest !== 'object' || Array.isArray(tileRequest)) {
    throw new TypeError('Invalid tileRequest.');
  }

  const mode = String(tileRequest.mode || 'area').trim().toLowerCase();
  const pricingUnit = String(tileRequest.pricingUnit || spec.sellingPricingUnit || 'Sqft').trim();
  if (!PRICING_UNITS.has(pricingUnit)) {
    throw new TypeError('Unsupported tile pricingUnit.');
  }

  let ratePaisa = null;
  if (tileRequest.unitRatePaisa !== undefined && tileRequest.unitRatePaisa !== null) {
    if (!Number.isSafeInteger(tileRequest.unitRatePaisa) || tileRequest.unitRatePaisa < 0) {
      throw new TypeError('Invalid tile unitRatePaisa.');
    }
    ratePaisa = tileRequest.unitRatePaisa;
  } else if (tileRequest.unitRate !== undefined && tileRequest.unitRate !== null && String(tileRequest.unitRate).trim() !== '') {
    const parsed = toPaisaNullable(tileRequest.unitRate);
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
  let contractRequest;
  let requestedSqft = null;
  let wastagePct = '0';
  let effectiveRequestedSqft = null;
  let fulfillment = null;

  if (mode === 'area') {
    const rawReq = cleanDecimalText(tileRequest.requestedSqft, { positive: true, maxDecimals: 6 });
    if (!rawReq) throw new TypeError('requestedSqft must be a positive decimal.');
    requestedSqft = rawReq;
    const rawWastage = tileRequest.wastagePct !== undefined && tileRequest.wastagePct !== null && String(tileRequest.wastagePct).trim() !== ''
      ? cleanDecimalText(tileRequest.wastagePct, { positive: false, maxDecimals: 2 })
      : '0';
    if (rawWastage === null) throw new TypeError('wastagePct must be a valid non-negative decimal.');
    wastagePct = rawWastage;
    effectiveRequestedSqft = applyWastageExact(requestedSqft, wastagePct);
    fulfillment = String(tileRequest.fulfillment || spec.defaultFulfillment || 'loose').trim().toLowerCase();
    if (!FULFILLMENTS.has(fulfillment)) throw new TypeError('fulfillment must be loose or box-only.');
    contractRequest = {
      mode: 'area',
      requestedSqft: effectiveRequestedSqft,
      fulfillment,
    };
  } else if (mode === 'pack') {
    const boxesNum = tileRequest.boxes === undefined || tileRequest.boxes === null || tileRequest.boxes === '' ? 0 : Number(tileRequest.boxes);
    const extraNum = tileRequest.extraPieces === undefined || tileRequest.extraPieces === null || tileRequest.extraPieces === '' ? 0 : Number(tileRequest.extraPieces);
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

  const priced = priceTileQuantity(cfg, contractRequest, pricingUnit, paisaToDecimalText(ratePaisa));
  const pieces = Number(priced.quantity.pieces);
  const qtyMicro = pieces * 1_000_000;
  const lineTotalPaisa = Number(priced.lineAmountMinor);
  const effectiveUnitPricePerPiecePaisa = pieces > 0 ? Math.round(lineTotalPaisa / pieces) : 0;

  const snapshot = {
    mode,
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
    pricingUnit,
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
