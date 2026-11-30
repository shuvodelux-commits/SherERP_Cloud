import { ApiError } from './errors.ts';
import { requestJson } from './http.ts';
import { decodeProduct, type ServerProduct } from './products.ts';
import type { ServerSimpleProductCreateInput } from './product-create.ts';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ULID_PATTERN = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_IMAGE_BYTES = 144 * 1024;
const MAX_PRICE_MINOR = 90_000_000_000_000;
const MAX_QTY_MILLI = 90_000_000_000_000;

export type ProductType = 'STANDARD' | 'SERVICE' | 'BUNDLE' | 'DIGITAL';
export type ProductImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ServerProductUnitProfile {
  id: string;
  unitId: string;
  unitName: string;
  unitSymbol: string | null;
  level: number;
  conversionToBaseMilli: number;
  sellingPriceMinor: number;
  purchasePriceMinor?: number;
  barcode: string | null;
  isDefaultSale: boolean;
  isDefaultPurchase: boolean;
}

export interface ServerRichProduct extends ServerProduct {
  nameBn: string | null;
  productType: ProductType;
  unitProfiles: ServerProductUnitProfile[];
}

export interface ServerRichProductEnvelope {
  data: ServerRichProduct;
}

export interface ProductUnitProfileWriteInput {
  unitId: string;
  level: number;
  conversionToBaseMilli: number;
  sellingPriceMinor: number;
  purchasePriceMinor?: number;
  barcode: string | null;
  isDefaultSale: boolean;
  isDefaultPurchase: boolean;
}

export interface ServerRichProductCreateInput extends ServerSimpleProductCreateInput {
  nameBn: string | null;
  productType: ProductType;
  unitProfiles: ProductUnitProfileWriteInput[];
}

export interface ServerRichProductUpdateInput extends Omit<ServerRichProductCreateInput, 'purchasePriceMinor'> {
  purchasePriceMinor?: number;
  version: number;
}

export interface ServerImportProductRow {
  name: string;
  nameBn: string | null;
  sku: string | null;
  barcode: string | null;
  categoryName: string | null;
  brandName: string | null;
  baseUnitName: string;
  purchasePriceMinor: number;
  sellingPriceMinor: number;
  minStockQty: number;
  openingStockQty: number;
}

export interface ServerImportBatchReceipt {
  importedCount: number;
  createdCategories: number;
  createdBrands: number;
  createdUnits: number;
  openingStockValueMinor?: number;
  productIds: string[];
}

export interface ServerImportBatchEnvelope {
  data: ServerImportBatchReceipt;
}

function invalid(message = 'Invalid rich product or import contract'): never {
  throw new ApiError('protocol', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID_PATTERN.test(value);
}

function isSafeNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafePosInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const BANGLA_DIGITS: Record<string, string> = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

function normalizeNumericInput(raw: string): string {
  const ascii = raw
    .trim()
    .replace(/[০-৯]/g, (d) => BANGLA_DIGITS[d] ?? d)
    .replace(/,/g, '');
  return ascii.startsWith('.') ? `0${ascii}` : ascii;
}

/** Generates a valid Crockford Base32 ULID using WebCrypto randomness. */
export function generateClientUlid(nowMs = Date.now()): string {
  let time = Math.max(0, Math.floor(nowMs));
  let timePart = '';
  for (let i = 0; i < 10; i += 1) {
    timePart = CROCKFORD[time % 32] + timePart;
    time = Math.floor(time / 32);
  }
  const randomBytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(randomBytes);
  // Encode 80 random bits into 16 base32 chars
  let randPart = '';
  let buffer = 0;
  let bitsLeft = 0;
  for (let i = 0; i < randomBytes.length; i += 1) {
    buffer = (buffer << 8) | randomBytes[i];
    bitsLeft += 8;
    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      randPart += CROCKFORD[(buffer >> bitsLeft) & 31];
    }
  }
  return `${timePart}${randPart.slice(0, 16)}`;
}

