/**
 * Shared M05 Product unit display metadata, multi-unit chain validator,
 * compound stock formatter ("1 Box 5 pcs"), and compound quantity resolver.
 * Source parity: hisabiq_ui/src/data/productUnits.ts & src/utils/units.ts.
 */

const PRICE_RE = /^\d{1,10}(?:\.\d{1,2})?$/;
const AREA_RE = /^(?:(?:0|[1-9]\d{0,6})(?:\.\d{1,4})?|\.\d{1,4})$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SHORT_NAME_RE = /^[^\s]{1,8}$/u;
const SQFT_RE = /^(?:sqft|sq\.?\s*ft|square\s*feet)$/i;

export const DEFAULT_UNIT_OPTIONS = Object.freeze([
  Object.freeze({ name: 'Piece', nameBn: 'পিস', shortName: 'pcs', aliases: Object.freeze(['Pcs', 'Pieces', 'pc']) }),
  Object.freeze({ name: 'Box', nameBn: 'বক্স', shortName: 'Box', aliases: Object.freeze(['Boxes', 'Bx']) }),
  Object.freeze({ name: 'Carton', nameBn: 'কার্টন', shortName: 'CT', aliases: Object.freeze(['Cartons', 'Ctn']) }),
  Object.freeze({ name: 'Dozen', nameBn: 'ডজন', shortName: 'Dz', aliases: Object.freeze(['Doz']) }),
  Object.freeze({ name: 'Kilogram', nameBn: 'কেজি', shortName: 'Kg', aliases: Object.freeze(['KG', 'Kilo']) }),
  Object.freeze({ name: 'Feet', nameBn: 'ফুট', shortName: 'Ft', aliases: Object.freeze(['Foot']) }),
  Object.freeze({ name: 'Bag', nameBn: 'বস্তা', shortName: 'Bag', aliases: Object.freeze(['Bags']) }),
  Object.freeze({ name: 'Coil', nameBn: 'কয়েল', shortName: 'Coil', aliases: Object.freeze([]) }),
  Object.freeze({ name: 'Pair', nameBn: 'জোড়া', shortName: 'Pair', aliases: Object.freeze(['Pairs']) }),
  Object.freeze({ name: 'Litre', nameBn: 'লিটার', shortName: 'L', aliases: Object.freeze(['Liter', 'Ltr']) }),
  Object.freeze({ name: 'Meter', nameBn: 'মিটার', shortName: 'm', aliases: Object.freeze(['Metre', 'Mtr']) }),
  Object.freeze({ name: 'Gauge', nameBn: 'গেজ', shortName: 'Gg', aliases: Object.freeze([]) }),
  Object.freeze({ name: 'Gira', nameBn: 'গিরা', shortName: 'Gira', aliases: Object.freeze([]) }),
  Object.freeze({ name: 'Set', nameBn: 'সেট', shortName: 'Set', aliases: Object.freeze(['Sets']) }),
  Object.freeze({ name: 'Packet', nameBn: 'প্যাকেট', shortName: 'Pkt', aliases: Object.freeze(['Pack']) }),
  Object.freeze({ name: 'Sqft', nameBn: 'বর্গফুট', shortName: 'Sqft', aliases: Object.freeze(['Sq.ft']) }),
]);

export function cleanSafeText(value, max = 120) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  if (value.length > max || CONTROL_RE.test(value)) return null;
  return value.trim();
}

export function validateUnitShortName(shortName) {
  if (shortName === undefined || shortName === null || shortName === '') return '';
  if (typeof shortName !== 'string' || CONTROL_RE.test(shortName)) return null;
  const trimmed = shortName.trim();
  if (!trimmed) return '';
  return SHORT_NAME_RE.test(trimmed) ? trimmed : null;
}

export function resolveUnitDisplayMeta(unitName, unitMetaMap = null) {
  const raw = typeof unitName === 'string' ? unitName.trim() : '';
  if (!raw) return { name: '', nameBn: '', shortName: '' };
  const key = raw.toLowerCase();
  if (unitMetaMap instanceof Map) {
    const custom = unitMetaMap.get(key);
    if (custom) {
      return {
        name: custom.name || raw,
        nameBn: custom.nameBn || '',
        shortName: custom.shortName || custom.name || raw,
      };
    }
  } else if (unitMetaMap && typeof unitMetaMap === 'object') {
    const custom = unitMetaMap[key] || unitMetaMap[raw];
    if (custom) {
      return {
        name: custom.name || raw,
        nameBn: custom.nameBn || '',
        shortName: custom.shortName || custom.name || raw,
      };
    }
  }
  const matched = DEFAULT_UNIT_OPTIONS.find(opt =>
    opt.name.toLowerCase() === key ||
    opt.shortName.toLowerCase() === key ||
    opt.aliases.some(a => a.toLowerCase() === key)
  );
  if (matched) {
    return { name: raw, nameBn: matched.nameBn, shortName: matched.shortName };
  }
  return { name: raw, nameBn: '', shortName: raw };
}

