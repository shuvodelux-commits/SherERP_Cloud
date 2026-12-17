export const DEFAULT_DEMO_SIGNUP_URL = 'https://pos.myhisabiq.com/signup';
export const DEMO_PROFILE_STORAGE_KEY = 'hisabiq-demo-profile-v1';
export const DEMO_PROFILE_CHANGED_EVENT = 'hisabiq:demo-profile-changed';

export type DemoShopCategoryId =
  | 'hardware'
  | 'pharmacy'
  | 'fabric'
  | 'tiles'
  | 'electronics'
  | 'grocery';

export type DemoValueStepId = 'pos-sale' | 'view-report' | 'due-reminder';

export interface DemoValueStep {
  readonly id: DemoValueStepId;
  readonly label: string;
  readonly labelBn: string;
  readonly route: string;
}

export const DEMO_VALUE_STEPS: readonly DemoValueStep[] = Object.freeze([
  {
    id: 'pos-sale',
    label: 'Make a POS sale & preview invoice',
    labelBn: 'POS বিক্রি ও ইনভয়েস দেখুন',
    route: '/app/pos',
  },
  {
    id: 'view-report',
    label: 'Check Profit & Stock reports',
    labelBn: 'লাভ-ক্ষতি ও স্টক রিপোর্ট দেখুন',
    route: '/app/reports',
  },
  {
    id: 'due-reminder',
    label: 'Review Party dues & reminder',
    labelBn: 'বকেয়া তালিকা ও রিমাইন্ডার দেখুন',
    route: '/app/parties',
  },
]);

export interface DemoVerifiedSession {
  readonly locked: true;
  readonly category: DemoShopCategoryId;
  readonly shopName: string;
  readonly ownerName: string;
  readonly gmailMasked: string;
  readonly mobileMasked: string;
  readonly expiresAtMs: number;
}

export interface DemoShopProfile {
  readonly category: DemoShopCategoryId;
  readonly shopName: string;
  readonly ownerName: string;
  readonly createdAt: string;
  readonly actionCount: number;
  readonly completedSteps: readonly DemoValueStepId[];
  readonly backupNudgeDismissed: boolean;
  readonly locked?: boolean;
  readonly gmailMasked?: string;
  readonly mobileMasked?: string;
}

export type StorageLike = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

const HISABIQ_STORAGE_KEY_RE = /^hisabiq(?:[-.:_]|$)/i;
const VALID_CATEGORIES = new Set<DemoShopCategoryId>([
  'hardware',
  'pharmacy',
  'fabric',
  'tiles',
  'electronics',
  'grocery',
]);
const VALID_STEPS = new Set<DemoValueStepId>(['pos-sale', 'view-report', 'due-reminder']);

function defaultBrowserStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function decodeBase64Utf8(b64: string): string | null {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Reads the server-injected `<meta name="hisabiq-demo-session" content="...">` lock
 * emitted by `src/demo-preview-worker.js` for Gmail-OTP verified sessions.
 */
export function readLockedDemoSessionFromMeta(
  doc?: Pick<Document, 'querySelector'> | null,
): DemoVerifiedSession | null {
  const targetDoc = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc;
  if (!targetDoc || typeof targetDoc.querySelector !== 'function') return null;
  try {
    const meta = targetDoc.querySelector('meta[name="hisabiq-demo-session"]');
    const content = meta?.getAttribute('content')?.trim() || '';
    if (!content || content.length > 4096) return null;
    const decoded = decodeBase64Utf8(content);
    if (!decoded) return null;
    const parsed = JSON.parse(decoded) as Partial<DemoVerifiedSession> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.locked !== true) return null;
    if (!VALID_CATEGORIES.has(parsed.category as DemoShopCategoryId)) return null;
    return {
      locked: true,
      category: parsed.category as DemoShopCategoryId,
      shopName: typeof parsed.shopName === 'string' ? parsed.shopName.trim().slice(0, 120) : '',
      ownerName: typeof parsed.ownerName === 'string' ? parsed.ownerName.trim().slice(0, 80) : '',
      gmailMasked: typeof parsed.gmailMasked === 'string' ? parsed.gmailMasked.trim().slice(0, 80) : '',
      mobileMasked: typeof parsed.mobileMasked === 'string' ? parsed.mobileMasked.trim().slice(0, 32) : '',
      expiresAtMs: typeof parsed.expiresAtMs === 'number' && Number.isFinite(parsed.expiresAtMs) ? parsed.expiresAtMs : 0,
    };
  } catch {
    return null;
  }
}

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

