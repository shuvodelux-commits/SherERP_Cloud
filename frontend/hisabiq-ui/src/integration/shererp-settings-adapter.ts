/**
 * SherERP Live Settings & Invoice Design Adapter
 * (`/api/owner/settings` + `/api/owner/settings/invoice-design`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Unlocks and normalizes all 6 HisabIQ_ui invoice designs (`standard`, `classic`, `compact`,
 *   `modern`, `elegant`, `bold`), 4 paper formats (`a4`, `80mm`, `58mm`, `pad`), 3 languages
 *   (`en`, `mixed`, `bn`), brand accent colors, pad offset, footer, and 15 content toggles.
 * - Persists snapshots and local design selections in IndexedDB (`snapshots['settings_invoice_design']`).
 * - Fails closed on `401`/`403` without serving stale cached data.
 */
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const SETTINGS_SNAPSHOT_KEY = 'settings_invoice_design';

export const ALL_INVOICE_DESIGN_IDS = [
  'standard',
  'classic',
  'compact',
  'modern',
  'elegant',
  'bold',
] as const;

export type SherErpInvoiceDesignId = (typeof ALL_INVOICE_DESIGN_IDS)[number];

export const ALL_PAPER_SIZES = ['a4', '80mm', '58mm', 'pad'] as const;
export type SherErpPaperSize = (typeof ALL_PAPER_SIZES)[number];

export const ALL_DOC_LANGUAGES = ['en', 'mixed', 'bn'] as const;
export type SherErpDocLanguage = (typeof ALL_DOC_LANGUAGES)[number];

export const ALL_CONTENT_KEYS = [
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
] as const;

export type SherErpInvoiceContentKey = (typeof ALL_CONTENT_KEYS)[number];

export interface SherErpInvoiceDesignConfig {
  readonly design: SherErpInvoiceDesignId;
  readonly paper: SherErpPaperSize;
  readonly lang: SherErpDocLanguage;
  readonly accent: string;
  readonly padOffset: number;
  readonly footer: string;
  readonly content: Record<SherErpInvoiceContentKey, boolean>;
}

export interface SherErpShopProfile {
  readonly shopName: string;
  readonly shopNameBn: string;
  readonly phone: string;
  readonly address: string;
  readonly currencySymbol: string;
  readonly logoDataUri: string | null;
}

export interface SherErpSettingsPayload {
  readonly profile: SherErpShopProfile;
  readonly invoiceDesign: SherErpInvoiceDesignConfig;
  readonly settingsAvailable: boolean;
  readonly invoiceDesignAvailable: boolean;
  readonly rawSettings: Readonly<Record<string, string>>;
}

export type SettingsDataSource =
  | 'live'
  | 'offline-cache'
  | 'empty-offline'
  | 'unauthorized'
  | 'error';

export interface SherErpSettingsResult {
  readonly source: SettingsDataSource;
  readonly data: SherErpSettingsPayload | null;
  readonly updatedAtMs: number | null;
  readonly error?: string;
}

export interface FetchSherErpSettingsOptions {
  readonly db?: SherErpOfflineDb;
  readonly fetchImpl?: typeof fetch;
  readonly isOnline?: () => boolean;
}

const DEFAULT_OFF_CONTENT = new Set<SherErpInvoiceContentKey>(['address', 'sku', 'serial']);

export function createDefaultInvoiceDesign(): SherErpInvoiceDesignConfig {
  const content = Object.fromEntries(
    ALL_CONTENT_KEYS.map(key => [key, !DEFAULT_OFF_CONTENT.has(key)]),
  ) as Record<SherErpInvoiceContentKey, boolean>;
  return {
    design: 'standard',
    paper: 'a4',
    lang: 'mixed',
    accent: '#0d7c74',
    padOffset: 30,
    footer: '',
    content,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

export function normalizeDesignId(value: unknown): SherErpInvoiceDesignId {
  const raw = asString(value).toLowerCase();
  for (const id of ALL_INVOICE_DESIGN_IDS) {
    if (raw === id) return id;
  }
  return 'standard';
}

export function normalizePaperSize(value: unknown): SherErpPaperSize {
  const raw = asString(value).toLowerCase().replace(/\s+/g, '');
  if (raw === '80mm' || raw === 'thermal80' || raw === '80') return '80mm';
  if (raw === '58mm' || raw === 'thermal58' || raw === '58') return '58mm';
  if (raw === 'pad' || raw === 'businesspad' || raw === 'letterhead') return 'pad';
  return 'a4';
}

export function normalizeDocLanguage(value: unknown): SherErpDocLanguage {
  const raw = asString(value).toLowerCase();
  if (raw === 'bn' || raw === 'bangla' || raw === 'bengali') return 'bn';
  if (raw === 'en' || raw === 'english') return 'en';
  return 'mixed';
}

function normalizeAccent(value: unknown): string {
  const raw = asString(value);
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : '#0d7c74';
}

function normalizePadOffset(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 30;
  return Math.max(0, Math.min(120, Math.round(num)));
}

function extractSettingsMap(raw: unknown): Record<string, string> {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const settingsObj = asRecord(dataRec.settings) ?? dataRec;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(settingsObj)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = String(val).trim();
    }
  }
  return out;
}

