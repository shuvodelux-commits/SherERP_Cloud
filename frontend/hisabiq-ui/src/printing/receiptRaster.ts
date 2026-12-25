/**
 * M01/M09 Bangla-Safe 1-Bit Canvas Receipt Rasterizer.
 *
 * Renders `ReceiptPreviewProps` to an offscreen `<canvas>` at 384px (58mm) or
 * 576px (80mm) width (1 px = 1 thermal dot) after `await document.fonts.ready`
 * so complex Bangla conjuncts render identically via browser text shaping.
 */
import type { ReceiptPreviewProps } from '../components/brand/ReceiptPreview';
import { documentLabel } from '../i18n/documentCopy.ts';
import type { UiLanguage } from '../i18n/uiCopy';
import { formatNumber } from '../utils/currency.ts';
import { formatPrintQuantity } from '../utils/printUnitQuantity.ts';
import { formatTilePackLabel } from '../utils/tileMath.ts';
import type { MonoBitmap } from './escpos.ts';

export const RASTER_WIDTH_PX = {
  '58 mm': 384,
  '80 mm': 576,
} as const;

export const DEFAULT_MONO_THRESHOLD = 160;

/**
 * Packs RGBA pixel data into 1-bit monochrome bytes (MSB-first, 1 = black dot, 0 = white).
 * Pixels with luminance < `threshold` and alpha >= 128 become black dots.
 */