/**
 * Exact string-based decimal parser (no float multiplication).
 * Converts a taka string (English or Bangla digits, up to 2 fractional digits) into integer poisha (x100).
 */
export function parseTakaToPoisha(raw: string): number | null {
  const cleaned = normalizeNumericInput(raw);
  if (cleaned === '') return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const whole = BigInt(match[1]);
  const frac = BigInt((match[2] ?? '').padEnd(2, '0'));
  const total = whole * 100n + frac;
  if (total > BigInt(MAX_PRICE_MINOR)) return null;
  return Number(total);
}

/**
 * Exact string-based decimal parser (no float multiplication).
 * Converts a quantity string (English or Bangla digits, up to 3 fractional digits) into integer milli-units (x1000).
 */
export function parseQtyToMilli(raw: string): number | null {
  const cleaned = normalizeNumericInput(raw);
  if (cleaned === '') return null;
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(cleaned);
  if (!match) return null;
  const whole = BigInt(match[1]);
  const frac = BigInt((match[2] ?? '').padEnd(3, '0'));
  const total = whole * 1000n + frac;
  if (total > BigInt(MAX_QTY_MILLI)) return null;
  return Number(total);
}

export function formatPoishaAsInput(minor: number): string {
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const sign = minor < 0 ? '-' : '';
  return frac === 0 ? `${sign}${whole}` : `${sign}${whole}.${String(frac).padStart(2, '0')}`;
}

export function formatMilliAsInput(milli: number): string {
  const abs = Math.abs(milli);
  const whole = Math.floor(abs / 1000);
  const frac = abs % 1000;
  const sign = milli < 0 ? '-' : '';
  if (frac === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
}

function decodeUnitProfile(raw: unknown): ServerProductUnitProfile {
  if (!isRecord(raw)) return invalid();
  const required = [
    'id',
    'unitId',
    'unitName',
    'unitSymbol',
    'level',
    'conversionToBaseMilli',
    'sellingPriceMinor',
    'barcode',
    'isDefaultSale',
    'isDefaultPurchase',
  ];
  const allowed = new Set([...required, 'purchasePriceMinor']);
  if (!required.every((k) => Object.prototype.hasOwnProperty.call(raw, k))) return invalid();
  if (!Object.keys(raw).every((k) => allowed.has(k))) return invalid();
  if (
    !isUlid(raw.id) ||
    !isUlid(raw.unitId) ||
    typeof raw.unitName !== 'string' ||
    !(raw.unitSymbol === null || typeof raw.unitSymbol === 'string') ||
    !isSafeNonNegInt(raw.level) ||
    !isSafePosInt(raw.conversionToBaseMilli) ||
    !isSafeNonNegInt(raw.sellingPriceMinor) ||
    !(raw.barcode === null || typeof raw.barcode === 'string') ||
    typeof raw.isDefaultSale !== 'boolean' ||
    typeof raw.isDefaultPurchase !== 'boolean'
  ) {
    return invalid();
  }
  if (
    Object.prototype.hasOwnProperty.call(raw, 'purchasePriceMinor') &&
    !isSafeNonNegInt(raw.purchasePriceMinor)
  ) {
    return invalid();
  }
  return raw as unknown as ServerProductUnitProfile;
}

export function decodeRichProduct(raw: unknown): ServerRichProductEnvelope {
  if (!isRecord(raw) || Object.keys(raw).length !== 1 || !isRecord(raw.data)) return invalid();
  const data = raw.data;
  if (
    !Object.prototype.hasOwnProperty.call(data, 'nameBn') ||
    !Object.prototype.hasOwnProperty.call(data, 'productType') ||
    !Object.prototype.hasOwnProperty.call(data, 'unitProfiles')
  ) {
    return invalid();
  }
  if (!(data.nameBn === null || typeof data.nameBn === 'string')) return invalid();
  if (
    data.productType !== 'STANDARD' &&
    data.productType !== 'SERVICE' &&
    data.productType !== 'BUNDLE' &&
    data.productType !== 'DIGITAL'
  ) {
    return invalid();
  }
  if (!Array.isArray(data.unitProfiles)) return invalid();
  const profiles = data.unitProfiles.map(decodeUnitProfile);

  // Verify the strict base ServerProduct fields via decodeProduct
  const { nameBn: _nb, productType: _pt, unitProfiles: _up, ...baseCandidate } = data;
  const decodedBase = decodeProduct({ data: baseCandidate });
  return {
    data: {
      ...decodedBase.data,
      nameBn: data.nameBn,
      productType: data.productType,
      unitProfiles: profiles,
    },
  };
}

export function decodeImportBatchReceipt(raw: unknown): ServerImportBatchEnvelope {
  if (!isRecord(raw) || Object.keys(raw).length !== 1 || !isRecord(raw.data)) return invalid();
  const data = raw.data;
  const required = ['importedCount', 'createdCategories', 'createdBrands', 'createdUnits', 'productIds'];
  const allowed = new Set([...required, 'openingStockValueMinor']);
  if (!required.every((k) => Object.prototype.hasOwnProperty.call(data, k))) return invalid();
  if (!Object.keys(data).every((k) => allowed.has(k))) return invalid();
  if (
    !isSafeNonNegInt(data.importedCount) ||
    !isSafeNonNegInt(data.createdCategories) ||
    !isSafeNonNegInt(data.createdBrands) ||
    !isSafeNonNegInt(data.createdUnits) ||
    !Array.isArray(data.productIds) ||
    !data.productIds.every(isUlid)
  ) {
    return invalid();
  }
  if (
    Object.prototype.hasOwnProperty.call(data, 'openingStockValueMinor') &&
    !isSafeNonNegInt(data.openingStockValueMinor)
  ) {
    return invalid();
  }
  return raw as unknown as ServerImportBatchEnvelope;
}

function withTimeoutSignal(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { controller: AbortController; cleanup: () => void } {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) invalid();
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = globalThis.setTimeout(abort, timeoutMs);
  return {
    controller,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    },
  };
}

