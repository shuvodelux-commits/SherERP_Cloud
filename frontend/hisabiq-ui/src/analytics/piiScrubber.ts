/**
 * M16-W2: Strict UX Event Allowlist, PII Scrubber & Anonymous Identity Helpers.
 *
 * Enforces zero PII leakage across all PostHog events and Clarity custom tags:
 * - Only explicit allowlisted UX event names can pass.
 * - Any forbidden key (email, mobile, name, amount, total, balance, PIN, OTP, etc.)
 *   or sensitive value (email `@`, BD mobile `01[3-9]XXXXXXXX`, >80 chars) is stripped.
 * - Distinct IDs are one-way SHA-256 hashes (Owner ERP) or ephemeral tab UUIDs (Demo).
 */
import type { StorageLike } from './uxConfig.ts';

export const ALLOWED_UX_EVENTS = Object.freeze([
  'demo_entered',
  'demo_module_opened',
  'demo_pos_item_added',
  'demo_pos_sale_completed',
  'demo_trial_cta_clicked',
  'erp_route_viewed',
  'pos_checkout_started',
  'pos_checkout_completed',
  'erp_search_used',
  'erp_report_opened',
  'erp_print_triggered',
  'erp_modal_opened',
  'erp_error_shown',
  'portal_upgrade_clicked',
  '$feature_flag_called',
] as const);

export type AllowedUxEventName = (typeof ALLOWED_UX_EVENTS)[number];

const ALLOWED_UX_EVENT_SET: ReadonlySet<string> = new Set<string>(ALLOWED_UX_EVENTS);

export const FORBIDDEN_PROPERTY_KEY_RE =
  /email|gmail|phone|mobile|name|owner|customer|supplier|party|address|amount|price|total|balance|due|profit|cost|cash|pin|otp|password|token|secret|trx|note/i;

export const BD_MOBILE_VALUE_RE = /(?:\+?88)?01[3-9]\d{8}/;
export const MAX_STRING_PROPERTY_LENGTH = 80;
export const MAX_EVENT_PROPERTIES = 20;
export const DEMO_DISTINCT_ID_STORAGE_KEY = 'hisabiq:ux-demo-distinct-id';

const PROPERTY_KEY_RE = /^\$?[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_OR_CODE_SEGMENT_RE = /^(?:[0-9]{2,}|(?:INV|PUR|CUS|SUP|PRD|TXN|RET|EXP|QT|CHQ)[-_]?[0-9A-Z]+)$/i;

const BANGLA_DIGIT_MAP: Readonly<Record<string, string>> = Object.freeze({
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
});

function normalizeBanglaDigits(value: string): string {
  return value.replace(/[০-৯]/g, (ch) => BANGLA_DIGIT_MAP[ch] ?? ch);
}

export function isAllowedUxEvent(eventName: unknown): eventName is AllowedUxEventName {
  return typeof eventName === 'string' && ALLOWED_UX_EVENT_SET.has(eventName);
}

export function isForbiddenPropertyKey(key: string): boolean {
  if (!key || !PROPERTY_KEY_RE.test(key)) return true;
  return FORBIDDEN_PROPERTY_KEY_RE.test(key);
}

export function containsForbiddenPiiValue(value: string): boolean {
  if (value.length > MAX_STRING_PROPERTY_LENGTH) return true;
  if (value.includes('@')) return true;
  const normalized = normalizeBanglaDigits(value);
  if (BD_MOBILE_VALUE_RE.test(normalized)) return true;
  const compact = normalized.replace(/[\s\-().]/g, '');
  if (BD_MOBILE_VALUE_RE.test(compact)) return true;
  return false;
}

export type ScrubbedPropertyValue = string | number | boolean;

export function scrubUxProperties(
  props?: Record<string, unknown> | null,
): Record<string, ScrubbedPropertyValue> {
  const out: Record<string, ScrubbedPropertyValue> = {};
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    return out;
  }

  let count = 0;
  for (const [key, rawVal] of Object.entries(props)) {
    if (count >= MAX_EVENT_PROPERTIES) break;
    if (isForbiddenPropertyKey(key)) continue;

    if (typeof rawVal === 'boolean') {
      out[key] = rawVal;
      count += 1;
      continue;
    }

    if (typeof rawVal === 'number') {
      if (Number.isFinite(rawVal)) {
        out[key] = rawVal;
        count += 1;
      }
      continue;
    }

    if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (!trimmed || containsForbiddenPiiValue(trimmed)) continue;
      out[key] = trimmed;
      count += 1;
    }
  }
  return out;
}

