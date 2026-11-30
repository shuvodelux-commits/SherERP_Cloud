/**
 * SherERP Live Settings & All-6-Templates Invoice Design Read Adapter
 * (`/api/owner/settings` + `/api/owner/settings/invoice-design`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Normalizes Shop branding + all 6 HisabIQ_ui invoice designs
 *   (`standard`, `classic`, `compact`, `modern`, `elegant`, `bold`),
 *   all 4 paper formats (`a4`, `80mm`, `58mm`, `pad`), all 3 document languages
 *   (`en`, `mixed`, `bn`), brand colors, footer text, pad offset, and all 15 content toggles.
 * - Persists verified online snapshots into IndexedDB (`snapshots['settings_invoice_design']`).
 * - Fails closed on `401`/`403` without serving stale cached data.
 */
import {
  brandColors,
  contentToggles,
  invoiceDesigns,
  paperOptions,
  type InvoiceContentKey,
  type InvoiceDesignId,
  type PaperSize,
} from '../settings/magic/invoice/invoiceDesigns';
import {
  defaultInvoiceDesign,
  type InvoiceDesignSettings,
} from '../settings/magic/invoice/invoiceState';
import type { DocLanguage } from '../settings/magic/invoice/bangla';
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const SETTINGS_SNAPSHOT_KEY = 'settings_invoice_design';

export interface SherErpShopBranding {
  readonly shopName: string;
  readonly shopNameBn: string;
  readonly phone: string;
  readonly address: string;
  readonly addressBn: string;
  readonly currencySymbol: string;
  readonly timezone: string;
  readonly logoDataUri: string | null;
}