export async function readRichProduct(
  accessToken: string,
  productId: string,
  signal?: AbortSignal,
  timeoutMs = 12_000,
): Promise<ServerRichProductEnvelope> {
  if (!isUlid(productId)) invalid();
  const { controller, cleanup } = withTimeoutSignal(signal, timeoutMs);
  try {
    return await requestJson(
      {
        method: 'GET',
        path: `/api/v1/products/${productId}/rich`,
        accessToken,
        signal: controller.signal,
      },
      decodeRichProduct,
    );
  } finally {
    cleanup();
  }
}

export async function createRichProduct(
  accessToken: string,
  operationId: string,
  input: ServerRichProductCreateInput,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<ServerRichProductEnvelope> {
  if (!isUlid(operationId)) invalid();
  const { controller, cleanup } = withTimeoutSignal(signal, timeoutMs);
  try {
    return await requestJson(
      {
        method: 'POST',
        path: '/api/v1/products/rich',
        accessToken,
        operationId,
        body: input,
        signal: controller.signal,
      },
      decodeRichProduct,
    );
  } finally {
    cleanup();
  }
}

export async function updateRichProduct(
  accessToken: string,
  productId: string,
  input: ServerRichProductUpdateInput,
  signal?: AbortSignal,
  timeoutMs = 15_000,
): Promise<ServerRichProductEnvelope> {
  if (!isUlid(productId)) invalid();
  const { controller, cleanup } = withTimeoutSignal(signal, timeoutMs);
  try {
    return await requestJson(
      {
        method: 'PATCH',
        path: `/api/v1/products/${productId}/rich`,
        accessToken,
        body: input,
        signal: controller.signal,
      },
      decodeRichProduct,
    );
  } finally {
    cleanup();
  }
}

export async function importProductsBatch(
  accessToken: string,
  operationId: string,
  items: ServerImportProductRow[],
  businessDate?: string,
  signal?: AbortSignal,
  timeoutMs = 30_000,
): Promise<ServerImportBatchEnvelope> {
  if (!isUlid(operationId) || items.length === 0 || items.length > 500) invalid();
  const { controller, cleanup } = withTimeoutSignal(signal, timeoutMs);
  try {
    return await requestJson(
      {
        method: 'POST',
        path: '/api/v1/products/import',
        accessToken,
        operationId,
        body: businessDate ? { businessDate, items } : { items },
        signal: controller.signal,
      },
      decodeImportBatchReceipt,
    );
  } finally {
    cleanup();
  }
}

function matchesBinaryImageSignature(mime: ProductImageMime, bytes: Uint8Array): boolean {
  if (mime === 'image/png') {
    return (
      bytes.length >= 16 &&
      bytes[0] === 137 &&
      bytes[1] === 80 &&
      bytes[2] === 78 &&
      bytes[3] === 71 &&
      bytes[4] === 13 &&
      bytes[5] === 10 &&
      bytes[6] === 26 &&
      bytes[7] === 10 &&
      bytes[12] === 73 &&
      bytes[13] === 72 &&
      bytes[14] === 68 &&
      bytes[15] === 82
    );
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  }
  return (
    bytes.length >= 12 &&
    bytes[0] === 82 &&
    bytes[1] === 73 &&
    bytes[2] === 70 &&
    bytes[3] === 70 &&
    bytes[8] === 87 &&
    bytes[9] === 69 &&
    bytes[10] === 66 &&
    bytes[11] === 80
  );
}

export async function readProductImageBytes(
  accessToken: string,
  productId: string,
  signal?: AbortSignal,
  timeoutMs = 12_000,
): Promise<{ mime: ProductImageMime; bytes: Uint8Array<ArrayBuffer> }> {
  if (typeof accessToken !== 'string' || !accessToken || /\s/.test(accessToken) || !isUlid(productId)) {
    invalid();
  }
  const origin = globalThis.window?.location?.origin ?? globalThis.location?.origin;
  if (!origin) invalid();
  const url = new URL(`/api/v1/products/${productId}/image`, origin);
  if (url.origin !== origin) invalid();

  const { controller, cleanup } = withTimeoutSignal(signal, timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
    } catch {
      throw new ApiError('network', 'Could not load product image');
    }
    if (!response.ok) {
      throw new ApiError('http', `Failed to load product image (HTTP ${response.status})`, {
        status: response.status,
      });
    }
    const contentType = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIMES.has(contentType)) invalid('Unsupported product image MIME');
    const mime = contentType as ProductImageMime;
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch {
      throw new ApiError('network', 'Could not load product image');
    }
    if (controller.signal.aborted) {
      throw new ApiError('network', 'Product image request cancelled');
    }
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES || !matchesBinaryImageSignature(mime, bytes)) {
      invalid('Product image bytes failed verification');
    }
    return { mime, bytes };
  } finally {
    cleanup();
  }
}

