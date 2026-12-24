/**
 * M16-W2: Privacy-First UX Analytics Runtime Config Reader & Opt-Out Controls.
 *
 * Matches the LOCKED M16-W1/W2 `<meta name="hisabiq-ux-config">` contract byte-for-byte.
 * Zero new dependencies; fails closed (returns `null`) on missing/invalid config,
 * Admin Control Center routes, browser Do-Not-Track, or explicit user opt-out.
 */

export type UxAnalyticsSurface = 'owner_erp' | 'demo';
export type PosthogAllowedHost = 'https://us.i.posthog.com' | 'https://eu.i.posthog.com';

export interface UxAnalyticsRuntimeConfig {
  readonly v: 1;
  readonly enabled: boolean;
  readonly surface: UxAnalyticsSurface;
  readonly clarityProjectId: string | null;
  readonly posthogKey: string | null;
  readonly posthogHost: PosthogAllowedHost;
  readonly strictMasking: true;
  readonly posthogReplayDisabled: true;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface MetaElementLike {
  getAttribute(name: string): string | null;
}

export interface DocumentLike {
  querySelector(selector: string): MetaElementLike | null;
}

export interface LocationLike {
  readonly pathname?: string;
  readonly hash?: string;
}

export interface NavigatorLike {
  readonly doNotTrack?: string | null;
  readonly onLine?: boolean;
}

export interface WindowLike {
  readonly doNotTrack?: string | null;
  readonly location?: LocationLike;
  dispatchEvent?: (event: Event) => boolean;
}

export const UX_CONFIG_META_NAME = 'hisabiq-ux-config';
export const UX_OPT_OUT_STORAGE_KEY = 'hisabiq:ux-analytics-opt-out';
export const UX_OPT_OUT_CHANGE_EVENT = 'hisabiq:ux-analytics-opt-out-changed';
export const ALLOWED_POSTHOG_HOSTS: readonly PosthogAllowedHost[] = Object.freeze([
  'https://us.i.posthog.com',
  'https://eu.i.posthog.com',
]);

const CLARITY_PROJECT_ID_RE = /^[a-z0-9]{6,20}$/i;
const POSTHOG_PUBLIC_KEY_RE = /^phc_[A-Za-z0-9_-]{16,80}$/;

export function isValidClarityProjectId(value: unknown): value is string {
  return typeof value === 'string' && CLARITY_PROJECT_ID_RE.test(value);
}

export function isValidPosthogPublicKey(value: unknown): value is string {
  return typeof value === 'string' && POSTHOG_PUBLIC_KEY_RE.test(value);
}

export function isValidPosthogHost(value: unknown): value is PosthogAllowedHost {
  return value === 'https://us.i.posthog.com' || value === 'https://eu.i.posthog.com';
}

export function isAdminControlLocation(loc?: LocationLike | null): boolean {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : null);
  if (!target) return false;
  const pathname = typeof target.pathname === 'string' ? target.pathname.toLowerCase() : '';
  const hash = typeof target.hash === 'string' ? target.hash.toLowerCase() : '';
  return pathname === '/control' || pathname.startsWith('/control/') || hash.startsWith('#/saas');
}

export function isDoNotTrackEnabled(
  nav?: NavigatorLike | null,
  win?: WindowLike | null,
): boolean {
  const n = nav ?? (typeof navigator !== 'undefined' ? navigator : null);
  const w = win ?? (typeof window !== 'undefined' ? (window as unknown as WindowLike) : null);
  const raw = n?.doNotTrack ?? w?.doNotTrack ?? null;
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'yes';
}

function resolveLocalStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function isUxAnalyticsOptedOut(storage?: StorageLike | null): boolean {
  const store = resolveLocalStorage(storage);
  if (!store) return false;
  try {
    const raw = store.getItem(UX_OPT_OUT_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function setUxAnalyticsOptOut(
  optOut: boolean,
  storage?: StorageLike | null,
  win?: WindowLike | null,
): boolean {
  const store = resolveLocalStorage(storage);
  if (store) {
    try {
      if (optOut) {
        store.setItem(UX_OPT_OUT_STORAGE_KEY, '1');
      } else {
        store.removeItem(UX_OPT_OUT_STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota/private-mode errors gracefully.
    }
  }
  const targetWin = win ?? (typeof window !== 'undefined' ? (window as unknown as WindowLike) : null);
  try {
    if (targetWin && typeof targetWin.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      targetWin.dispatchEvent(new CustomEvent(UX_OPT_OUT_CHANGE_EVENT, { detail: { optOut } }));
    }
  } catch {
    // Ignore CustomEvent dispatch failures in headless stubs.
  }
  return optOut;
}

export function decodeBase64Utf8(encoded: string): string | null {
  if (typeof encoded !== 'string' || !encoded.trim()) return null;
  try {
    if (typeof atob === 'function') {
      const binary = atob(encoded.trim());
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    const maybeBuffer = (globalThis as { Buffer?: { from(input: string, enc: string): { toString(enc: string): string } } }).Buffer;
    if (maybeBuffer) {
      return maybeBuffer.from(encoded.trim(), 'base64').toString('utf8');
    }
    return null;
  } catch {
    return null;
  }
}

export function parseUxAnalyticsRuntimeConfig(raw: unknown): UxAnalyticsRuntimeConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;
  if (obj.enabled !== true) return null;
  if (obj.surface !== 'owner_erp' && obj.surface !== 'demo') return null;
  if (obj.strictMasking !== true) return null;
  if (obj.posthogReplayDisabled !== true) return null;
  if (!isValidPosthogHost(obj.posthogHost)) return null;

  const clarityProjectId = obj.clarityProjectId === null || obj.clarityProjectId === undefined
    ? null
    : (isValidClarityProjectId(obj.clarityProjectId) ? obj.clarityProjectId : null);

  const posthogKey = obj.posthogKey === null || obj.posthogKey === undefined
    ? null
    : (isValidPosthogPublicKey(obj.posthogKey) ? obj.posthogKey : null);

  if (!clarityProjectId && !posthogKey) return null;

  return {
    v: 1,
    enabled: true,
    surface: obj.surface,
    clarityProjectId,
    posthogKey,
    posthogHost: obj.posthogHost,
    strictMasking: true,
    posthogReplayDisabled: true,
  };
}

export interface ReadUxConfigOptions {
  readonly doc?: DocumentLike | null;
  readonly storage?: StorageLike | null;
  readonly nav?: NavigatorLike | null;
  readonly win?: WindowLike | null;
  readonly loc?: LocationLike | null;
  readonly ignoreOptOut?: boolean;
}

export function readUxAnalyticsRuntimeConfig(
  options: ReadUxConfigOptions = {},
): UxAnalyticsRuntimeConfig | null {
  if (isAdminControlLocation(options.loc ?? options.win?.location)) {
    return null;
  }
  if (!options.ignoreOptOut) {
    if (isDoNotTrackEnabled(options.nav, options.win)) return null;
    if (isUxAnalyticsOptedOut(options.storage)) return null;
  }
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.querySelector !== 'function') return null;
  try {
    const meta = doc.querySelector(`meta[name="${UX_CONFIG_META_NAME}"]`);
    const content = meta?.getAttribute('content');
    if (!content) return null;
    const decoded = decodeBase64Utf8(content);
    if (!decoded) return null;
    const parsed: unknown = JSON.parse(decoded);
    return parseUxAnalyticsRuntimeConfig(parsed);
  } catch {
    return null;
  }
}