/**
 * Validate and normalize a product's multi-unit conversion chain against baseUnitName.
 * Returns null if input is null/empty; throws RangeError on invalid chain/cycles/prices.
 */
export function normalizeUnitConfig(raw, baseUnitName) {
  if (raw === null || raw === undefined || raw === '') return null;
  const parsed = typeof raw === 'string' ? (() => {
    try { return JSON.parse(raw); } catch { throw new RangeError('Invalid unit configuration JSON.'); }
  })() : raw;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RangeError('Unit configuration must be an object.');
  }

  const base = cleanSafeText(baseUnitName, 80);
  if (!base) throw new RangeError('Base unit name is required.');
  const baseKey = base.toLowerCase();

  const rawConvs = Array.isArray(parsed.conversions) ? parsed.conversions : [];
  if (rawConvs.length > 4) throw new RangeError('At most 4 conversion tiers are supported.');

  const factors = new Map([[baseKey, 1]]);
  const canonicalNames = new Map([[baseKey, base]]);
  const normalized = [];

  for (let i = 0; i < rawConvs.length; i++) {
    const c = rawConvs[i];
    if (!c || typeof c !== 'object') throw new RangeError('Invalid conversion entry.');
    const unitName = cleanSafeText(c.unitName, 80);
    const relationUnitName = cleanSafeText(c.relationUnitName || base, 80);
    const qtyNum = Number(c.relationQty);
    if (!unitName || SQFT_RE.test(unitName)) {
      throw new RangeError('Conversion unit name must be a valid physical pack unit.');
    }
    const uKey = unitName.toLowerCase();
    if (factors.has(uKey)) {
      throw new RangeError(`Duplicate or cyclic unit "${unitName}" in conversion chain.`);
    }
    if (!relationUnitName || !factors.has(relationUnitName.toLowerCase())) {
      throw new RangeError(`Relation unit "${relationUnitName || ''}" must reference base unit or an earlier conversion.`);
    }
    if (!Number.isSafeInteger(qtyNum) || qtyNum < 2 || qtyNum > 1_000_000) {
      throw new RangeError(`Conversion quantity for "${unitName}" must be a whole number between 2 and 1,000,000.`);
    }
    const parentFactor = factors.get(relationUnitName.toLowerCase());
    const factorToBase = parentFactor * qtyNum;
    if (!Number.isSafeInteger(factorToBase) || factorToBase > 10_000_000) {
      throw new RangeError(`Conversion factor for "${unitName}" is too large.`);
    }

    const buyOverride = cleanSafeText(c.purchasePriceOverride ?? '', 20);
    const sellOverride = cleanSafeText(c.sellingPriceOverride ?? '', 20);
    if (buyOverride === null || (buyOverride && !PRICE_RE.test(buyOverride))) {
      throw new RangeError(`Invalid purchase price override for "${unitName}".`);
    }
    if (sellOverride === null || (sellOverride && !PRICE_RE.test(sellOverride))) {
      throw new RangeError(`Invalid selling price override for "${unitName}".`);
    }

    factors.set(uKey, factorToBase);
    canonicalNames.set(uKey, unitName);
    normalized.push({
      unitName,
      relationQty: qtyNum,
      relationUnitName: canonicalNames.get(relationUnitName.toLowerCase()),
      factorToBase,
      purchasePriceOverride: buyOverride,
      sellingPriceOverride: sellOverride,
      sortOrder: i,
    });
  }

  let coverage = null;
  if (parsed.coverage && typeof parsed.coverage === 'object') {
    const areaRaw = cleanSafeText(String(parsed.coverage.areaPerPiece ?? ''), 20);
    if (areaRaw && AREA_RE.test(areaRaw) && Number(areaRaw) > 0) {
      coverage = { areaPerPiece: areaRaw, unit: 'Sqft' };
    } else if (areaRaw) {
      throw new RangeError('Coverage per piece must be a positive decimal up to 4 places.');
    }
  }

  if (normalized.length === 0 && !coverage) return null;

  const pickUnit = (val, fallback) => {
    const cleaned = cleanSafeText(val, 80);
    if (!cleaned) return fallback;
    const canon = canonicalNames.get(cleaned.toLowerCase());
    if (!canon) throw new RangeError(`Unit "${cleaned}" is not part of this product's unit chain.`);
    return canon;
  };

  const largest = normalized.length ? normalized[normalized.length - 1].unitName : base;
  return {
    stockViewUnit: pickUnit(parsed.stockViewUnit, largest),
    purchaseAnchorUnit: pickUnit(parsed.purchaseAnchorUnit, base),
    sellingAnchorUnit: pickUnit(parsed.sellingAnchorUnit, base),
    conversions: normalized,
    ...(coverage ? { coverage } : {}),
  };
}

