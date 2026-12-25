/**
 * M01/M09 RawBT Android Intent Transport.
 *
 * Dispatches base64-encoded ESC/POS bytes to RawBT (`ru.a402d.rawbtprinter`)
 * for Android Classic Bluetooth SPP and Sunmi/iMin built-in thermal printers.
 */

export const RAWBT_INTENT_PREFIX = 'intent:base64,';
export const RAWBT_INTENT_SUFFIX = '#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Pure, zero-dependency Uint8Array -> Base64 encoder (works in Browser and Node). */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const triple = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64_ALPHABET[(triple >> 18) & 0x3f] +
      BASE64_ALPHABET[(triple >> 12) & 0x3f] +
      BASE64_ALPHABET[(triple >> 6) & 0x3f] +
      BASE64_ALPHABET[triple & 0x3f];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const v = bytes[i];
    out += BASE64_ALPHABET[(v >> 2) & 0x3f] + BASE64_ALPHABET[(v << 4) & 0x3f] + '==';
  } else if (remaining === 2) {
    const v = (bytes[i] << 8) | bytes[i + 1];
    out +=
      BASE64_ALPHABET[(v >> 10) & 0x3f] +
      BASE64_ALPHABET[(v >> 4) & 0x3f] +
      BASE64_ALPHABET[(v << 2) & 0x3f] +
      '=';
  }
  return out;
}

/** Builds the Android RawBT Intent URL for raw ESC/POS bytes. */
export function buildRawBtIntentUrl(bytes: Uint8Array): string {
  return `${RAWBT_INTENT_PREFIX}${bytesToBase64(bytes)}${RAWBT_INTENT_SUFFIX}`;
}

/** Triggers the Android RawBT intent to print ESC/POS bytes. */
export function sendRawBtBytes(
  bytes: Uint8Array,
  navigate?: (url: string) => void,
): boolean {
  if (bytes.length === 0) return false;
  const url = buildRawBtIntentUrl(bytes);
  if (navigate) {
    navigate(url);
    return true;
  }
  if (typeof window !== 'undefined' && window.location) {
    window.location.href = url;
    return true;
  }
  return false;
}