function pickSetting(map: Record<string, string>, keys: readonly string[]): string {
  for (const key of keys) {
    if (map[key]) return map[key];
  }
  return '';
}

export function normalizeSherErpInvoiceDesign(
  raw: unknown,
  fallback?: Partial<SherErpInvoiceDesignConfig>,
): SherErpInvoiceDesignConfig {
  const defaults = createDefaultInvoiceDesign();
  const base: SherErpInvoiceDesignConfig = {
    ...defaults,
    ...fallback,
    content: { ...defaults.content, ...(fallback?.content ?? {}) },
  };
  const map = extractSettingsMap(raw);
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const directDesign = asRecord(dataRec.invoiceDesign) ?? asRecord(dataRec.designConfig) ?? dataRec;

  const designVal =
    asString(directDesign.design ?? directDesign.template) ||
    pickSetting(map, ['Invoice Design', 'Invoice Template', 'invoiceDesign', 'invoiceTemplate']);
  const paperVal =
    asString(directDesign.paper ?? directDesign.paperSize) ||
    pickSetting(map, ['Invoice Paper Size', 'Paper Size', 'paperSize', 'paper']);
  const langVal =
    asString(directDesign.lang ?? directDesign.language) ||
    pickSetting(map, ['Invoice Language', 'Document Language', 'invoiceLanguage', 'lang']);
  const accentVal =
    asString(directDesign.accent ?? directDesign.accentColor) ||
    pickSetting(map, ['Invoice Accent Color', 'Accent Color', 'accentColor', 'accent']);
  const padVal =
    directDesign.padOffset ??
    pickSetting(map, ['Invoice Pad Offset', 'Pad Offset', 'padOffset']);
  const footerVal =
    asString(directDesign.footer ?? directDesign.footerText) ||
    pickSetting(map, ['Invoice Footer', 'Footer Note', 'Receipt Footer', 'footer']);

  const content = { ...base.content };
  const rawContent = asRecord(directDesign.content);
  if (rawContent) {
    for (const key of ALL_CONTENT_KEYS) {
      if (typeof rawContent[key] === 'boolean') {
        content[key] = rawContent[key] as boolean;
      }
    }
  }

  return {
    design: designVal ? normalizeDesignId(designVal) : base.design,
    paper: paperVal ? normalizePaperSize(paperVal) : base.paper,
    lang: langVal ? normalizeDocLanguage(langVal) : base.lang,
    accent: accentVal ? normalizeAccent(accentVal) : base.accent,
    padOffset: padVal !== undefined && padVal !== '' ? normalizePadOffset(padVal) : base.padOffset,
    footer: footerVal || base.footer,
    content,
  };
}

