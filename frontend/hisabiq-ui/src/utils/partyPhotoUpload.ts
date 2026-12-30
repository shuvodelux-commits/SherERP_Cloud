/**
 * SB-RECEIPT-04 (R11, R12): Client-side 256×256 Party Profile Photo compressor
 * & strict raster-only data URL sanitizer.
 *
 * Security invariants:
 * - Allows ONLY `image/jpeg`, `image/png`, and `image/webp` canonical base64 data URIs <= 96 KB.
 * - Rejects SVG, HTML, `javascript:`, external URLs, malformed base64, and oversized payloads.
 * - Center-crops any uploaded photo to a 256×256 square on an offscreen HTML5 `<canvas>` and
 *   encodes as `image/webp` (fallback `image/jpeg`) with progressive quality reduction until <= 96 KB.
 */

export const PARTY_PHOTO_DIMENSION = 256;
export const PARTY_PHOTO_MAX_BYTES = 98_304; // 96 KB
export const PARTY_PHOTO_MAX_INPUT_BYTES = 10 * 1024 * 1024; // 10 MB raw upload cap

const ALLOWED_INPUT_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const PARTY_PHOTO_DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const CANONICAL_B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface SquareCropRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export function estimateDataUrlByteSize(dataUrl: string): number {
  const m = dataUrl.match(PARTY_PHOTO_DATA_URL_RE);
  if (!m) return -1;
  const b64 = m[2];
  if (!b64 || b64.length % 4 !== 0 || !CANONICAL_B64_RE.test(b64)) return -1;
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return (b64.length / 4) * 3 - pad;
}

/**
 * Returns a sanitized raster-only base64 data URL (`image/jpeg|png|webp`, <= 96 KB),
 * or `''` if empty/invalid/unsafe.
 */
export function sanitizePartyPhotoDataUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 136_000) return '';
  const m = trimmed.match(PARTY_PHOTO_DATA_URL_RE);
  if (!m) return '';
  const bytes = estimateDataUrlByteSize(trimmed);
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > PARTY_PHOTO_MAX_BYTES) return '';
  return `data:${m[1]};base64,${m[2]}`;
}

export function computeSquareCropRect(width: number, height: number): SquareCropRect {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const side = Math.min(w, h);
  return {
    sx: Math.floor((w - side) / 2),
    sy: Math.floor((h - side) / 2),
    sw: side,
    sh: side,
  };
}

export function validatePartyPhotoFile(
  file: Pick<File, 'type' | 'size'> | null | undefined,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (!file) return { ok: false, message: 'No image file selected.' };
  const mime = String(file.type || '').trim().toLowerCase();
  if (!ALLOWED_INPUT_MIMES.has(mime)) {
    return {
      ok: false,
      message: 'Only JPEG, PNG, or WebP images are supported (SVG/HTML blocked).',
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, message: 'Selected image file is empty.' };
  }
  if (file.size > PARTY_PHOTO_MAX_INPUT_BYTES) {
    return { ok: false, message: 'Image file is too large (max 10 MB before compression).' };
  }
  return { ok: true };
}

function loadFileAsImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode the selected image.'));
    };
    img.src = url;
  });
}

/**
 * Center-crops and compresses an uploaded raster `File` into a `256×256` WebP/JPEG
 * data URL strictly `<= 96 KB` (`98,304` bytes).
 */
export async function compressPartyPhotoFile(file: File): Promise<string> {
  const checked = validatePartyPhotoFile(file);
  if (!checked.ok) throw new Error(checked.message);
  if (typeof document === 'undefined') {
    throw new Error('Image compression requires a browser canvas.');
  }

  const img = await loadFileAsImage(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) throw new Error('Invalid image dimensions.');

  const crop = computeSquareCropRect(srcW, srcH);
  const canvas = document.createElement('canvas');
  canvas.width = PARTY_PHOTO_DIMENSION;
  canvas.height = PARTY_PHOTO_DIMENSION;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not initialize image canvas.');

  // Fill white backdrop for transparent PNGs when falling back to JPEG
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, PARTY_PHOTO_DIMENSION, PARTY_PHOTO_DIMENSION);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    img,
    crop.sx,
    crop.sy,
    crop.sw,
    crop.sh,
    0,
    0,
    PARTY_PHOTO_DIMENSION,
    PARTY_PHOTO_DIMENSION,
  );

  const attempts: ReadonlyArray<readonly ['image/webp' | 'image/jpeg', number]> = [
    ['image/webp', 0.82],
    ['image/jpeg', 0.82],
    ['image/webp', 0.68],
    ['image/jpeg', 0.68],
    ['image/jpeg', 0.52],
  ];

  for (const [mime, quality] of attempts) {
    const candidate = canvas.toDataURL(mime, quality);
    const safe = sanitizePartyPhotoDataUrl(candidate);
    if (safe) return safe;
  }

  throw new Error('Could not compress image under 96 KB. Try a simpler photo.');
}
