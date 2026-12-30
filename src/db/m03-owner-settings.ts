/**
 * M03 Owner Shop D1 Settings & Invoice Design adapter (M13-DB1 TypeScript).
 * Reuses M09 source-faithful projections and update preflight, guarded by
 * SQL-time shop_identity + shop_owner_write_grant authority.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import {
  projectSettingsBootstrap,
  projectInvoiceDesignBootstrap,
} from '../modules/settings-invoice-bootstrap-read.ts';
import { planSettingsUpdate } from '../modules/settings-update-preflight.ts';
import {
  BUSINESS_PROFILE_V1_KEY,
  normalizeHisabiqBusinessProfileV1,
  type BusinessProfileV1,
} from '../modules/business-type-presets.ts';
import {
  LOT_SELLING_PRICE_SETTING_KEY,
  validateLotSellingPriceMode,
} from './m05-lot-pricing-and-draws.ts';
import { AUTO_SAVE_CUSTOMERS_SETTING_KEY } from './m06-owner-sale-edit-and-customer-rules.ts';
import { SALES_TOGGLE_KEYS } from './m06-sales-returns-delivery-engine.ts';
import { PURCHASE_TOGGLE_KEYS } from './m05-purchase-landed-cost-engine.ts';
import {
  DISCOUNT_LIMIT_KEY,
  POSTING_LOCK_DATE_KEY,
  PRICE_OVERRIDE_KEY,
  normalizeDiscountLimitValue,
  normalizeLockDateValue,
  normalizePriceOverrideValue,
} from './m06-sales-guardrails.ts';

export { BUSINESS_PROFILE_V1_KEY, normalizeHisabiqBusinessProfileV1 };
export const SHOW_MULTI_ROLE_BALANCE_SETTING_KEY = 'Show Multi-Role Balance On Receipts' as const;

export interface SettingsWriteEntry {
  readonly key: string;
  readonly value: unknown;
}

export interface InvoiceDesignV2ContentToggles {
  readonly logo: boolean;
  readonly businessInfo: boolean;
  readonly customer: boolean;
  readonly phone: boolean;
  readonly address: boolean;
  readonly sku: boolean;
  readonly discount: boolean;
  readonly payments: boolean;
  readonly due: boolean;
  readonly amountWords: boolean;
  readonly signatures: boolean;
  readonly serial: boolean;
  readonly warranty: boolean;
  readonly servedBy: boolean;
  readonly terms: boolean;
}

export interface NormalizedHisabiqInvoiceDesignV2 {
  readonly design: string;
  readonly paper: string;
  readonly lang: string;
  readonly accent: string;
  readonly padOffset: number;
  readonly footer: string;
  readonly content: InvoiceDesignV2ContentToggles;
}

export type NormalizeInvoiceDesignV2Result =
  | { readonly ok: true; readonly value: NormalizedHisabiqInvoiceDesignV2 }
  | { readonly ok: false; readonly message: string };

export interface DashboardLayoutWidgetV1 {
  readonly id: string;
  readonly visible: boolean;
}

export type NormalizeDashboardLayoutV1Result =
  | { readonly ok: true; readonly value: DashboardLayoutWidgetV1[] }
  | { readonly ok: false; readonly message: string };

export interface SettingsWriteOutcome {
  readonly status: 'saved' | 'denied' | 'invalid' | 'removed';
  readonly message?: string;
  readonly dataUri?: string;
  readonly design?: NormalizedHisabiqInvoiceDesignV2;
  readonly layout?: DashboardLayoutWidgetV1[];
  readonly profile?: BusinessProfileV1;
}

interface SettingRow {
  readonly key: unknown;
  readonly value: unknown;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

interface PlanSettingsUpdateResult {
  readonly success: boolean;
  readonly message?: string;
  readonly writes: readonly SettingsWriteEntry[];
}

const MAX_SETTINGS_ROWS = 256;
const LOGO_KEY = 'Invoice Logo Data URI';
const ALLOWED_LOGO_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_LOGO_BYTES = 1.5 * 1024 * 1024;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

async function readSettingsMap(db: D1DatabaseLike): Promise<Record<string, string>> {
  const res = await db
    .prepare('SELECT key, value FROM settings ORDER BY row_id ASC LIMIT ?')
    .bind(MAX_SETTINGS_ROWS + 1)
    .all<SettingRow>();
  if (res?.success !== true || !Array.isArray(res.results) || res.results.length > MAX_SETTINGS_ROWS) {
    throw new Error('Settings read unavailable');
  }
  const map: Record<string, string> = Object.create(null);
  for (const row of res.results) {
    if (!row || typeof row.key !== 'string' || typeof row.value !== 'string') {
      throw new Error('Invalid Settings row');
    }
    if (!row.key.trim() || FORBIDDEN_KEYS.has(row.key)) {
      throw new Error('Unsafe Settings key');
    }
    map[row.key] = row.value;
  }
  return map;
}

export async function readOwnerSettingsBootstrap(db: D1DatabaseLike): Promise<unknown> {
  const map = await readSettingsMap(db);
  const publicSettings: Record<string, string> = Object.create(null);
  for (const key of SALES_TOGGLE_KEYS) {
    publicSettings[key] = 'false';
  }
  for (const key of PURCHASE_TOGGLE_KEYS) {
    publicSettings[key] = 'false';
  }
  publicSettings[SHOW_MULTI_ROLE_BALANCE_SETTING_KEY] = 'false';
  for (const [k, v] of Object.entries(map)) {
    if (k !== LOGO_KEY) publicSettings[k] = v;
  }
  return projectSettingsBootstrap(publicSettings, []);
}

export async function readOwnerInvoiceDesignBootstrap(db: D1DatabaseLike): Promise<unknown> {
  const map = await readSettingsMap(db);
  const logoDataUri = typeof map[LOGO_KEY] === 'string' ? map[LOGO_KEY] : '';
  const publicSettings: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(map)) {
    if (k !== LOGO_KEY) publicSettings[k] = v;
  }
  return projectInvoiceDesignBootstrap(publicSettings, logoDataUri);
}

async function applySettingsWrites(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
  writes: readonly SettingsWriteEntry[],
): Promise<{ readonly status: 'saved' | 'denied' }> {
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };
  const { db, sql, bindings: authBindings } = auth;

  const statements = writes.map(({ key, value }) =>
    db
      .prepare(
        `INSERT INTO settings(key, value)
       SELECT ?, ? WHERE ${sql}
       ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE ${sql}`,
      )
      .bind(key, String(value), ...authBindings, ...authBindings),
  );
  statements.push(db.prepare(`SELECT ${sql} AS allowed`).bind(...authBindings));

  const results = await db.batch<D1QueryResultLike<AllowedGateRow>>(statements);
  if (results.some((r) => r?.success !== true)) {
    throw new Error('Settings write unavailable');
  }
  const gate = results[results.length - 1]?.results?.[0];
  if (gate?.allowed !== 1) return { status: 'denied' };
  return { status: 'saved' };
}

export async function updateOwnerSettings(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, payload }: { readonly token?: unknown; readonly payload?: unknown } = {},
): Promise<SettingsWriteOutcome> {
  const plan = planSettingsUpdate(payload, []) as PlanSettingsUpdateResult;
  if (!plan.success) {
    return { status: 'invalid', message: plan.message || 'Invalid settings payload.' };
  }
  const writes: SettingsWriteEntry[] = [...plan.writes];
  if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'Require Cash Session')) {
    const raw = (payload as Record<string, unknown>)['Require Cash Session'];
    const norm =
      typeof raw === 'boolean'
        ? raw
        : String(raw ?? '').trim().toLowerCase() === 'true' || String(raw ?? '').trim() === '1';
    if (
      typeof raw !== 'boolean' &&
      !['true', 'false', '1', '0', ''].includes(String(raw ?? '').trim().toLowerCase())
    ) {
      return { status: 'invalid', message: '"Require Cash Session" must be a boolean.' };
    }
    writes.push({ key: 'Require Cash Session', value: norm ? 'true' : 'false' });
  }
  if (payload && typeof payload === 'object' && Object.hasOwn(payload, LOT_SELLING_PRICE_SETTING_KEY)) {
    const mode = validateLotSellingPriceMode((payload as Record<string, unknown>)[LOT_SELLING_PRICE_SETTING_KEY]);
    if (!mode) {
      return {
        status: 'invalid',
        message: `"${LOT_SELLING_PRICE_SETTING_KEY}" must be one of master_price, per_lot_price, or latest_lot_price.`,
      };
    }
    writes.push({ key: LOT_SELLING_PRICE_SETTING_KEY, value: mode });
  }
  if (payload && typeof payload === 'object' && Object.hasOwn(payload, AUTO_SAVE_CUSTOMERS_SETTING_KEY)) {
    const raw = (payload as Record<string, unknown>)[AUTO_SAVE_CUSTOMERS_SETTING_KEY];
    const norm =
      typeof raw === 'boolean'
        ? raw
        : String(raw ?? '').trim().toLowerCase() === 'true' || String(raw ?? '').trim() === '1';
    if (
      typeof raw !== 'boolean' &&
      !['true', 'false', '1', '0', ''].includes(String(raw ?? '').trim().toLowerCase())
    ) {
      return { status: 'invalid', message: `"${AUTO_SAVE_CUSTOMERS_SETTING_KEY}" must be a boolean.` };
    }
    writes.push({ key: AUTO_SAVE_CUSTOMERS_SETTING_KEY, value: norm ? 'true' : 'false' });
  }
  if (payload && typeof payload === 'object') {
    for (const toggleKey of [...SALES_TOGGLE_KEYS, ...PURCHASE_TOGGLE_KEYS, SHOW_MULTI_ROLE_BALANCE_SETTING_KEY]) {
      if (!Object.hasOwn(payload, toggleKey)) continue;
      const raw = (payload as Record<string, unknown>)[toggleKey];
      const norm =
        typeof raw === 'boolean'
          ? raw
          : String(raw ?? '').trim().toLowerCase() === 'true' || String(raw ?? '').trim() === '1';
      if (
        typeof raw !== 'boolean' &&
        !['true', 'false', '1', '0', ''].includes(String(raw ?? '').trim().toLowerCase())
      ) {
        return { status: 'invalid', message: `"${toggleKey}" must be a boolean.` };
      }
      writes.push({ key: toggleKey, value: norm ? 'true' : 'false' });
    }
    if (Object.hasOwn(payload, POSTING_LOCK_DATE_KEY) || Object.hasOwn(payload, 'lockDate')) {
      const rec = payload as Record<string, unknown>;
      const raw = Object.hasOwn(rec, POSTING_LOCK_DATE_KEY) ? rec[POSTING_LOCK_DATE_KEY] : rec.lockDate;
      const norm = normalizeLockDateValue(raw);
      if (norm === null) {
        return { status: 'invalid', message: `"${POSTING_LOCK_DATE_KEY}" must be YYYY-MM-DD or empty.` };
      }
      writes.push({ key: POSTING_LOCK_DATE_KEY, value: norm });
      if (Object.hasOwn(rec, 'lockDate')) writes.push({ key: 'lockDate', value: norm });
    }
    if (Object.hasOwn(payload, DISCOUNT_LIMIT_KEY) || Object.hasOwn(payload, 'discountLimit')) {
      const rec = payload as Record<string, unknown>;
      const raw = Object.hasOwn(rec, DISCOUNT_LIMIT_KEY) ? rec[DISCOUNT_LIMIT_KEY] : rec.discountLimit;
      const norm = normalizeDiscountLimitValue(raw);
      if (norm === null) {
        return { status: 'invalid', message: `"${DISCOUNT_LIMIT_KEY}" must be a percentage between 0 and 100.` };
      }
      writes.push({ key: DISCOUNT_LIMIT_KEY, value: norm });
      if (Object.hasOwn(rec, 'discountLimit')) writes.push({ key: 'discountLimit', value: norm });
    }
    if (Object.hasOwn(payload, PRICE_OVERRIDE_KEY) || Object.hasOwn(payload, 'priceOverride')) {
      const rec = payload as Record<string, unknown>;
      const raw = Object.hasOwn(rec, PRICE_OVERRIDE_KEY) ? rec[PRICE_OVERRIDE_KEY] : rec.priceOverride;
      const norm = normalizePriceOverrideValue(raw);
      if (norm === null) {
        return {
          status: 'invalid',
          message: `"${PRICE_OVERRIDE_KEY}" must be Owner only, Authorized employee, Allow all, or empty.`,
        };
      }
      writes.push({ key: PRICE_OVERRIDE_KEY, value: norm });
      if (Object.hasOwn(rec, 'priceOverride')) writes.push({ key: 'priceOverride', value: norm });
    }
  }
  if (writes.length === 0) return { status: 'saved' };
  return applySettingsWrites(scope, token, writes);
}

export async function uploadOwnerInvoiceLogo(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    base64,
    mimeType,
  }: { readonly token?: unknown; readonly base64?: unknown; readonly mimeType?: unknown } = {},
): Promise<SettingsWriteOutcome> {
  if (typeof mimeType !== 'string' || !ALLOWED_LOGO_MIME.has(mimeType)) {
    return {
      status: 'invalid',
      message: 'Unsupported logo image type. Use PNG, JPEG, WebP, or GIF.',
    };
  }
  if (typeof base64 !== 'string' || !base64 || !CANONICAL_BASE64.test(base64)) {
    return { status: 'invalid', message: 'Invalid base64 logo payload.' };
  }
  const pad = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const bytes = (base64.length / 4) * 3 - pad;
  if (bytes <= 0 || bytes > MAX_LOGO_BYTES) {
    return { status: 'invalid', message: 'Logo image exceeds 1.5 MB limit.' };
  }
  const dataUri = `data:${mimeType};base64,${base64}`;
  const res = await applySettingsWrites(scope, token, [{ key: LOGO_KEY, value: dataUri }]);
  if (res.status !== 'saved') return res;
  return { status: 'saved', dataUri };
}

export async function removeOwnerInvoiceLogo(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token }: { readonly token?: unknown } = {},
): Promise<SettingsWriteOutcome> {
  const res = await applySettingsWrites(scope, token, [{ key: LOGO_KEY, value: '' }]);
  if (res.status !== 'saved') return res;
  return { status: 'removed' };
}

export const INVOICE_DESIGN_V2_KEY = 'HisabIQ Invoice Design v2';
const DESIGN_V2_IDS = new Set(['standard', 'classic', 'compact', 'modern', 'elegant', 'bold']);
const DESIGN_V2_PAPERS = new Set(['a4', '80mm', '58mm', 'pad']);
const DESIGN_V2_LANGS = new Set(['en', 'mixed', 'bn']);
const DESIGN_V2_HEX_RE = /^#[0-9a-f]{6}$/i;
const DESIGN_V2_CONTENT_KEYS: readonly (keyof InvoiceDesignV2ContentToggles)[] = [
  'logo',
  'businessInfo',
  'customer',
  'phone',
  'address',
  'sku',
  'discount',
  'payments',
  'due',
  'amountWords',
  'signatures',
  'serial',
  'warranty',
  'servedBy',
  'terms',
];
const DEFAULT_ACCENT = '#0d7c74';

export function normalizeHisabiqInvoiceDesignV2(input: unknown): NormalizeInvoiceDesignV2Result {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Invalid invoice design payload.' };
  }
  const rec = input as Record<string, unknown>;
  const design = typeof rec.design === 'string' ? rec.design.trim().toLowerCase() : '';
  const paper = typeof rec.paper === 'string' ? rec.paper.trim().toLowerCase() : '';
  const lang = typeof rec.lang === 'string' ? rec.lang.trim().toLowerCase() : '';
  const accent =
    typeof rec.accent === 'string' && DESIGN_V2_HEX_RE.test(rec.accent.trim())
      ? rec.accent.trim().toLowerCase()
      : '';
  const padOffset = Number(rec.padOffset ?? 30);
  const footer = typeof rec.footer === 'string' ? rec.footer.trim() : '';

  if (!DESIGN_V2_IDS.has(design)) {
    return { ok: false, message: 'Unsupported invoice design.' };
  }
  if (!DESIGN_V2_PAPERS.has(paper)) {
    return { ok: false, message: 'Unsupported invoice paper size.' };
  }
  if (!DESIGN_V2_LANGS.has(lang)) {
    return { ok: false, message: 'Unsupported invoice language.' };
  }
  if (!accent) {
    return { ok: false, message: 'Brand color must be a valid hex color (#rrggbb).' };
  }
  if (!Number.isSafeInteger(padOffset) || padOffset < 0 || padOffset > 100) {
    return { ok: false, message: 'Business Pad offset must be between 0 and 100 mm.' };
  }
  if (footer.length > 2000) {
    return { ok: false, message: 'Invoice footer cannot exceed 2000 characters.' };
  }
  if (!rec.content || typeof rec.content !== 'object' || Array.isArray(rec.content)) {
    return { ok: false, message: 'Invoice content toggles are required.' };
  }
  const rawContent = rec.content as Record<string, unknown>;
  const content: Record<string, boolean> = {};
  for (const key of DESIGN_V2_CONTENT_KEYS) {
    if (typeof rawContent[key] !== 'boolean') {
      return { ok: false, message: `Invalid invoice toggle: ${key}.` };
    }
    content[key] = rawContent[key];
  }

  return {
    ok: true,
    value: {
      design,
      paper,
      lang,
      accent,
      padOffset,
      footer,
      content: content as unknown as InvoiceDesignV2ContentToggles,
    },
  };
}

export function isPremiumHisabiqInvoiceDesign(
  normalized: Pick<NormalizedHisabiqInvoiceDesignV2, 'design' | 'paper' | 'accent'>,
): boolean {
  return (
    normalized.design !== 'standard' ||
    normalized.paper === 'pad' ||
    normalized.accent.toLowerCase() !== DEFAULT_ACCENT
  );
}

export async function saveOwnerInvoiceDesignV2(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, design }: { readonly token?: unknown; readonly design?: unknown } = {},
): Promise<SettingsWriteOutcome> {
  const checked = normalizeHisabiqInvoiceDesignV2(design);
  if (!checked.ok) return { status: 'invalid', message: checked.message };
  const val = checked.value;
  const receiptSize = val.paper === '58mm' ? '58mm' : val.paper === '80mm' ? '80mm' : 'A4';
  const legacyTemplate = val.design.charAt(0).toUpperCase() + val.design.slice(1);
  const writes: SettingsWriteEntry[] = [
    { key: INVOICE_DESIGN_V2_KEY, value: JSON.stringify(val) },
    { key: 'Invoice Template', value: legacyTemplate },
    { key: 'Receipt Size', value: receiptSize },
    { key: 'Invoice Language', value: val.lang },
    { key: 'Invoice Footer', value: val.footer },
  ];
  const res = await applySettingsWrites(scope, token, writes);
  if (res.status !== 'saved') return res;
  return { status: 'saved', design: val };
}

export const DASHBOARD_LAYOUT_V1_KEY = 'HisabIQ Dashboard Layout v1';
const DASHBOARD_WIDGET_IDS = new Set([
  'today-sales',
  'receivable',
  'payable',
  'cash',
  'gross-profit',
  'low-stock',
  'sales-trend',
  'cashflow',
  'recent-sales',
  'dues',
]);

export function normalizeHisabiqDashboardLayoutV1(input: unknown): NormalizeDashboardLayoutV1Result {
  if (!Array.isArray(input) || input.length === 0 || input.length > DASHBOARD_WIDGET_IDS.size) {
    return { ok: false, message: 'Dashboard layout must be a non-empty widget array.' };
  }
  const seen = new Set<string>();
  const normalized: DashboardLayoutWidgetV1[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: 'Invalid dashboard widget entry.' };
    }
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!DASHBOARD_WIDGET_IDS.has(id) || seen.has(id)) {
      return { ok: false, message: `Invalid or duplicate dashboard widget: ${id || 'unknown'}.` };
    }
    if (typeof rec.visible !== 'boolean') {
      return { ok: false, message: `Invalid visibility flag for widget: ${id}.` };
    }
    seen.add(id);
    normalized.push({ id, visible: rec.visible });
  }
  return { ok: true, value: normalized };
}

export async function saveOwnerDashboardLayoutV1(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, layout }: { readonly token?: unknown; readonly layout?: unknown } = {},
): Promise<SettingsWriteOutcome> {
  const checked = normalizeHisabiqDashboardLayoutV1(layout);
  if (!checked.ok) return { status: 'invalid', message: checked.message };
  const res = await applySettingsWrites(scope, token, [
    { key: DASHBOARD_LAYOUT_V1_KEY, value: JSON.stringify(checked.value) },
  ]);
  if (res.status !== 'saved') return res;
  return { status: 'saved', layout: checked.value };
}

export async function saveOwnerBusinessProfileV1(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, profile }: { readonly token?: unknown; readonly profile?: unknown } = {},
): Promise<SettingsWriteOutcome> {
  const checked = normalizeHisabiqBusinessProfileV1(profile);
  if (!checked.ok) return { status: 'invalid', message: checked.message };
  const res = await applySettingsWrites(scope, token, [
    { key: BUSINESS_PROFILE_V1_KEY, value: JSON.stringify(checked.value) },
  ]);
  if (res.status !== 'saved') return res;
  return { status: 'saved', profile: checked.value };
}