export function normalizeSherErpSettings(
  settingsRaw: unknown,
  invoiceDesignRaw: unknown,
  cachedDesign?: Partial<SherErpInvoiceDesignConfig>,
): SherErpSettingsPayload {
  const settingsMap = extractSettingsMap(settingsRaw);
  const designMap = extractSettingsMap(invoiceDesignRaw);
  const mergedMap: Record<string, string> = { ...settingsMap, ...designMap };

  const designOuter = asRecord(invoiceDesignRaw);
  const designData = asRecord(designOuter?.data) ?? designOuter ?? {};
  const logoRaw =
    asString(designData.logoDataUri) ||
    pickSetting(mergedMap, ['Invoice Logo Data URI', 'logoDataUri']);
  const logoDataUri =
    logoRaw && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(logoRaw) ? logoRaw : null;

  const profile: SherErpShopProfile = {
    shopName:
      pickSetting(mergedMap, ['Shop Name', 'Business Name', 'shopName', 'businessName']) ||
      'My Business',
    shopNameBn: pickSetting(mergedMap, ['Shop Name (Bangla)', 'Business Name (Bangla)', 'shopNameBn']),
    phone: pickSetting(mergedMap, ['Shop Phone', 'Phone', 'Mobile', 'phone']),
    address: pickSetting(mergedMap, ['Shop Address', 'Address', 'address']),
    currencySymbol: pickSetting(mergedMap, ['Currency Symbol', 'currencySymbol']) || '৳',
    logoDataUri,
  };

  const invoiceDesign = normalizeSherErpInvoiceDesign(
    { data: { settings: mergedMap, invoiceDesign: designData.invoiceDesign ?? designData } },
    cachedDesign,
  );

  return {
    profile,
    invoiceDesign,
    settingsAvailable: Object.keys(settingsMap).length > 0,
    invoiceDesignAvailable: Object.keys(designMap).length > 0 || Boolean(logoDataUri),
    rawSettings: mergedMap,
  };
}

export async function saveSherErpInvoiceDesignPreference(
  nextDesign: SherErpInvoiceDesignConfig,
  options: { readonly db?: SherErpOfflineDb } = {},
): Promise<SherErpSettingsPayload | null> {
  const db = options.db ?? getBrowserOfflineDb();
  const cached = await db.getSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY);
  const normalizedDesign = normalizeSherErpInvoiceDesign({ data: { invoiceDesign: nextDesign } });
  const base: SherErpSettingsPayload = cached?.data
    ? {
        ...cached.data,
        invoiceDesign: normalizedDesign,
      }
    : {
        profile: {
          shopName: 'My Business',
          shopNameBn: '',
          phone: '',
          address: '',
          currencySymbol: '৳',
          logoDataUri: null,
        },
        invoiceDesign: normalizedDesign,
        settingsAvailable: false,
        invoiceDesignAvailable: true,
        rawSettings: {},
      };
  await db.putSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY, base);
  return base;
}

export async function fetchSherErpSettings(
  options: FetchSherErpSettingsOptions = {},
): Promise<SherErpSettingsResult> {
  const db = options.db ?? getBrowserOfflineDb();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const checkOnline =
    options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));

  const readCached = async (): Promise<SherErpSettingsResult> => {
    const cached = await db.getSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY);
    if (cached && cached.data && cached.data.invoiceDesign) {
      return {
        source: 'offline-cache',
        data: {
          ...cached.data,
          invoiceDesign: normalizeSherErpInvoiceDesign({ data: { invoiceDesign: cached.data.invoiceDesign } }),
        },
        updatedAtMs: cached.updatedAtMs,
      };
    }
    return {
      source: 'empty-offline',
      data: null,
      updatedAtMs: null,
    };
  };

  if (!checkOnline()) {
    return readCached();
  }

  let settingsRes: Response | null = null;
  let designRes: Response | null = null;
  try {
    const reqInit: RequestInit = {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    };
    [settingsRes, designRes] = await Promise.all([
      fetchImpl('/api/owner/settings', reqInit),
      fetchImpl('/api/owner/settings/invoice-design', reqInit),
    ]);
  } catch (err) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: err instanceof Error ? err.message : 'Network error loading settings',
    };
  }

  if (
    settingsRes?.status === 401 ||
    settingsRes?.status === 403 ||
    designRes?.status === 401 ||
    designRes?.status === 403
  ) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load settings & invoice designs.',
    };
  }

  if (!settingsRes?.ok && !designRes?.ok) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Settings unavailable (HTTP ${settingsRes?.status ?? 0}/${designRes?.status ?? 0})`,
    };
  }

  const prevCached = await db.getSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY);
  const settingsBody = settingsRes?.ok ? await settingsRes.json().catch(() => ({})) : {};
  const designBody = designRes?.ok ? await designRes.json().catch(() => ({})) : {};

  const payload = normalizeSherErpSettings(
    settingsBody,
    designBody,
    prevCached?.data?.invoiceDesign,
  );
  const saved = await db.putSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY, payload);
  return {
    source: 'live',
    data: payload,
    updatedAtMs: saved.updatedAtMs,
  };
}
