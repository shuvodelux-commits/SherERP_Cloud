/**
 * M01/M09 Pure, Zero-DOM ESC/POS Byte Encoder.
 *
 * Encodes 1-bit packed monochrome raster bitmaps into standard ESC/POS commands:
 * - ESC @ (0x1B 0x40) printer initialize
 * - GS v 0 (0x1D 0x76 0x30 0x00 xL xH yL yH <data>) sliced into <=255-row bands
 * - ESC d n (0x1B 0x64 n) feed lines
 * - Optional partial cut: GS V 66 0 (0x1D 0x56 0x42 0x00)
 * - Optional cash drawer kick: ESC p 0 25 250 (0x1B 0x70 0x00 0x19 0xFA)
 */

export const MAX_RASTER_BAND_HEIGHT = 255;

/** ESC @ — Initialize printer. */
export const ESC_INIT = Uint8Array.from([0x1b, 0x40]);

/** GS V 66 0 — Feed and partial cut. */
export const ESC_PARTIAL_CUT = Uint8Array.from([0x1d, 0x56, 0x42, 0x00]);

/** ESC p 0 25 250 — Kick RJ11 cash drawer pin 2 (50ms on, 500ms off). */
export const ESC_CASH_DRAWER_KICK = Uint8Array.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

export interface MonoBitmap {
  /** Pixel width (typically 384 for 58mm or 576 for 80mm). */
  readonly width: number;
  /** Pixel height in dot rows. */
  readonly height: number;
  /** Bytes per row: Math.ceil(width / 8). */
  readonly widthBytes: number;
  /** Packed 1-bit monochrome bytes (MSB-first, 1 = black dot, 0 = white). */
  readonly data: Uint8Array;
}

export interface EscPosJobOptions {
  /** Lines to feed after the bitmap (default 4). */
  readonly feedLines?: number;
  /** Append partial cut command (GS V 66 0). */
  readonly cut?: boolean;
  /** Append cash drawer kick command (ESC p 0 25 250). */
  readonly kickCashDrawer?: boolean;
  /** Maximum rows per GS v 0 band (default 255, clamped 1..255). */
  readonly maxBandHeight?: number;
}

/** Encodes `ESC d n` feed-n-lines command. */
export function encodeFeedLines(lines: number): Uint8Array {
  const n = Math.max(0, Math.min(255, Math.floor(Number.isFinite(lines) ? lines : 0)));
  return Uint8Array.from([0x1b, 0x64, n]);
}

/**
 * Encodes a single `GS v 0` raster bit-image band (`0x1D 0x76 0x30 0x00 xL xH yL yH <data>`).
 */
export function encodeRasterBand(
  widthBytes: number,
  bandHeight: number,
  bandData: Uint8Array,
): Uint8Array {
  if (!Number.isInteger(widthBytes) || widthBytes <= 0 || widthBytes > 0xffff) {
    throw new RangeError(`Invalid ESC/POS raster widthBytes: ${widthBytes}`);
  }
  if (!Number.isInteger(bandHeight) || bandHeight <= 0 || bandHeight > MAX_RASTER_BAND_HEIGHT) {
    throw new RangeError(`Invalid ESC/POS raster bandHeight: ${bandHeight}`);
  }
  const expectedLength = widthBytes * bandHeight;
  if (bandData.length !== expectedLength) {
    throw new RangeError(
      `ESC/POS raster band data length mismatch: expected ${expectedLength}, got ${bandData.length}`,
    );
  }

  const xL = widthBytes & 0xff;
  const xH = (widthBytes >> 8) & 0xff;
  const yL = bandHeight & 0xff;
  const yH = (bandHeight >> 8) & 0xff;

  const out = new Uint8Array(8 + expectedLength);
  out[0] = 0x1d;
  out[1] = 0x76;
  out[2] = 0x30;
  out[3] = 0x00;
  out[4] = xL;
  out[5] = xH;
  out[6] = yL;
  out[7] = yH;
  out.set(bandData, 8);
  return out;
}

/** Concatenates multiple Uint8Array chunks into a single Uint8Array. */
export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Encodes a complete ESC/POS raster print job:
 * init -> <=255-row GS v 0 bands -> feed -> optional cut -> optional cash drawer kick.
 */
export function encodeEscPosRasterJob(
  bitmap: MonoBitmap,
  options: EscPosJobOptions = {},
): Uint8Array {
  const { widthBytes, height, data } = bitmap;
  if (!Number.isInteger(widthBytes) || widthBytes <= 0) {
    throw new RangeError(`Invalid bitmap widthBytes: ${widthBytes}`);
  }
  if (!Number.isInteger(height) || height < 0) {
    throw new RangeError(`Invalid bitmap height: ${height}`);
  }
  if (data.length < widthBytes * height) {
    throw new RangeError(
      `Bitmap data too short: expected at least ${widthBytes * height}, got ${data.length}`,
    );
  }

  const bandLimit = Math.max(
    1,
    Math.min(MAX_RASTER_BAND_HEIGHT, Math.floor(options.maxBandHeight ?? MAX_RASTER_BAND_HEIGHT)),
  );
  const chunks: Uint8Array[] = [ESC_INIT];

  for (let row = 0; row < height; row += bandLimit) {
    const bandHeight = Math.min(bandLimit, height - row);
    const start = row * widthBytes;
    const end = start + bandHeight * widthBytes;
    const slice = data.subarray(start, end);
    chunks.push(encodeRasterBand(widthBytes, bandHeight, slice));
  }

  const feedLines = options.feedLines ?? 4;
  if (feedLines > 0) {
    chunks.push(encodeFeedLines(feedLines));
  }

  if (options.cut) {
    chunks.push(ESC_PARTIAL_CUT);
  }

  if (options.kickCashDrawer) {
    chunks.push(ESC_CASH_DRAWER_KICK);
  }

  return concatBytes(chunks);
}

export interface DrawerKickGuardParams {
  readonly openDrawerOnCash: boolean;
  readonly payments?: ReadonlyArray<{ readonly method?: string; readonly amount?: number }>;
  readonly method?: string;
  readonly paid?: number;
  readonly isTestPrint?: boolean;
  readonly explicitDrawerTest?: boolean;
  readonly isReprint?: boolean;
}

/**
 * Strict cash-only drawer kick guard:
 * - NEVER fires when `openDrawerOnCash` is false.
 * - NEVER fires on reprints (`isReprint === true`).
 * - On test prints, ONLY fires when `explicitDrawerTest === true`.
 * - On sales, ONLY fires when there is an actual Cash payment leg with amount > 0
 *   (never on pure due, bank, card, bKash/Nagad/MFS sales).
 */
export function shouldKickCashDrawer(params: DrawerKickGuardParams): boolean {
  if (!params.openDrawerOnCash) return false;
  if (params.isReprint) return false;
  if (params.isTestPrint) return params.explicitDrawerTest === true;

  if (Array.isArray(params.payments) && params.payments.length > 0) {
    return params.payments.some(
      (p) =>
        typeof p.method === 'string' &&
        p.method.trim().toLowerCase() === 'cash' &&
        typeof p.amount === 'number' &&
        Number.isFinite(p.amount) &&
        p.amount > 0,
    );
  }

  return (
    typeof params.method === 'string' &&
    params.method.trim().toLowerCase() === 'cash' &&
    typeof params.paid === 'number' &&
    Number.isFinite(params.paid) &&
    params.paid > 0
  );
}
