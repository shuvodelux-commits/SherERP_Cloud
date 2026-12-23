/**
 * M14-W1: Pure Validation, Normalization, Date/Money Math & Contract Constants
 * for Unified SaaS Control Center (Control D1).
 *
 * Pure erasable TypeScript: zero D1 I/O, zero runtime dependencies.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MONTH_DAYS = 30;
export const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export const SUPPORT_REQUEST_TTL_MS = 30 * 60 * 1000;
export const SUPPORT_SESSION_DEFAULT_MS = 10 * 60 * 1000;
export const SUPPORT_SESSION_MAX_MS = 60 * 60 * 1000;
export const ALLOWED_SUPPORT_EXTEND_MINUTES: ReadonlySet<number> = new Set([10, 15]);

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const FEATURE_KEY_RE = /^[a-z][a-z0-9_]{1,24}\.[a-z][a-z0-9_]{1,36}$/;
export const PLAN_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
export const CATALOG_CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,47}$/;
export const OPERATION_ID_RE = /^[A-Za-z0-9._:-]{8,64}$/;
export const TRX_ID_RE = /^[^\u0000-\u001f\u007f]{3,80}$/u;
export const PLAIN_TEXT_RE = /^[^\u0000-\u001f\u007f]*$/u;
export const TOTP_CODE_RE = /^[0-9]{6}$/;
export const HEX_TOTP_SECRET_RE = /^[0-9a-f]{40}$/i;

export const SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'TRIAL',
  'ACTIVE',
  'GRACE',
  'PAST_DUE',
  'EXPIRED',
  'SUSPENDED',
  'CANCELLED',
]);

export const SHOP_BILLING_STATES: ReadonlySet<string> = new Set([
  'ACTIVE',
  'PLAN_FROZEN',
]);

export const CATALOG_STATUSES: ReadonlySet<string> = new Set([
  'ACTIVE',
  'ARCHIVED',
]);

export const ADDON_KINDS: ReadonlySet<string> = new Set([
  'FEATURE',
  'SMS_PACK',
  'USERS',
  'SHOPS',
]);

export const OFFER_DISCOUNT_TYPES: ReadonlySet<string> = new Set([
  'PERCENT',
  'FIXED_MINOR',
]);

export const OFFER_STATUSES: ReadonlySet<string> = new Set([
  'DRAFT',
  'ACTIVE',
  'PAUSED',
  'ENDED',
]);

export const INVOICE_KINDS: ReadonlySet<string> = new Set([
  'PLAN_RENEWAL',
  'PLAN_UPGRADE',
  'ADDON',
  'SMS_PACK',
  'FEATURE_UNLOCK',
  'MANUAL',
]);

export const INVOICE_STATUSES: ReadonlySet<string> = new Set([
  'UNPAID',
  'VERIFICATION_PENDING',
  'PAID',
  'VOID',
  'REFUNDED',
]);

export const PAYMENT_METHODS: ReadonlySet<string> = new Set([
  'BKASH',
  'NAGAD',
  'ROCKET',
  'BANK',
  'MANUAL',
]);

export const PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  'VERIFICATION_PENDING',
  'APPROVED',
  'REJECTED',
]);

export const REFUND_STATUSES: ReadonlySet<string> = new Set([
  'REQUESTED',
  'COMPLETED',
  'REJECTED',
]);

export const SMS_LEDGER_KINDS: ReadonlySet<string> = new Set([
  'PURCHASE',
  'GRANT',
  'USAGE',
  'ADJUSTMENT',
  'REFUND',
]);

export const USAGE_PERIODS: ReadonlySet<string> = new Set([
  'NONE',
  'LIFETIME',
  'MONTHLY',
  'DAILY',
]);

export const SUPPORT_REQUEST_STATUSES: ReadonlySet<string> = new Set([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'REVOKED',
  'EXPIRED',
  'CONSUMED',
]);

export const ALLOWED_SAAS_SETTING_KEYS: ReadonlySet<string> = new Set([
  'payment_channels',
  'default_trial_days',
  'default_grace_days',
  'support_contact',
]);

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function cleanText(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  if (!PLAIN_TEXT_RE.test(value)) return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

export function parseIntInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^-?[0-9]+$/.test(value.trim())) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export function parseSafeLimit(value: unknown, defaultLimit = 50, maxLimit = 200): number {
  const parsed = parseIntInRange(value, 1, maxLimit);
  return parsed ?? defaultLimit;
}

export function parseTimestampMs(value: unknown): number | null {
  if (!Number.isSafeInteger(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

export function computeDhakaYearMonth(nowMs: number): string {
  const shifted = new Date(nowMs + DHAKA_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function generateDocumentNumber(prefix: 'INV' | 'PAY' | 'RFD', nowMs: number): string {
  const shifted = new Date(nowMs + DHAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}

export function applyOfferDiscount(
  baseMinor: number,
  offer: { readonly discountType: string; readonly discountValue: number },
): number {
  if (baseMinor <= 0) return 0;
  if (offer.discountType === 'PERCENT') {
    const pct = Math.min(Math.max(offer.discountValue, 0), 100);
    return Math.max(0, baseMinor - Math.round((baseMinor * pct) / 100));
  }
  return Math.max(0, baseMinor - offer.discountValue);
}

export function computeStackedSubscriptionEndMs(
  currentEndsAtMs: number | null,
  months: number,
  nowMs: number,
): number {
  const addMs = months * MONTH_DAYS * DAY_MS;
  const baseMs = currentEndsAtMs !== null && currentEndsAtMs > nowMs ? currentEndsAtMs : nowMs;
  return baseMs + addMs;
}

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function normalizeTrxId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  if (!TRX_ID_RE.test(normalized)) return null;
  return normalized;
}

export function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /UNIQUE constraint failed/i.test(msg);
}

export function isOperationIdUniqueError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /UNIQUE constraint failed:\s*[a-z0-9_]+\.operation_id\b/i.test(msg);
}

export function isCheckConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /CHECK constraint failed/i.test(msg);
}

export function validateFeatureList(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const key = item.trim().toLowerCase();
    if (!FEATURE_KEY_RE.test(key)) return null;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function validateSaasSettingEntry(
  key: string,
  value: unknown,
): { readonly ok: true; readonly json: string } | { readonly ok: false; readonly message: string } {
  if (!ALLOWED_SAAS_SETTING_KEYS.has(key)) {
    return { ok: false, message: `Unsupported setting key: ${key}` };
  }
  if (key === 'default_trial_days') {
    const n = parseIntInRange(value, 1, 90);
    if (n === null) return { ok: false, message: 'default_trial_days must be an integer between 1 and 90.' };
    return { ok: true, json: JSON.stringify(n) };
  }
  if (key === 'default_grace_days') {
    const n = parseIntInRange(value, 0, 60);
    if (n === null) return { ok: false, message: 'default_grace_days must be an integer between 0 and 60.' };
    return { ok: true, json: JSON.stringify(n) };
  }
  if (key === 'payment_channels') {
    if (!isPlainObject(value)) {
      return { ok: false, message: 'payment_channels must be a JSON object.' };
    }
    const serialized = JSON.stringify(value);
    if (serialized.length > 4096) {
      return { ok: false, message: 'payment_channels exceeds maximum size.' };
    }
    return { ok: true, json: serialized };
  }
  if (key === 'support_contact') {
    if (!isPlainObject(value)) {
      return { ok: false, message: 'support_contact must be a JSON object.' };
    }
    const serialized = JSON.stringify(value);
    if (serialized.length > 2048) {
      return { ok: false, message: 'support_contact exceeds maximum size.' };
    }
    return { ok: true, json: serialized };
  }
  return { ok: false, message: 'Invalid setting entry.' };
}