export function rgbaToMonoBitmap(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = DEFAULT_MONO_THRESHOLD,
): MonoBitmap {
  const widthBytes = Math.ceil(width / 8);
  const data = new Uint8Array(widthBytes * height);

  for (let y = 0; y < height; y++) {
    const rowByteOffset = y * widthBytes;
    const rowPixelOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const idx = rowPixelOffset + x * 4;
      const a = rgba[idx + 3];
      if (a < 128) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      // Rec. 601 luminance
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < threshold) {
        data[rowByteOffset + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }

  return { width, height, widthBytes, data };
}

function isSafeLogoSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(trimmed)) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  if (typeof window !== 'undefined' && window.location?.origin) {
    try {
      const parsed = new URL(trimmed, window.location.origin);
      return parsed.origin === window.location.origin;
    } catch {
      return false;
    }
  }
  return false;
}

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  if (!isSafeLogoSrc(src) || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawDitheredLogo(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasWidth: number,
  y: number,
  maxW: number,
  maxH: number,
): number {
  try {
    const scale = Math.min(maxW / Math.max(1, img.naturalWidth || img.width), maxH / Math.max(1, img.naturalHeight || img.height), 1);
    const drawW = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const drawH = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

    const tmp = document.createElement('canvas');
    tmp.width = drawW;
    tmp.height = drawH;
    const tctx = tmp.getContext('2d');
    if (!tctx) return 0;
    tctx.fillStyle = '#ffffff';
    tctx.fillRect(0, 0, drawW, drawH);
    tctx.drawImage(img, 0, 0, drawW, drawH);

    // Will throw SecurityError if canvas is tainted — safely caught below
    const imgData = tctx.getImageData(0, 0, drawW, drawH);
    const buf = new Float32Array(drawW * drawH);
    for (let i = 0; i < drawW * drawH; i++) {
      const p = i * 4;
      buf[i] = 0.299 * imgData.data[p] + 0.587 * imgData.data[p + 1] + 0.114 * imgData.data[p + 2];
    }
    // Floyd-Steinberg 1-bit dithering
    for (let py = 0; py < drawH; py++) {
      for (let px = 0; px < drawW; px++) {
        const idx = py * drawW + px;
        const oldVal = buf[idx];
        const newVal = oldVal < DEFAULT_MONO_THRESHOLD ? 0 : 255;
        buf[idx] = newVal;
        const err = oldVal - newVal;
        if (px + 1 < drawW) buf[idx + 1] += (err * 7) / 16;
        if (py + 1 < drawH) {
          if (px > 0) buf[idx + drawW - 1] += (err * 3) / 16;
          buf[idx + drawW] += (err * 5) / 16;
          if (px + 1 < drawW) buf[idx + drawW + 1] += (err * 1) / 16;
        }
        const p = idx * 4;
        imgData.data[p] = newVal;
        imgData.data[p + 1] = newVal;
        imgData.data[p + 2] = newVal;
        imgData.data[p + 3] = 255;
      }
    }
    tctx.putImageData(imgData, 0, 0);
    const x = Math.round((canvasWidth - drawW) / 2);
    ctx.drawImage(tmp, x, y);
    return drawH + 10;
  } catch {
    return 0;
  }
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

type DrawOp =
  | { readonly kind: 'text'; readonly text: string; readonly font: string; readonly align: 'left' | 'center' | 'right'; readonly lineHeight: number }
  | { readonly kind: 'pair'; readonly left: string; readonly right: string; readonly font: string; readonly lineHeight: number }
  | { readonly kind: 'rule'; readonly dashed?: boolean }
  | { readonly kind: 'spacer'; readonly height: number }
  | { readonly kind: 'badge'; readonly text: string; readonly font: string };

const FONT_STACK = '"Hind Siliguri", "SolaimanLipi", "Noto Sans Bengali", system-ui, sans-serif';

export interface RasterizeReceiptOptions {
  readonly paper: '58 mm' | '80 mm';
  readonly offline?: boolean;
  readonly threshold?: number;
}

/**
 * Renders `ReceiptPreviewProps` to a 384px (58mm) or 576px (80mm) offscreen canvas
 * after `document.fonts.ready` and converts it to a 1-bit packed monochrome bitmap.
 */
export async function rasterizeReceiptToMono(
  props: ReceiptPreviewProps,
  options: RasterizeReceiptOptions,
): Promise<MonoBitmap> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas rasterization requires a browser document.');
  }
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => undefined);
  }

  const width = RASTER_WIDTH_PX[options.paper];
  const padX = options.paper === '58 mm' ? 8 : 12;
  const contentW = width - padX * 2;
  const is58 = options.paper === '58 mm';
  const baseFontPx = is58 ? 20 : 22;
  const smallFontPx = is58 ? 17 : 19;
  const titleFontPx = is58 ? 26 : 30;
  const language: UiLanguage = props.language ?? 'English + Bangla';
  const lbl = (en: string) => documentLabel(language, en);
  const fmtMoney = (v: number) => `৳${formatNumber(Math.round((v || 0) * 100) / 100, v % 1 ? 2 : 0)}`;

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = width;
  measureCanvas.height = 100;
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) {
    throw new Error('Could not acquire 2D canvas context for thermal rasterization.');
  }

  const ops: DrawOp[] = [];
  const pushWrapped = (text: string, font: string, align: 'left' | 'center' | 'right', lineHeight: number) => {
    mctx.font = font;
    for (const line of wrapText(mctx, text, contentW)) {
      ops.push({ kind: 'text', text: line, font, align, lineHeight });
    }
  };

  // Optional logo preload
  const logoImg =
    props.branding?.showLogo && props.branding.logo
      ? await loadImageSafe(props.branding.logo)
      : null;

  // Business header
  const bizName = props.branding?.name || 'HisabIQ';
  pushWrapped(bizName, `700 ${titleFontPx}px ${FONT_STACK}`, 'center', titleFontPx + 6);
  if (props.branding?.nameBn && language !== 'English') {
    pushWrapped(props.branding.nameBn, `600 ${baseFontPx}px ${FONT_STACK}`, 'center', baseFontPx + 6);
  }
  if (props.branding?.address) {
    pushWrapped(props.branding.address, `400 ${smallFontPx}px ${FONT_STACK}`, 'center', smallFontPx + 5);
  }
  if (props.branding?.phone) {
    pushWrapped(props.branding.phone, `600 ${smallFontPx}px ${FONT_STACK}`, 'center', smallFontPx + 5);
  }

  if (options.offline) {
    ops.push({ kind: 'spacer', height: 4 });
    ops.push({ kind: 'badge', text: lbl('OFFLINE SALE'), font: `700 ${smallFontPx}px ${FONT_STACK}` });
  }

  ops.push({ kind: 'rule' });

  // Invoice & customer metadata
  const pRec = props as unknown as Record<string, unknown>;
  const invoiceNo = typeof pRec.invoice === 'string' ? pRec.invoice : '';
  if (invoiceNo) {
    ops.push({
      kind: 'pair',
      left: `${lbl('Invoice')}: ${invoiceNo}`,
      right: typeof pRec.date === 'string' ? pRec.date : '',
      font: `600 ${smallFontPx}px ${FONT_STACK}`,
      lineHeight: smallFontPx + 6,
    });
  }
  const customer = typeof pRec.customer === 'string' ? pRec.customer : '';
  if (customer) {
    pushWrapped(`${lbl('Customer')}: ${customer}`, `600 ${smallFontPx}px ${FONT_STACK}`, 'left', smallFontPx + 5);
  }
  const customerPhone = typeof pRec.customerPhone === 'string' ? pRec.customerPhone : '';
  if (customerPhone) {
    pushWrapped(`${lbl('Phone')}: ${customerPhone}`, `400 ${smallFontPx}px ${FONT_STACK}`, 'left', smallFontPx + 5);
  }
  const customerAddress = typeof pRec.customerAddress === 'string' ? pRec.customerAddress : '';
  if (customerAddress) {
    pushWrapped(customerAddress, `400 ${smallFontPx}px ${FONT_STACK}`, 'left', smallFontPx + 5);
  }

  ops.push({ kind: 'rule', dashed: true });

  // Line items (2-line thermal-safe rows so EN + BN names never clip amounts)
  const lines = Array.isArray(props.lines) ? props.lines : [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as unknown as Record<string, unknown>;
    const name = String(line.name ?? '');
    const nameBn = typeof line.nameBn === 'string' ? line.nameBn : '';
    const displayName = nameBn && language !== 'English' && !name.includes(nameBn) ? `${name} (${nameBn})` : name;
    pushWrapped(`${i + 1}. ${displayName}`, `600 ${baseFontPx}px ${FONT_STACK}`, 'left', baseFontPx + 4);

    const tile = line.tileSnapshot as
      | { displaySqft?: string | number; boxes?: number; extraPieces?: number; boxUnitName?: string; unitRate?: number; pricingUnit?: string }
      | undefined;
    const rawQty = String(line.qty ?? line.quantity ?? '1');
    const unitNamesBn = line.unitNamesBn as Readonly<Record<string, string>> | undefined;
    const price = Number(line.price ?? 0);
    const total = Number(line.total ?? 0);

    const qtyDetail = tile && tile.displaySqft !== undefined
      ? `${tile.displaySqft} Sqft (${formatTilePackLabel(tile.boxes ?? 0, tile.extraPieces ?? 0, tile.boxUnitName)}) × ${formatNumber(tile.unitRate ?? price)}/${tile.pricingUnit ?? 'Sqft'}`
      : `${formatPrintQuantity(rawQty, language, unitNamesBn)} × ${fmtMoney(price)}`;

    ops.push({
      kind: 'pair',
      left: `  ${qtyDetail}`,
      right: fmtMoney(total),
      font: `400 ${smallFontPx}px ${FONT_STACK}`,
      lineHeight: smallFontPx + 6,
    });

    const serials = Array.isArray(line.serials) ? (line.serials as string[]) : [];
    if (serials.length > 0) {
      pushWrapped(`  S/N: ${serials.join(', ')}`, `400 ${smallFontPx - 2}px ${FONT_STACK}`, 'left', smallFontPx + 2);
    }

    const warranty = line.warranty as Record<string, unknown> | undefined;
    if (warranty) {
      const wText =
        (typeof warranty.label === 'string' && warranty.label) ||
        (typeof warranty.summary === 'string' && warranty.summary) ||
        (typeof warranty.months === 'number' && warranty.months > 0 ? `${warranty.months}m` : '');
      if (wText) {
        pushWrapped(`  ${lbl('Warranty')}: ${wText}`, `400 ${smallFontPx - 2}px ${FONT_STACK}`, 'left', smallFontPx + 2);
      }
    }

    const bundle = line.bundleSnapshot as { components?: Array<{ name?: string; qty?: string | number }> } | undefined;
    if (bundle?.components?.length) {
      const summary = bundle.components.map((c) => `${c.name ?? ''} ×${c.qty ?? 1}`).join(', ');
      pushWrapped(`  + ${summary}`, `400 ${smallFontPx - 2}px ${FONT_STACK}`, 'left', smallFontPx + 2);
    }
  }

  ops.push({ kind: 'rule' });

  // Totals
  const subtotal = Number(pRec.subtotal ?? 0);
  const discount = Number(pRec.discount ?? 0);
  const rounding = Number(pRec.rounding ?? 0);
  const total = Number(pRec.total ?? subtotal);
  const paid = Number(pRec.paid ?? 0);
  const due = Number(pRec.due ?? Math.max(0, total - paid));
  const change = Number(pRec.change ?? 0);

  ops.push({ kind: 'pair', left: lbl('Subtotal'), right: fmtMoney(subtotal), font: `400 ${smallFontPx}px ${FONT_STACK}`, lineHeight: smallFontPx + 6 });
  if (discount > 0) {
    ops.push({ kind: 'pair', left: lbl('Discount'), right: `-${fmtMoney(discount)}`, font: `400 ${smallFontPx}px ${FONT_STACK}`, lineHeight: smallFontPx + 6 });
  }
  if (rounding !== 0) {
    ops.push({ kind: 'pair', left: lbl('Rounding'), right: fmtMoney(rounding), font: `400 ${smallFontPx}px ${FONT_STACK}`, lineHeight: smallFontPx + 6 });
  }
  ops.push({ kind: 'pair', left: lbl('Total'), right: fmtMoney(total), font: `700 ${baseFontPx + 2}px ${FONT_STACK}`, lineHeight: baseFontPx + 10 });

  // Payments breakdown
  const payments = Array.isArray(pRec.payments)
    ? (pRec.payments as Array<{ method?: string; amount?: number }>)
    : [];
  if (payments.length > 0) {
    ops.push({ kind: 'rule', dashed: true });
    for (const pay of payments) {
      ops.push({
        kind: 'pair',
        left: `${lbl('Paid')} (${pay.method ?? 'Cash'})`,
        right: fmtMoney(Number(pay.amount ?? 0)),
        font: `400 ${smallFontPx}px ${FONT_STACK}`,
        lineHeight: smallFontPx + 6,
      });
    }
  } else {
    ops.push({ kind: 'pair', left: lbl('Paid'), right: fmtMoney(paid), font: `400 ${smallFontPx}px ${FONT_STACK}`, lineHeight: smallFontPx + 6 });
  }

  if (change > 0) {
    ops.push({ kind: 'pair', left: lbl('Change'), right: fmtMoney(change), font: `600 ${smallFontPx}px ${FONT_STACK}`, lineHeight: smallFontPx + 6 });
  }
  if (due > 0) {
    ops.push({ kind: 'pair', left: lbl('Due'), right: fmtMoney(due), font: `700 ${baseFontPx}px ${FONT_STACK}`, lineHeight: baseFontPx + 8 });
  }

  // Footer
  if (props.branding?.footer) {
    ops.push({ kind: 'rule', dashed: true });
    pushWrapped(props.branding.footer, `400 ${smallFontPx}px ${FONT_STACK}`, 'center', smallFontPx + 6);
  }

  // Compute total height
  const logoReserve = logoImg ? 90 : 0;
  let totalHeight = 16 + logoReserve;
  for (const op of ops) {
    if (op.kind === 'text' || op.kind === 'pair') totalHeight += op.lineHeight;
    else if (op.kind === 'rule') totalHeight += 12;
    else if (op.kind === 'spacer') totalHeight += op.height;
    else if (op.kind === 'badge') totalHeight += 34;
  }
  totalHeight += 16;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = totalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not create thermal raster canvas.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, totalHeight);
  ctx.fillStyle = '#000000';
  ctx.strokeStyle = '#000000';
  ctx.textBaseline = 'top';

  let y = 12;
  if (logoImg) {
    y += drawDitheredLogo(ctx, logoImg, width, y, is58 ? 140 : 180, 76);
  }

  for (const op of ops) {
    if (op.kind === 'text') {
      ctx.font = op.font;
      ctx.textAlign = op.align;
      const x = op.align === 'center' ? width / 2 : op.align === 'right' ? width - padX : padX;
      ctx.fillText(op.text, x, y);
      y += op.lineHeight;
    } else if (op.kind === 'pair') {
      ctx.font = op.font;
      ctx.textAlign = 'left';
      ctx.fillText(op.left, padX, y);
      ctx.textAlign = 'right';
      ctx.fillText(op.right, width - padX, y);
      y += op.lineHeight;
    } else if (op.kind === 'rule') {
      ctx.save();
      ctx.lineWidth = 2;
      if (op.dashed) ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(padX, y + 6);
      ctx.lineTo(width - padX, y + 6);
      ctx.stroke();
      ctx.restore();
      y += 12;
    } else if (op.kind === 'spacer') {
      y += op.height;
    } else if (op.kind === 'badge') {
      ctx.font = op.font;
      const tw = ctx.measureText(op.text).width + 20;
      const bx = Math.round((width - tw) / 2);
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, y + 2, tw, 28);
      ctx.textAlign = 'center';
      ctx.fillText(op.text, width / 2, y + 6);
      y += 34;
    }
  }

  const finalHeight = Math.min(totalHeight, Math.max(40, Math.ceil(y + 12)));
  const imageData = ctx.getImageData(0, 0, width, finalHeight);
  return rgbaToMonoBitmap(imageData.data, width, finalHeight, options.threshold ?? DEFAULT_MONO_THRESHOLD);
}