export interface SherErpSettingsPayload {
  readonly branding: SherErpShopBranding;
  readonly invoiceDesign: InvoiceDesignSettings;
  readonly invoiceDesignEndpointAvailable: boolean;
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

const DESIGN_IDS = new Set<InvoiceDesignId>(invoiceDesigns.map(d => d.id));
const PAPER_IDS = new Set<PaperSize>(paperOptions.map(p => p.id));
const DOC_LANGS = new Set<DocLanguage>(['en', 'mixed', 'bn']);
const SAFE_LOGO_DATA_URI_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

export function normalizeInvoiceDesignId(raw: unknown): InvoiceDesignId {
  const key = asString(raw).toLowerCase();
  if (DESIGN_IDS.has(key as InvoiceDesignId)) {
    return key as InvoiceDesignId;
  }
  return defaultInvoiceDesign.design;
}

export function normalizePaperSize(raw: unknown): PaperSize {
  const key = asString(raw).toLowerCase();
  if (PAPER_IDS.has(key as PaperSize)) {
    return key as PaperSize;
  }
  if (key.includes('80')) return '80mm';
  if (key.includes('58')) return '58mm';
  if (key.includes('pad')) return 'pad';
  return defaultInvoiceDesign.paper;
}

export function normalizeDocLanguage(raw: unknown): DocLanguage {
  const key = asString(raw).toLowerCase();
  if (DOC_LANGS.has(key as DocLanguage)) {
    return key as DocLanguage;
  }
  if (key === 'bangla' || key === 'bengali') return 'bn';
  if (key === 'english') return 'en';
  return defaultInvoiceDesign.lang;
}

function sanitizeLogoDataUri(raw: unknown): string | null {
  const str = asString(raw);
  if (!str || str.length > 400_000) return null;
  return SAFE_LOGO_DATA_URI_RE.test(str) ? str : null;
}

export function normalizeSherErpSettingsPayload(
  settingsRaw: unknown,
  invoiceDesignRaw: unknown = null,
  invoiceDesignEndpointAvailable = true,
): SherErpSettingsPayload {
  const sOuter = asRecord(settingsRaw);
  const sData = asRecord(sOuter?.data) ?? sOuter ?? {};
  const sMap = asRecord(sData.settings) ?? sData;

  const dOuter = asRecord(invoiceDesignRaw);
  const dData = asRecord(dOuter?.data) ?? dOuter ?? {};
  const dMap = asRecord(dData.settings) ?? {};
  const dDesign = asRecord(dData.invoiceDesign) ?? dData;

  const pickSetting = (...keys: string[]): string => {
    for (const k of keys) {
      const fromDesign = asString(dDesign[k]);
      if (fromDesign) return fromDesign;
      const fromDMap = asString(dMap[k]);
      if (fromDMap) return fromDMap;
      const fromSMap = asString(sMap[k]);
      if (fromSMap) return fromSMap;
      const fromSData = asString(sData[k]);
      if (fromSData) return fromSData;
    }
    return '';
  };

  const design = normalizeInvoiceDesignId(
    pickSetting('design', 'template', 'Invoice Template', 'invoiceTemplate'),
  );
  const supportedPapers =
    invoiceDesigns.find(d => d.id === design)?.papers ?? (['a4', '80mm', '58mm', 'pad'] as PaperSize[]);
  const rawPaper = normalizePaperSize(
    pickSetting('paper', 'paperSize', 'Paper Size', 'Invoice Paper Size'),
  );
  const paper = supportedPapers.includes(rawPaper) ? rawPaper : supportedPapers[0];

  const lang = normalizeDocLanguage(
    pickSetting('lang', 'docLang', 'Document Language', 'Invoice Language'),
  );

  const rawAccent = pickSetting('accent', 'brandColor', 'Brand Color', 'Accent Color');
  const accent = /^#[0-9a-fA-F]{6}$/.test(rawAccent)
    ? rawAccent
    : (brandColors.find(c => c.id === rawAccent.toLowerCase())?.hex ?? defaultInvoiceDesign.accent);

  const rawPadOffset = Number(pickSetting('padOffset', 'Pad Offset', 'Business Pad Offset'));
  const padOffset = Number.isFinite(rawPadOffset)
    ? Math.min(80, Math.max(0, Math.round(rawPadOffset)))
    : defaultInvoiceDesign.padOffset;

  const footer = pickSetting('footer', 'Invoice Footer', 'Thank You Line');

  const rawContent = asRecord(dDesign.content) ?? {};
  const content = Object.fromEntries(
    contentToggles.map(t => {
      if (typeof rawContent[t.key] === 'boolean') {
        return [t.key, rawContent[t.key] as boolean];
      }
      return [t.key, defaultInvoiceDesign.content[t.key]];
    }),
  ) as Record<InvoiceContentKey, boolean>;

  const logoDataUri =
    sanitizeLogoDataUri(dData.logoDataUri) ??
    sanitizeLogoDataUri(asRecord(sData.branding)?.logoDataUri) ??
    null;

  return {
    branding: {
      shopName: pickSetting('shopName', 'Shop Name', 'Business Name') || 'My Shop',
      shopNameBn: pickSetting('shopNameBn', 'Shop Name Bangla', 'Business Name Bangla'),
      phone: pickSetting('phone', 'Phone', 'Mobile', 'Shop Phone'),
      address: pickSetting('address', 'Address', 'Shop Address'),
      addressBn: pickSetting('addressBn', 'Address Bangla', 'Shop Address Bangla'),
      currencySymbol: pickSetting('currencySymbol', 'Currency Symbol') || '৳',
      timezone: pickSetting('timezone', 'Timezone') || 'Asia/Dhaka',
      logoDataUri,
    },
    invoiceDesign: {
      design,
      paper,
      lang,
      accent,
      padOffset,
      footer,
      content,
    },
    invoiceDesignEndpointAvailable,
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
      const normalized = normalizeSherErpSettingsPayload(
        cached.data.branding,
        {
          logoDataUri: cached.data.branding?.logoDataUri ?? null,
          invoiceDesign: cached.data.invoiceDesign,
        },
        Boolean(cached.data.invoiceDesignEndpointAvailable),
      );
      return {
        source: 'offline-cache',
        data: normalized,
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
      error: 'Session expired. Sign in again to load shop settings & invoice designs.',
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

  const settingsBody = settingsRes && settingsRes.ok ? await settingsRes.json().catch(() => null) : null;
  const designBody = designRes && designRes.ok ? await designRes.json().catch(() => null) : null;

  const payload = normalizeSherErpSettingsPayload(
    settingsBody,
    designBody,
    Boolean(designRes && designRes.ok),
  );

  const saved = await db.putSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY, payload);
  return {
    source: 'live',
    data: payload,
    updatedAtMs: saved.updatedAtMs,
  };
}