/** RFC-4180 CSV line splitter supporting quoted cells and escaped double quotes. */
function splitCsvRecords(raw: string): { rows: string[][]; unterminatedQuote: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (raw[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return {
    rows: rows.filter((r) => r.some((c) => c.trim().length > 0)),
    unterminatedQuote: inQuotes,
  };
}

const MAX_IMPORT_ROWS = 500;

export function parseProductsCsv(csvText: string): {
  items: ServerImportProductRow[];
  errors: string[];
} {
  const { rows: records, unterminatedQuote } = splitCsvRecords(csvText.replace(/^\uFEFF/, ''));
  if (unterminatedQuote) {
    return { items: [], errors: ['CSV contains an unterminated quoted cell (").'] };
  }
  if (records.length < 2) {
    return { items: [], errors: ['CSV must include a header row and at least one product row.'] };
  }
  if (records.length - 1 > MAX_IMPORT_ROWS) {
    return {
      items: [],
      errors: [`CSV exceeds the maximum batch limit of ${MAX_IMPORT_ROWS} products (${records.length - 1} rows found).`],
    };
  }

  const headers = records[0].map((h) => h.trim().toLowerCase().replace(/[\s_-]+/g, ''));
  const colIndex = (aliases: readonly string[]): number =>
    headers.findIndex((h) => aliases.includes(h));

  const idxName = colIndex(['name', 'productname', 'title']);
  if (idxName < 0) {
    return { items: [], errors: ['Missing required "name" column in CSV header.'] };
  }
  const idxNameBn = colIndex(['namebn', 'banglaname', 'bnname']);
  const idxSku = colIndex(['sku', 'code']);
  const idxBarcode = colIndex(['barcode', 'ean']);
  const idxCategory = colIndex(['category', 'categoryname']);
  const idxBrand = colIndex(['brand', 'brandname']);
  const idxUnit = colIndex(['unit', 'baseunit', 'baseunitname']);
  const idxPurchase = colIndex(['purchaseprice', 'buyprice', 'cost', 'purchase']);
  const idxSelling = colIndex(['sellingprice', 'saleprice', 'price', 'selling']);
  const idxMinStock = colIndex(['minstock', 'minstockqty', 'reorderlevel']);
  const idxOpening = colIndex(['openingstock', 'openingstockqty', 'stock', 'qty']);

  const items: ServerImportProductRow[] = [];
  const errors: string[] = [];
  const seenSkus = new Set<string>();
  const seenBarcodes = new Set<string>();

  for (let r = 1; r < records.length; r += 1) {
    const row = records[r];
    const lineNo = r + 1;
    const cell = (idx: number): string => (idx >= 0 ? (row[idx] ?? '').trim() : '');

    const name = cell(idxName);
    if (!name || name.length > 200) {
      errors.push(`Row ${lineNo}: product name must be 1–200 characters.`);
      continue;
    }

    const sku = cell(idxSku) || null;
    const barcode = cell(idxBarcode) || null;
    if (sku) {
      const skuNorm = sku.toLowerCase();
      if (seenSkus.has(skuNorm)) {
        errors.push(`Row ${lineNo} (${name}): duplicate SKU "${sku}" in CSV batch.`);
        continue;
      }
      seenSkus.add(skuNorm);
    }
    if (barcode) {
      const bcNorm = barcode.toLowerCase();
      if (seenBarcodes.has(bcNorm)) {
        errors.push(`Row ${lineNo} (${name}): duplicate barcode "${barcode}" in CSV batch.`);
        continue;
      }
      seenBarcodes.add(bcNorm);
    }

    const buyRaw = cell(idxPurchase);
    const sellRaw = cell(idxSelling);
    const minRaw = cell(idxMinStock);
    const openRaw = cell(idxOpening);

    const purchasePriceMinor = buyRaw === '' ? 0 : parseTakaToPoisha(buyRaw);
    const sellingPriceMinor = sellRaw === '' ? 0 : parseTakaToPoisha(sellRaw);
    const minStockQty = minRaw === '' ? 0 : parseQtyToMilli(minRaw);
    const openingStockQty = openRaw === '' ? 0 : parseQtyToMilli(openRaw);

    if (purchasePriceMinor === null) {
      errors.push(`Row ${lineNo} (${name}): invalid purchase price "${buyRaw}".`);
      continue;
    }
    if (sellingPriceMinor === null) {
      errors.push(`Row ${lineNo} (${name}): invalid selling price "${sellRaw}".`);
      continue;
    }
    if (minStockQty === null) {
      errors.push(`Row ${lineNo} (${name}): invalid min stock "${minRaw}".`);
      continue;
    }
    if (openingStockQty === null) {
      errors.push(`Row ${lineNo} (${name}): invalid opening stock "${openRaw}".`);
      continue;
    }

    items.push({
      name,
      nameBn: cell(idxNameBn) || null,
      sku,
      barcode,
      categoryName: cell(idxCategory) || null,
      brandName: cell(idxBrand) || null,
      baseUnitName: cell(idxUnit) || 'Piece',
      purchasePriceMinor,
      sellingPriceMinor,
      minStockQty,
      openingStockQty,
    });
  }

  return { items, errors };
}
