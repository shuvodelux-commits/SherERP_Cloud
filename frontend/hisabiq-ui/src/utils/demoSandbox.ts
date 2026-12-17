export const DEFAULT_DEMO_SIGNUP_URL = 'https://pos.myhisabiq.com/signup';

const HISABIQ_STORAGE_KEY_RE = /^hisabiq(?:[-.:_]|$)/i;

/**
 * Validates an optional customer signup CTA URL for the interactive demo banner.
 * Allows only relative root paths (excluding protocol-relative "//") or HTTPS URLs.
 */
export function resolveDemoSignupUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return DEFAULT_DEMO_SIGNUP_URL;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_DEMO_SIGNUP_URL;
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? DEFAULT_DEMO_SIGNUP_URL : trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    return DEFAULT_DEMO_SIGNUP_URL;
  }
  return DEFAULT_DEMO_SIGNUP_URL;
}

type StorageLike = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/**
 * Clears only HisabIQ demo keys from browser storage so unrelated origin keys stay intact.
 */
export function clearDemoBrowserStorage(storage?: StorageLike | null): number {
  if (!storage || typeof storage.key !== 'function' || typeof storage.removeItem !== 'function') {
    return 0;
  }
  const keysToRemove: string[] = [];
  const total = typeof storage.length === 'number' ? storage.length : 0;
  for (let i = 0; i < total; i += 1) {
    const key = storage.key(i);
    if (typeof key === 'string' && HISABIQ_STORAGE_KEY_RE.test(key)) {
      keysToRemove.push(key);
    }
  }
  let removed = 0;
  for (const key of keysToRemove) {
    try {
      storage.removeItem(key);
      removed += 1;
    } catch {
      /* Ignore restricted storage keys. */
    }
  }
  return removed;
}

export function resetDemoSandbox(options?: {
  storage?: StorageLike | null;
  reload?: () => void;
}): number {
  const targetStorage =
    options && 'storage' in options
      ? options.storage
      : typeof window !== 'undefined'
        ? window.localStorage
        : null;
  const cleared = clearDemoBrowserStorage(targetStorage);
  if (typeof options?.reload === 'function') {
    options.reload();
  } else if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
    window.location.reload();
  }
  return cleared;
}