/**
 * Builds a pre-filled 15-day free trial registration URL pointing to live `/signup`.
 */
export function buildDemoTrialSignupUrl(options?: {
  baseUrl?: string | null;
  shopName?: string;
  categoryLabel?: string;
  trialDays?: number;
}): string {
  const safeBase = resolveDemoSignupUrl(options?.baseUrl);
  const trialDays =
    typeof options?.trialDays === 'number' && Number.isFinite(options.trialDays) && options.trialDays > 0
      ? Math.trunc(options.trialDays)
      : 15;
  const isRelative = safeBase.startsWith('/');
  const url = new URL(safeBase, 'https://pos.myhisabiq.com');
  url.searchParams.set('trial', `${trialDays}d`);
  const cleanShop = typeof options?.shopName === 'string' ? options.shopName.trim().slice(0, 120) : '';
  if (cleanShop) url.searchParams.set('shop', cleanShop);
  const cleanCategory =
    typeof options?.categoryLabel === 'string' ? options.categoryLabel.trim().slice(0, 80) : '';
  if (cleanCategory) url.searchParams.set('category', cleanCategory);
  url.searchParams.set('source', 'interactive-demo');
  return isRelative ? `${url.pathname}${url.search}${url.hash}` : url.toString();
}

/**
 * Resolves a demo category from a URL query string (`?demo=fabric` or `?category=pharmacy`).
 */
export function resolveDemoCategoryFromSearch(search?: string | null): DemoShopCategoryId | null {
  if (typeof search !== 'string' || !search.trim()) return null;
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    const raw = (params.get('demo') ?? params.get('category') ?? '').trim().toLowerCase();
    if (!raw) return null;
    if (VALID_CATEGORIES.has(raw as DemoShopCategoryId)) return raw as DemoShopCategoryId;
    if (raw.includes('cloth') || raw.includes('fabric') || raw.includes('gira')) return 'fabric';
    if (raw.includes('med') || raw.includes('pharma')) return 'pharmacy';
    if (raw.includes('tile') || raw.includes('ceramic')) return 'tiles';
    if (raw.includes('elec') || raw.includes('mobile')) return 'electronics';
    if (raw.includes('groc') || raw.includes('super')) return 'grocery';
    if (raw.includes('hard') || raw.includes('sanitary')) return 'hardware';
  } catch {
    return null;
  }
  return null;
}

