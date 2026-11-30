/**
 * SherERP Live Settings & HisabIQ Invoice Design Read Adapter
 * (`/api/owner/settings` + `/api/owner/settings/invoice-design`)
 * with Offline IndexedDB Snapshot Caching.
 *
 * - Uses HttpOnly cookie auth (`credentials: 'same-origin'`) with zero URL query parameters.
 * - Unlocks and normalizes all 6 HisabIQ_ui invoice designs (`standard`, `classic`, `compact`,
 *   `modern`, `elegant`, `bold`) and all 4 paper layouts (`a4`, `80mm`, `58mm`, `pad`).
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
} from '../settings/magic/invoice/invoiceDesigns.ts';
import {
  defaultInvoiceDesign,
  type InvoiceDesignSettings,
} from '../settings/magic/invoice/invoiceState.ts';
import type { DocLanguage } from '../settings/magic/invoice/bangla.ts';
import {
  getBrowserOfflineDb,
  type SherErpOfflineDb,
} from './shererp-offline-db.ts';

export const SETTINGS_SNAPSHOT_KEY = 'settings_invoice_design';

export const ALL_INVOICE_DESIGN_IDS: readonly InvoiceDesignId[] = invoiceDesigns.map(d => d.id);
export const ALL_PAPER_SIZES: readonly PaperSize[] = paperOptions.map(p => p.id);

export interface SherErpShopProfile {
  readonly shopName: string;
  readonly shopNameBn: string;
  readonly phone: string;
  readonly address: string;
  readonly currencySymbol: string;
  readonly timezone: string;
}

export interface SherErpSettingsPayload {
  readonly profile: SherErpShopProfile;
  readonly invoiceDesign: InvoiceDesignSettings;
  readonly logoDataUri: string | null;
  readonly availableDesigns: readonly InvoiceDesignId[];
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

const DESIGN_ID_SET = new Set<string>(ALL_INVOICE_DESIGN_IDS);
const PAPER_SIZE_SET = new Set<string>(ALL_PAPER_SIZES);
const VALID_ACCENT_SET = new Set<string>(brandColors.map(c => c.hex.toLowerCase()));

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
  if (DESIGN_ID_SET.has(key)) {
    return key as InvoiceDesignId;
  }
  return defaultInvoiceDesign.design;
}

export function normalizePaperSize(raw: unknown): PaperSize {
  const key = asString(raw).toLowerCase();
  if (PAPER_SIZE_SET.has(key)) {
    return key as PaperSize;
  }
  if (key.includes('80')) return '80mm';
  if (key.includes('58')) return '58mm';
  if (key.includes('pad')) return 'pad';
  return defaultInvoiceDesign.paper;
}

export function normalizeDocLanguage(raw: unknown): DocLanguage {
  const key = asString(raw).toLowerCase();
  if (key === 'en' || key === 'english') return 'en';
  if (key === 'bn' || key === 'bangla' || key === 'bengali') return 'bn';
  if (key === 'mixed' || key === 'bilingual') return 'mixed';
  return defaultInvoiceDesign.lang;
}

function normalizeAccentColor(raw: unknown): string {
  const val = asString(raw);
  if (!val) return defaultInvoiceDesign.accent;
  if (VALID_ACCENT_SET.has(val.toLowerCase())) {
    const match = brandColors.find(c => c.hex.toLowerCase() === val.toLowerCase());
    return match ? match.hex : val;
  }
  if (/^#[0-9a-fA-F]{6}$/.test(val)) return val;
  return defaultInvoiceDesign.accent;
}

function normalizePadOffset(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return defaultInvoiceDesign.padOffset;
  return Math.max(0, Math.min(120, Math.round(num)));
}

function normalizeContentFlags(raw: unknown): Record<InvoiceContentKey, boolean> {
  const rec = asRecord(raw);
  const out = { ...defaultInvoiceDesign.content };
  if (!rec) return out;
  for (const toggle of contentToggles) {
    if (typeof rec[toggle.key] === 'boolean') {
      out[toggle.key] = rec[toggle.key] as boolean;
    }
  }
  return out;
}

export function normalizeSherErpInvoiceDesign(
  rawSettings: unknown,
  existingDesign?: Partial<InvoiceDesignSettings> | null,
): InvoiceDesignSettings {
  const outer = asRecord(rawSettings);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const settingsMap = asRecord(dataRec.settings) ?? dataRec;
  const savedStudio = asRecord(dataRec.invoiceDesign) ?? existingDesign ?? null;

  const rawDesign =
    savedStudio?.design ??
    settingsMap['Invoice Template'] ??
    settingsMap['invoiceTemplate'] ??
    settingsMap['design'];
  const rawPaper =
    savedStudio?.paper ??
    settingsMap['Invoice Paper Size'] ??
    settingsMap['invoicePaperSize'] ??
    settingsMap['paper'];
  const rawLang =
    savedStudio?.lang ??
    settingsMap['Invoice Language'] ??
    settingsMap['invoiceLanguage'] ??
    settingsMap['lang'];
  const rawAccent =
    savedStudio?.accent ??
    settingsMap['Invoice Accent Color'] ??
    settingsMap['invoiceAccentColor'] ??
    settingsMap['accent'];
  const rawPadOffset =
    savedStudio?.padOffset ??
    settingsMap['Pad Top Offset'] ??
    settingsMap['padTopOffset'] ??
    settingsMap['padOffset'];
  const rawFooter =
    savedStudio?.footer ??
    settingsMap['Invoice Footer Note'] ??
    settingsMap['invoiceFooterNote'] ??
    settingsMap['footer'];

  const design = normalizeInvoiceDesignId(rawDesign);
  const requestedPaper = normalizePaperSize(rawPaper);
  const designMeta = invoiceDesigns.find(d => d.id === design);
  const paper =
    designMeta && !designMeta.papers.includes(requestedPaper)
      ? designMeta.papers[0]
      : requestedPaper;

  return {
    design,
    paper,
    lang: normalizeDocLanguage(rawLang),
    accent: normalizeAccentColor(rawAccent),
    padOffset: normalizePadOffset(rawPadOffset),
    footer: asString(rawFooter),
    content: normalizeContentFlags(savedStudio?.content),
  };
}

export function normalizeSherErpShopProfile(rawSettings: unknown): SherErpShopProfile {
  const outer = asRecord(rawSettings);
  const dataRec = asRecord(outer?.data) ?? outer ?? {};
  const settingsMap = asRecord(dataRec.settings) ?? dataRec;
  const profileRec = asRecord(dataRec.profile) ?? settingsMap;

  return {
    shopName:
      asString(profileRec.shopName ?? settingsMap['Shop Name'] ?? settingsMap['Business Name']) ||
      'SherERP Shop',
    shopNameBn: asString(
      profileRec.shopNameBn ?? settingsMap['Shop Name (Bangla)'] ?? settingsMap['Business Name (Bangla)'],
    ),
    phone: asString(profileRec.phone ?? settingsMap['Shop Phone'] ?? settingsMap['Phone']),
    address: asString(profileRec.address ?? settingsMap['Shop Address'] ?? settingsMap['Address']),
    currencySymbol:
      asString(profileRec.currencySymbol ?? settingsMap['Currency Symbol']) || '৳',
    timezone:
      asString(profileRec.timezone ?? settingsMap['Timezone']) || 'Asia/Dhaka',
  };
}

export async function saveLocalInvoiceDesignSnapshot(
  payload: SherErpSettingsPayload,
  db: SherErpOfflineDb = getBrowserOfflineDb(),
): Promise<number> {
  const saved = await db.putSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY, payload);
  return saved.updatedAtMs;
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
      const profile = normalizeSherErpShopProfile(cached.data.profile ?? {});
      const invoiceDesign = normalizeSherErpInvoiceDesign({}, cached.data.invoiceDesign);
      return {
        source: 'offline-cache',
        data: {
          profile,
          invoiceDesign,
          logoDataUri: typeof cached.data.logoDataUri === 'string' ? cached.data.logoDataUri : null,
          availableDesigns: ALL_INVOICE_DESIGN_IDS,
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
      error: `Settings endpoints unavailable (HTTP ${settingsRes?.status ?? 0}/${designRes?.status ?? 0})`,
    };
  }

  let settingsBody: unknown = {};
  let settingsAvailable = false;
  if (settingsRes && settingsRes.ok) {
    try {
      settingsBody = await settingsRes.json();
      settingsAvailable = true;
    } catch {
      settingsBody = {};
    }
  }

  let designBody: unknown = {};
  let invoiceDesignAvailable = false;
  let logoDataUri: string | null = null;
  if (designRes && designRes.ok) {
    try {
      designBody = await designRes.json();
      invoiceDesignAvailable = true;
      const outer = asRecord(designBody);
      const dataRec = asRecord(outer?.data) ?? outer;
      if (typeof dataRec?.logoDataUri === 'string' && dataRec.logoDataUri.startsWith('data:image/')) {
        logoDataUri = dataRec.logoDataUri;
      }
    } catch {
      designBody = {};
    }
  }

  const existingCached = await db.getSnapshot<SherErpSettingsPayload>(SETTINGS_SNAPSHOT_KEY);
  const mergedRaw = {
    ...(asRecord(asRecord(settingsBody)?.data) ?? asRecord(settingsBody) ?? {}),
    ...(asRecord(asRecord(designBody)?.data) ?? asRecord(designBody) ?? {}),
  };

  const payload: SherErpSettingsPayload = {
    profile: normalizeSherErpShopProfile(mergedRaw),
    invoiceDesign: normalizeSherErpInvoiceDesign(
      mergedRaw,
      existingCached?.data?.invoiceDesign ?? null,
    ),
    logoDataUri,
    availableDesigns: ALL_INVOICE_DESIGN_IDS,
    settingsAvailable,
    invoiceDesignAvailable,
  };

  const updatedAtMs = await saveLocalInvoiceDesignSnapshot(payload, db);
  return {
    source: 'live',
    data: payload,
    updatedAtMs,
  };
}