export interface ScrubbedUxEvent {
  readonly event: AllowedUxEventName;
  readonly properties: Record<string, ScrubbedPropertyValue>;
}

export function scrubUxEvent(
  eventName: unknown,
  props?: Record<string, unknown> | null,
): ScrubbedUxEvent | null {
  if (!isAllowedUxEvent(eventName)) return null;
  return {
    event: eventName,
    properties: scrubUxProperties(props),
  };
}

export function sanitizeUxRoutePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return '/';
  const withoutHash = rawPath.trim().replace(/^#/, '');
  const withoutQuery = withoutHash.split('?')[0]?.split('#')[0] ?? '/';
  if (!withoutQuery || withoutQuery === '/') return '/';

  const segments = withoutQuery
    .split('/')
    .filter(Boolean)
    .slice(0, 6)
    .map((segment) => {
      if (
        UUID_SEGMENT_RE.test(segment) ||
        NUMERIC_OR_CODE_SEGMENT_RE.test(segment) ||
        containsForbiddenPiiValue(segment)
      ) {
        return ':id';
      }
      const clean = segment.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
      return clean || ':id';
    });

  const normalized = `/${segments.join('/')}`;
  return normalized.length <= MAX_STRING_PROPERTY_LENGTH
    ? normalized
    : normalized.slice(0, MAX_STRING_PROPERTY_LENGTH);
}

export interface SubtleCryptoLike {
  digest(algorithm: string, data: BufferSource): Promise<ArrayBuffer>;
}

export interface CryptoLike {
  readonly subtle?: SubtleCryptoLike;
  randomUUID?: () => string;
  getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function sha256Hex(
  input: string,
  cryptoObj?: CryptoLike | null,
): Promise<string> {
  const c = cryptoObj ?? (typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : null);
  if (!c?.subtle || typeof c.subtle.digest !== 'function') {
    throw new Error('WEBCRYPTO_SHA256_UNAVAILABLE');
  }
  const bytes = new TextEncoder().encode(input);
  const digest = await c.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

export async function buildOwnerDistinctId(
  shopId: string,
  role: string,
  cryptoObj?: CryptoLike | null,
): Promise<string> {
  const cleanShop = typeof shopId === 'string' && shopId.trim() ? shopId.trim() : 'unknown-shop';
  const cleanRole = typeof role === 'string' && role.trim() ? role.trim().toLowerCase() : 'owner';
  const hash = await sha256Hex(`hisabiq-ux-v1:${cleanShop}:${cleanRole}`, cryptoObj);
  return `ux_${hash.slice(0, 24)}`;
}

function generateEphemeralUuid(cryptoObj?: CryptoLike | null): string {
  const c = cryptoObj ?? (typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : null);
  if (typeof c?.randomUUID === 'function') {
    return c.randomUUID();
  }
  if (typeof c?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = bytesToHex(bytes);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

function resolveSessionStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function getOrCreateDemoDistinctId(
  storage?: StorageLike | null,
  cryptoObj?: CryptoLike | null,
): string {
  const store = resolveSessionStorage(storage);
  if (store) {
    try {
      const existing = store.getItem(DEMO_DISTINCT_ID_STORAGE_KEY);
      if (existing && /^demo_[a-zA-Z0-9-]{8,64}$/.test(existing)) {
        return existing;
      }
    } catch {
      // Ignore storage access errors.
    }
  }

  const created = `demo_${generateEphemeralUuid(cryptoObj)}`;
  if (store) {
    try {
      store.setItem(DEMO_DISTINCT_ID_STORAGE_KEY, created);
    } catch {
      // Ignore storage quota errors.
    }
  }
  return created;
}