export function readDemoShopProfile(storage?: StorageLike | null): DemoShopProfile | null {
  const target = storage === undefined ? defaultBrowserStorage() : storage;
  if (!target || typeof target.getItem !== 'function') return null;
  try {
    const raw = target.getItem(DEMO_PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DemoShopProfile> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const category = VALID_CATEGORIES.has(parsed.category as DemoShopCategoryId)
      ? (parsed.category as DemoShopCategoryId)
      : 'hardware';
    const completedSteps = Array.isArray(parsed.completedSteps)
      ? Array.from(
          new Set(
            parsed.completedSteps.filter((s): s is DemoValueStepId =>
              VALID_STEPS.has(s as DemoValueStepId),
            ),
          ),
        )
      : [];
    return {
      category,
      shopName: typeof parsed.shopName === 'string' ? parsed.shopName.trim().slice(0, 120) : '',
      ownerName: typeof parsed.ownerName === 'string' ? parsed.ownerName.trim().slice(0, 80) : '',
      createdAt:
        typeof parsed.createdAt === 'string' && parsed.createdAt
          ? parsed.createdAt
          : new Date().toISOString(),
      actionCount:
        typeof parsed.actionCount === 'number' && Number.isFinite(parsed.actionCount) && parsed.actionCount >= 0
          ? Math.trunc(parsed.actionCount)
          : 0,
      completedSteps,
      backupNudgeDismissed: Boolean(parsed.backupNudgeDismissed),
      ...(parsed.locked === true ? { locked: true } : {}),
      ...(typeof parsed.gmailMasked === 'string' && parsed.gmailMasked ? { gmailMasked: parsed.gmailMasked } : {}),
      ...(typeof parsed.mobileMasked === 'string' && parsed.mobileMasked ? { mobileMasked: parsed.mobileMasked } : {}),
    };
  } catch {
    return null;
  }
}

export function saveDemoShopProfile(
  input: {
    category: DemoShopCategoryId;
    shopName?: string;
    ownerName?: string;
    resetProgress?: boolean;
    locked?: boolean;
    gmailMasked?: string;
    mobileMasked?: string;
  },
  storage?: StorageLike | null,
): DemoShopProfile {
  const target = storage === undefined ? defaultBrowserStorage() : storage;
  const existing = readDemoShopProfile(target);
  const keepProgress = !input.resetProgress && Boolean(existing);
  const requestedCategory = VALID_CATEGORIES.has(input.category) ? input.category : 'hardware';
  // Never allow client-side category switching once a verified single-category lock is active.
  const locked = Boolean(input.locked || existing?.locked);
  const category = existing?.locked && !input.locked ? existing.category : requestedCategory;
  const gmailMasked = (input.gmailMasked ?? existing?.gmailMasked ?? '').trim().slice(0, 80);
  const mobileMasked = (input.mobileMasked ?? existing?.mobileMasked ?? '').trim().slice(0, 32);

  const profile: DemoShopProfile = {
    category,
    shopName: (input.shopName ?? existing?.shopName ?? '').trim().slice(0, 120),
    ownerName: (input.ownerName ?? existing?.ownerName ?? '').trim().slice(0, 80),
    createdAt: keepProgress && existing?.createdAt ? existing.createdAt : new Date().toISOString(),
    actionCount: keepProgress && existing ? existing.actionCount : 0,
    completedSteps: keepProgress && existing ? existing.completedSteps : [],
    backupNudgeDismissed: keepProgress && existing ? existing.backupNudgeDismissed : false,
    ...(locked ? { locked: true } : {}),
    ...(gmailMasked ? { gmailMasked } : {}),
    ...(mobileMasked ? { mobileMasked } : {}),
  };
  if (target && typeof target.setItem === 'function') {
    try {
      target.setItem(DEMO_PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      /* Ignore storage quota restrictions. */
    }
  }
  return profile;
}

function updateDemoShopProfile(
  updater: (current: DemoShopProfile) => DemoShopProfile,
  storage?: StorageLike | null,
): DemoShopProfile | null {
  const target = storage === undefined ? defaultBrowserStorage() : storage;
  const current = readDemoShopProfile(target);
  if (!current) return null;
  const next = updater(current);
  if (target && typeof target.setItem === 'function') {
    try {
      target.setItem(DEMO_PROFILE_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* Ignore storage quota restrictions. */
    }
  }
  return next;
}

export function recordDemoAction(storage?: StorageLike | null): DemoShopProfile | null {
  return updateDemoShopProfile(
    (cur) => ({ ...cur, actionCount: cur.actionCount + 1 }),
    storage,
  );
}

export function markDemoStepDone(
  step: DemoValueStepId,
  storage?: StorageLike | null,
): DemoShopProfile | null {
  if (!VALID_STEPS.has(step)) return readDemoShopProfile(storage);
  return updateDemoShopProfile(
    (cur) => ({
      ...cur,
      completedSteps: cur.completedSteps.includes(step)
        ? cur.completedSteps
        : [...cur.completedSteps, step],
    }),
    storage,
  );
}

export function dismissDemoBackupNudge(storage?: StorageLike | null): DemoShopProfile | null {
  return updateDemoShopProfile(
    (cur) => ({ ...cur, backupNudgeDismissed: true }),
    storage,
  );
}

export function shouldShowBackupNudge(profile: DemoShopProfile | null | undefined): boolean {
  if (!profile) return false;
  return !profile.backupNudgeDismissed && profile.actionCount >= 3;
}

/**
 * Clears only HisabIQ demo keys from browser storage so unrelated origin keys stay intact.
 */
export function clearDemoBrowserStorage(
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'> | null,
): number {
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
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'> | null;
  reload?: () => void;
}): number {
  const targetStorage =
    options && 'storage' in options
      ? options.storage
      : defaultBrowserStorage();
  const cleared = clearDemoBrowserStorage(targetStorage);
  if (typeof options?.reload === 'function') {
    options.reload();
  } else if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
    window.location.reload();
  }
  return cleared;
}

export async function logoutLockedDemoSession(options?: {
  fetchImpl?: typeof fetch;
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'> | null;
  reload?: () => void;
}): Promise<void> {
  const fetchImpl = options?.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  try {
    if (fetchImpl) {
      await fetchImpl('/demo-auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    }
  } catch {
    /* Clear local demo storage even if offline. */
  }
  clearDemoBrowserStorage(options && 'storage' in options ? options.storage : defaultBrowserStorage());
  if (typeof options?.reload === 'function') {
    options.reload();
  } else if (typeof window !== 'undefined') {
    window.location.replace('/');
  }
}