/**
 * Generates a 48mm (384px) or 72mm (576px) bilingual EN+BN ruler test receipt
 * to verify alignment, Bangla conjunct rendering, and zero edge clipping.
 */
export async function rasterizeTestRulerReceipt(
  paper: '58 mm' | '80 mm',
  options: { readonly shopName?: string; readonly shopNameBn?: string; readonly language?: UiLanguage } = {},
): Promise<MonoBitmap> {
  const printableLabel = paper === '58 mm' ? '48mm (384 dots)' : '72mm (576 dots)';
  return rasterizeReceiptToMono(
    {
      invoice: 'TEST-RULER',
      customer: 'Bangla + EN Alignment Check',
      lines: [
        {
          name: `|<--- ${printableLabel} --->|`,
          qty: '1 Pcs',
          price: 100,
          total: 100,
        },
        {
          name: 'হিসাবিক থার্মাল প্রিন্ট টেস্ট (যুক্তবর্ণ: ক্ষ, ষ্ণ, হ্ম, ত্র)',
          qty: '1 Pcs',
          price: 0,
          total: 0,
        },
      ],
      subtotal: 100,
      discount: 0,
      rounding: 0,
      total: 100,
      paid: 100,
      due: 0,
      method: 'Cash',
      payments: [{ method: 'Cash', amount: 100 }],
      change: 0,
      language: options.language ?? 'English + Bangla',
      branding: {
        name: options.shopName || 'HisabIQ Thermal Test',
        nameBn: options.shopNameBn || 'হিসাবিক থার্মাল টেস্ট',
        address: printableLabel,
        phone: '',
        logo: '',
        showLogo: false,
        footer: 'ধন্যবাদ · Alignment OK',
      },
    } as ReceiptPreviewProps,
    { paper },
  );
}
