/**
 * SherERP Live Settings & All-6 Invoice Designs Read Adapter
 * (`/api/owner/settings` + `/api/owner/settings/invoice-design`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Unlocks and normalizes all 6 HisabIQ_ui invoice designs
 *   (`standard`, `classic`, `compact`, `modern`, `elegant`, `bold`),
 *   all 4 paper sizes (`a4`, `80mm`, `58mm`, `pad`), and all 3 languages (`en`, `mixed`, `bn`).
 * - Persists verified online snapshots into IndexedDB (`snapshots['settings_invoice_design']`).
 * - Degrades gracefully when an individual sub-endpoint is feature-gated (`404`).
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

export const ALL_INVOICE_CONTENT_KEYS = [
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

export type SherErpInvoiceContentKey = (typeof ALL_INVOICE_CONTENT_KEYS)[number];

export interface SherErpInvoiceDesignProfile {
  readonly design: SherErpInvoiceDesignId;
  readonly paper: SherErpPaperSize;
  readonly lang: SherErpDocLanguage;
  readonly accent: string;
  readonly padOffset: number;
  readonly footer: string;
  readonly content: Readonly<Record<SherErpInvoiceContentKey, boolean>>;
}

export interface SherErpShopSettings {
  readonly shopName: string;
  readonly shopNameBn: string;
  readonly phone: string;
  readonly address: string;
  readonly currencySymbol: string;
  readonly timezone: string;
  readonly invoicePrefix: string;
}

export interface SherErpSettingsPayload {
  readonly shop: SherErpShopSettings;
  readonly invoiceDesign: SherErpInvoiceDesignProfile;
  readonly settingsAvailable: boolean;
  readonly invoiceDesignAvailable: boolean;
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

const DEFAULT_OFF_KEYS = new Set<SherErpInvoiceContentKey>(['address', 'sku', 'serial']);

const DESIGN_LOOKUP = new Map<string, SherErpInvoiceDesignId>(
  ALL_INVOICE_DESIGN_IDS.map(id => [id.toLowerCase(), id]),
);

const PAPER_LOOKUP = new Map<string, SherErpPaperSize>([
  ['a4', 'a4'],
  ['80mm', '80mm'],
  ['thermal', '80mm'],
  ['thermal80', '80mm'],
  ['58mm', '58mm'],
  ['thermal58', '58mm'],
  ['pad', 'pad'],
  ['letterhead', 'pad'],
  ['business pad', 'pad'],
]);

const LANG_LOOKUP = new Map<string, SherErpDocLanguage>([
  ['en', 'en'],
  ['english', 'en'],
  ['mixed', 'mixed'],
  ['bilingual', 'mixed'],
  ['bn', 'bn'],
  ['bangla', 'bn'],
  ['bengali', 'bn'],
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function clampPadOffset(value: unknown): number {
  if (value === null || value === undefined || value === '') return 30;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 30;
  return Math.max(0, Math.min(120, Math.round(num)));
}

function sanitizeHexColor(value: unknown): string {
  const s = asString(value);
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : '#0d7c74';
}

export function defaultSherErpInvoiceContent(): Record<SherErpInvoiceContentKey, boolean> {
  return Object.fromEntries(
    ALL_INVOICE_CONTENT_KEYS.map(key => [key, !DEFAULT_OFF_KEYS.has(key)]),
  ) as Record<SherErpInvoiceContentKey, boolean>;
}

export function normalizeSherErpInvoiceDesign(raw: unknown): SherErpInvoiceDesignProfile {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const profileRec =
    asRecord(dataRec.invoiceDesign) ??
    asRecord(dataRec.profile) ??
    asRecord(dataRec.designSettings) ??
    dataRec;

  const rawDesign = asString(profileRec.design ?? profileRec.template ?? profileRec.designId).toLowerCase();
  const design: SherErpInvoiceDesignId = DESIGN_LOOKUP.get(rawDesign) ?? 'standard';

  const rawPaper = asString(profileRec.paper ?? profileRec.paperSize ?? profileRec.pageSize).toLowerCase();
  const paper: SherErpPaperSize = PAPER_LOOKUP.get(rawPaper) ?? 'a4';

  const rawLang = asString(profileRec.lang ?? profileRec.language ?? profileRec.docLanguage).toLowerCase();
  const lang: SherErpDocLanguage = LANG_LOOKUP.get(rawLang) ?? 'mixed';

  const accent = sanitizeHexColor(profileRec.accent ?? profileRec.accentColor ?? profileRec.brandColor);
  const padOffset = clampPadOffset(profileRec.padOffset ?? profileRec.padTopMm ?? profileRec.letterheadOffsetMm);
  const footer = asString(profileRec.footer ?? profileRec.footerNote ?? profileRec.thankYouNote).slice(0, 240);

  const content = defaultSherErpInvoiceContent();
  const rawContent = asRecord(profileRec.content ?? profileRec.toggles ?? profileRec.visibility);
  if (rawContent) {
    for (const key of ALL_INVOICE_CONTENT_KEYS) {
      if (typeof rawContent[key] === 'boolean') {
        content[key] = rawContent[key] as boolean;
      }
    }
  }

  return {
    design,
    paper,
    lang,
    accent,
    padOffset,
    footer,
    content,
  };
}

export function normalizeSherErpShopSettings(raw: unknown): SherErpShopSettings {
  const outer = asRecord(raw);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const settingsRec = asRecord(dataRec.settings) ?? asRecord(dataRec.shop) ?? dataRec;

  return {
    shopName: asString(settingsRec.shopName ?? settingsRec.businessName ?? settingsRec.name),
    shopNameBn: asString(settingsRec.shopNameBn ?? settingsRec.businessNameBn ?? settingsRec.nameBn),
    phone: asString(settingsRec.phone ?? settingsRec.mobile ?? settingsRec.contactPhone),
    address: asString(settingsRec.address ?? settingsRec.shopAddress),
    currencySymbol: asString(settingsRec.currencySymbol ?? settingsRec.currency) || '৳',
    timezone: asString(settingsRec.timezone) || 'Asia/Dhaka',
    invoicePrefix: asString(settingsRec.invoicePrefix ?? settingsRec.salesPrefix) || 'INV-',
  };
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
    if (cached && cached.data && typeof cached.data === 'object') {
      return {
        source: 'offline-cache',
        data: {
          shop: normalizeSherErpShopSettings(cached.data.shop ?? {}),
          invoiceDesign: normalizeSherErpInvoiceDesign(cached.data.invoiceDesign ?? {}),
          settingsAvailable: Boolean(cached.data.settingsAvailable),
          invoiceDesignAvailable: Boolean(cached.data.invoiceDesignAvailable),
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

  const responses = [settingsRes, designRes];
  if (responses.some(r => r && (r.status === 401 || r.status === 403))) {
    return {
      source: 'unauthorized',
      data: null,
      updatedAtMs: null,
      error: 'Session expired. Sign in again to load live shop settings & invoice designs.',
    };
  }

  if (!responses.some(r => r && r.ok)) {
    const cached = await readCached();
    if (cached.source === 'offline-cache') return cached;
    return {
      source: 'error',
      data: null,
      updatedAtMs: null,
      error: `Settings endpoints unavailable (HTTP ${settingsRes?.status ?? 0}/${designRes?.status ?? 0})`,
    };
  }

  let shop = normalizeSherErpShopSettings({});
  let settingsAvailable = false;
  if (settingsRes && settingsRes.ok) {
    try {
      shop = normalizeSherErpShopSettings(await settingsRes.json());
      settingsAvailable = true;
    } catch {
      shop = normalizeSherErpShopSettings({});
    }
  }

  let invoiceDesign = normalizeSherErpInvoiceDesign({});
  let invoiceDesignAvailable = false;
  if (designRes && designRes.ok) {
    try {
      invoiceDesign = normalizeSherErpInvoiceDesign(await designRes.json());
      invoiceDesignAvailable = true;
    } catch {
      invoiceDesign = normalizeSherErpInvoiceDesign({});
    }
  }

  const payload: SherErpSettingsPayload = {
    shop,
    invoiceDesign,
    settingsAvailable,
    invoiceDesignAvailable,
  };

  const saved = await db.putSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY, payload);
  return {
    source: 'live',
    data: payload,
    updatedAtMs: saved.updatedAtMs,
  };
}