/**
 * Format a numeric base quantity into compound units like "1 Box 5 pcs" or "1 CT 1 Box 5 pcs".
 * Mirrors hisabiq_ui/src/utils/units.ts#formatStock with integer-safe decomposition.
 */
export function formatCompoundStock(baseQty, { baseUnit = 'pcs', unitConfig = null, unitMetaMap = null } = {}) {
  const num = Number(baseQty);
  const safeQty = Number.isFinite(num) ? num : 0;
  const sign = safeQty < 0 ? '-' : '';
  const abs = Math.abs(safeQty);
  const symbolOf = name => resolveUnitDisplayMeta(name, unitMetaMap).shortName || name;
  const fmtNum = n => {
    const clean = Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : Number(n.toFixed(4));
    return clean.toLocaleString('en-IN');
  };

  const convs = Array.isArray(unitConfig?.conversions) ? unitConfig.conversions : [];
  if (!convs.length) {
    return `${sign}${fmtNum(abs)} ${symbolOf(baseUnit)}`;
  }

  // Chain ordered from largest factor down to base unit (factor 1)
  const tiers = [
    ...convs
      .filter(c => Number.isFinite(Number(c.factorToBase)) && Number(c.factorToBase) > 1)
      .map(c => ({ name: c.unitName, factor: Number(c.factorToBase) }))
      .sort((a, b) => b.factor - a.factor),
    { name: baseUnit, factor: 1 },
  ];

  const viewUnit = typeof unitConfig?.stockViewUnit === 'string' ? unitConfig.stockViewUnit.trim().toLowerCase() : '';
  let startIdx = 0;
  if (viewUnit) {
    const found = tiers.findIndex(t => t.name.toLowerCase() === viewUnit);
    if (found >= 0) startIdx = found;
  }

  let remainder = abs;
  const parts = [];
  for (const tier of tiers.slice(startIdx)) {
    if (tier.factor === 1) {
      const cleanRem = Math.abs(remainder - Math.round(remainder)) < 1e-9 ? Math.round(remainder) : Number(remainder.toFixed(4));
      if (cleanRem > 0 || parts.length === 0) {
        parts.push(`${fmtNum(cleanRem)} ${symbolOf(tier.name)}`);
      }
      remainder = 0;
    } else {
      const whole = Math.floor((remainder + 1e-9) / tier.factor);
      if (whole > 0) {
        parts.push(`${fmtNum(whole)} ${symbolOf(tier.name)}`);
        remainder = Number((remainder - whole * tier.factor).toPrecision(12));
        if (remainder < 0 && Math.abs(remainder) < 1e-9) remainder = 0;
      }
    }
  }

  return sign + (parts.join(' ') || `0 ${symbolOf(baseUnit)}`);
}

/**
 * Resolve compound unit parts (e.g. { Box: 1, Piece: 5 } or { Box: -1, Piece: -2 })
 * into an exact base-unit delta.
 */
export function resolveCompoundQuantityToBase(parts, { baseUnit = 'pcs', unitConfig = null } = {}) {
  if (!parts || typeof parts !== 'object' || Array.isArray(parts)) {
    throw new RangeError('Compound quantity parts must be an object.');
  }
  const factors = new Map([[String(baseUnit || '').trim().toLowerCase(), 1]]);
  for (const c of (unitConfig?.conversions || [])) {
    if (c?.unitName && Number(c.factorToBase) > 0) {
      factors.set(String(c.unitName).trim().toLowerCase(), Number(c.factorToBase));
    }
  }
  let total = 0;
  let seen = 0;
  for (const [unitName, rawVal] of Object.entries(parts)) {
    const factor = factors.get(String(unitName || '').trim().toLowerCase());
    if (!factor) throw new RangeError(`Unknown unit "${unitName}" for this product.`);
    const qty = Number(rawVal);
    if (!Number.isFinite(qty)) throw new RangeError(`Invalid quantity for "${unitName}".`);
    if (qty !== 0) seen++;
    total += qty * factor;
  }
  if (seen === 0 || !Number.isFinite(total)) {
    throw new RangeError('Provide at least one non-zero unit quantity.');
  }
  return Math.abs(total - Math.round(total)) < 1e-9 ? Math.round(total) : Number(total.toFixed(6));
}
