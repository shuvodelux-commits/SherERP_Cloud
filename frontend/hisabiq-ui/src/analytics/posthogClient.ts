/**
 * M16-W2: Zero-Dependency PostHog HTTP Client (Batched Events + Session-Cached A/B Flags).
 *
 * Hard $0 Cost & Privacy Invariants:
 * - ZERO `posthog-js`, ZERO `rrweb`, ZERO Session Replay, ZERO autocapture.
 * - Events batched to `POST ${posthogHost}/batch/` with `{ api_key, historical_migration: false, batch }`
 *   (max 1 flush per 10s, on `pagehide`/`visibilitychange`, or when queue hits 10).
 * - Every event carries top-level `distinct_id` and `properties.$process_person_profile = false`
 *   for strictly anonymous $0/4x-cheaper PostHog event billing.
 * - Feature flags fetched via `POST ${posthogHost}/flags/?v=2` at most ONCE per tab
 *   session and cached in `sessionStorage` under `hisabiq:ux-flags:v1`.
 * - Every event passes through `scrubUxEvent()` before entering the queue.
 * - Offline / disabled / opted-out / ad-blocked -> zero errors, instant `'control'` fallback.
 */
import {
  DEMO_DISTINCT_ID_STORAGE_KEY,
  scrubUxEvent,
  type ScrubbedPropertyValue,
} from './piiScrubber.ts';
import {
  isAdminControlLocation,
  isDoNotTrackEnabled,
  isUxAnalyticsOptedOut,
  isValidPosthogHost,
  isValidPosthogPublicKey,
  type LocationLike,
  type NavigatorLike,
  type StorageLike,
  type UxAnalyticsRuntimeConfig,
  type UxAnalyticsSurface,
  type WindowLike,
} from './uxConfig.ts';

export const POSTHOG_FLAGS_SESSION_KEY = 'hisabiq:ux-flags:v1';
export const POSTHOG_FLUSH_INTERVAL_MS = 10_000;
export const POSTHOG_MAX_BATCH_SIZE = 10;
export const POSTHOG_MAX_QUEUE_SIZE = 50;

export type FeatureFlagValue = string | boolean;
export type FeatureFlagsMap = Record<string, FeatureFlagValue>;

export interface PosthogEventPayload {
  readonly event: string;
  readonly distinct_id: string;
  readonly properties: Record<string, ScrubbedPropertyValue>;
  readonly timestamp: string;
}

export interface PosthogIdentity {
  readonly distinctId: string;
  readonly surface?: UxAnalyticsSurface;
  readonly role?: string;
  readonly category?: string;
}

export interface PosthogNavigatorLike extends NavigatorLike {
  sendBeacon?: (url: string, data?: BodyInit | null) => boolean;
}

export interface PosthogDocumentLike {
  readonly visibilityState?: string;
  addEventListener?: (event: string, listener: () => void) => void;
  removeEventListener?: (event: string, listener: () => void) => void;
}

export interface PosthogWindowLike extends WindowLike {
  addEventListener?: (event: string, listener: () => void) => void;
  removeEventListener?: (event: string, listener: () => void) => void;
}

export interface PosthogClientDeps {
  readonly fetchImpl?: typeof fetch;
  readonly sessionStorage?: StorageLike | null;
  readonly localStorage?: StorageLike | null;
  readonly nav?: PosthogNavigatorLike | null;
  readonly doc?: PosthogDocumentLike | null;
  readonly win?: PosthogWindowLike | null;
  readonly loc?: LocationLike | null;
  readonly flushIntervalMs?: number;
  readonly maxBatchSize?: number;
  readonly now?: () => number;
  readonly setTimeoutImpl?: (cb: () => void, ms: number) => unknown;
  readonly clearTimeoutImpl?: (handle: unknown) => void;
}

interface CachedFlagsRecord {
  readonly distinctId: string;
  readonly host: string;
  readonly flags: FeatureFlagsMap;
}

export interface PosthogClient {
  init(config: UxAnalyticsRuntimeConfig | null | undefined, identity: PosthogIdentity): void;
  trackUxEvent(eventName: string, properties?: Record<string, unknown>): boolean;
  flush(options?: { readonly useBeacon?: boolean }): Promise<boolean>;
  loadFeatureFlags(): Promise<FeatureFlagsMap>;
  evaluateExperiment(flagKey: string, fallbackVariant?: string): string;
  getCachedFlags(): FeatureFlagsMap;
  subscribeFlags(listener: () => void): () => void;
  resetUxIdentity(): void;
  getPendingCount(): number;
}

function resolveSessionStore(custom?: StorageLike | null): StorageLike | null {
  if (custom) return custom;
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function parseFlagsResponse(body: unknown): FeatureFlagsMap {
  const out: FeatureFlagsMap = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return out;
  const record = body as Record<string, unknown>;

  // PostHog /flags/?v=2 shape: { flags: { key: { enabled: true, variant: "variant_a" } } }
  if (record.flags && typeof record.flags === 'object' && !Array.isArray(record.flags)) {
    for (const [key, raw] of Object.entries(record.flags as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      if (typeof item.variant === 'string' && item.variant.trim()) {
        out[key] = item.variant.trim();
      } else if (typeof item.enabled === 'boolean') {
        out[key] = item.enabled;
      }
    }
    return out;
  }

  // Legacy /decide-style fallback shape: { featureFlags: { key: "variant_a" | true | false } }
  if (record.featureFlags && typeof record.featureFlags === 'object' && !Array.isArray(record.featureFlags)) {
    for (const [key, raw] of Object.entries(record.featureFlags as Record<string, unknown>)) {
      if (typeof raw === 'string' || typeof raw === 'boolean') {
        out[key] = raw;
      }
    }
  }
  return out;
}

export function createPosthogClient(deps: PosthogClientDeps = {}): PosthogClient {
  const flushIntervalMs = deps.flushIntervalMs ?? POSTHOG_FLUSH_INTERVAL_MS;
  const maxBatchSize = deps.maxBatchSize ?? POSTHOG_MAX_BATCH_SIZE;
  const nowFn = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimeoutImpl ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = deps.clearTimeoutImpl ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let activeConfig: UxAnalyticsRuntimeConfig | null = null;
  let activeIdentity: PosthogIdentity | null = null;
  let queue: PosthogEventPayload[] = [];
  let flushTimerHandle: unknown = null;
  let flagsCache: FeatureFlagsMap = {};
  let flagsLoadedForKey: string | null = null;
  let flagsInFlight: Promise<FeatureFlagsMap> | null = null;
  let listenersBound = false;
  const flagExposureSent = new Set<string>();
  const flagListeners = new Set<() => void>();

  function getNav(): PosthogNavigatorLike | null {
    return deps.nav ?? (typeof navigator !== 'undefined' ? (navigator as unknown as PosthogNavigatorLike) : null);
  }

  function getDoc(): PosthogDocumentLike | null {
    return deps.doc ?? (typeof document !== 'undefined' ? (document as unknown as PosthogDocumentLike) : null);
  }

  function getWin(): PosthogWindowLike | null {
    return deps.win ?? (typeof window !== 'undefined' ? (window as unknown as PosthogWindowLike) : null);
  }

  function getFetch(): typeof fetch | null {
    if (typeof deps.fetchImpl === 'function') return deps.fetchImpl;
    return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
  }

  function isEnabledNow(): boolean {
    if (!activeConfig || !activeIdentity) return false;
    if (activeConfig.enabled !== true) return false;
    if (!isValidPosthogPublicKey(activeConfig.posthogKey)) return false;
    if (!isValidPosthogHost(activeConfig.posthogHost)) return false;
    if (!activeIdentity.distinctId) return false;
    if (isAdminControlLocation(deps.loc ?? getWin()?.location)) return false;
    if (isDoNotTrackEnabled(getNav(), getWin())) return false;
    if (isUxAnalyticsOptedOut(deps.localStorage)) return false;
    return true;
  }

  function notifyFlagListeners(): void {
    for (const listener of flagListeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  function clearFlushTimer(): void {
    if (flushTimerHandle !== null) {
      try {
        clearTimer(flushTimerHandle);
      } catch {
        // Ignore timer cleanup errors.
      }
      flushTimerHandle = null;
    }
  }

  function scheduleFlush(): void {
    if (flushTimerHandle !== null) return;
    flushTimerHandle = setTimer(() => {
      flushTimerHandle = null;
      void flush();
    }, flushIntervalMs);
  }

  const handlePageHide = () => {
    void flush({ useBeacon: true });
  };

  const handleVisibilityChange = () => {
    const doc = getDoc();
    if (doc?.visibilityState === 'hidden') {
      void flush({ useBeacon: true });
    }
  };

  function bindLifecycleListeners(): void {
    if (listenersBound) return;
    const win = getWin();
    const doc = getDoc();
    if (typeof win?.addEventListener === 'function') {
      win.addEventListener('pagehide', handlePageHide);
      listenersBound = true;
    }
    if (typeof doc?.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', handleVisibilityChange);
      listenersBound = true;
    }
  }

  function readCachedFlagsFromSession(distinctId: string, host: string): FeatureFlagsMap | null {
    const store = resolveSessionStore(deps.sessionStorage);
    if (!store) return null;
    try {
      const raw = store.getItem(POSTHOG_FLAGS_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<CachedFlagsRecord>;
      if (parsed?.distinctId !== distinctId || parsed?.host !== host) return null;
      if (!parsed.flags || typeof parsed.flags !== 'object' || Array.isArray(parsed.flags)) return null;
      const valid: FeatureFlagsMap = {};
      for (const [k, v] of Object.entries(parsed.flags)) {
        if (typeof v === 'string' || typeof v === 'boolean') valid[k] = v;
      }
      return valid;
    } catch {
      return null;
    }
  }

  function writeCachedFlagsToSession(distinctId: string, host: string, flags: FeatureFlagsMap): void {
    const store = resolveSessionStore(deps.sessionStorage);
    if (!store) return;
    try {
      const payload: CachedFlagsRecord = { distinctId, host, flags };
      store.setItem(POSTHOG_FLAGS_SESSION_KEY, JSON.stringify(payload));
    } catch {
      // Ignore sessionStorage errors.
    }
  }

  function init(config: UxAnalyticsRuntimeConfig | null | undefined, identity: PosthogIdentity): void {
    if (!config || config.enabled !== true || !isValidPosthogPublicKey(config.posthogKey) || !isValidPosthogHost(config.posthogHost)) {
      activeConfig = null;
      activeIdentity = null;
      return;
    }
    if (!identity?.distinctId || typeof identity.distinctId !== 'string') {
      return;
    }

    const sessionKey = `${config.posthogHost}::${identity.distinctId}`;
    activeConfig = config;
    activeIdentity = identity;
    bindLifecycleListeners();

    const cached = readCachedFlagsFromSession(identity.distinctId, config.posthogHost);
    if (cached) {
      flagsCache = cached;
      flagsLoadedForKey = sessionKey;
    }
    notifyFlagListeners();
  }

  function trackUxEvent(eventName: string, properties?: Record<string, unknown>): boolean {
    if (!isEnabledNow() || !activeConfig || !activeIdentity) return false;
    const scrubbed = scrubUxEvent(eventName, properties);
    if (!scrubbed) return false;

    const payloadProps: Record<string, ScrubbedPropertyValue> = {
      ...scrubbed.properties,
      distinct_id: activeIdentity.distinctId,
      surface: activeIdentity.surface ?? activeConfig.surface,
      $process_person_profile: false,
      $lib: 'hisabiq-ux-zero-dep',
    };

    const entry: PosthogEventPayload = {
      event: scrubbed.event,
      distinct_id: activeIdentity.distinctId,
      properties: payloadProps,
      timestamp: new Date(nowFn()).toISOString(),
    };

    if (queue.length >= POSTHOG_MAX_QUEUE_SIZE) {
      queue = queue.slice(queue.length - POSTHOG_MAX_QUEUE_SIZE + 1);
    }
    queue.push(entry);

    if (queue.length >= maxBatchSize) {
      clearFlushTimer();
      void flush();
    } else {
      scheduleFlush();
    }
    return true;
  }

  async function flush(options: { readonly useBeacon?: boolean } = {}): Promise<boolean> {
    clearFlushTimer();
    if (queue.length === 0) return false;
    if (!isEnabledNow() || !activeConfig || !activeConfig.posthogKey) {
      queue = [];
      return false;
    }

    const nav = getNav();
    if (nav && nav.onLine === false) {
      return false;
    }

    const batch = queue.splice(0, maxBatchSize);
    const url = `${activeConfig.posthogHost}/batch/`;
    const bodyStr = JSON.stringify({
      api_key: activeConfig.posthogKey,
      historical_migration: false,
      batch,
    });

    try {
      if (options.useBeacon && typeof nav?.sendBeacon === 'function') {
        const blob = typeof Blob === 'function'
          ? new Blob([bodyStr], { type: 'application/json' })
          : bodyStr;
        const sent = nav.sendBeacon(url, blob);
        if (sent) return true;
      }

      const fetchFn = getFetch();
      if (!fetchFn) return false;
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr,
        keepalive: Boolean(options.useBeacon),
      });
      return Boolean(res && res.ok);
    } catch {
      // Silently swallow network/ad-blocker failures so POS never breaks.
      return false;
    }
  }

  async function loadFeatureFlags(): Promise<FeatureFlagsMap> {
    if (!isEnabledNow() || !activeConfig || !activeConfig.posthogKey || !activeIdentity) {
      return {};
    }

    const distinctId = activeIdentity.distinctId;
    const host = activeConfig.posthogHost;
    const sessionKey = `${host}::${distinctId}`;

    if (flagsLoadedForKey === sessionKey) {
      return { ...flagsCache };
    }

    const cached = readCachedFlagsFromSession(distinctId, host);
    if (cached) {
      flagsCache = cached;
      flagsLoadedForKey = sessionKey;
      notifyFlagListeners();
      return { ...flagsCache };
    }

    const nav = getNav();
    if (nav && nav.onLine === false) {
      return {};
    }

    if (flagsInFlight) {
      return flagsInFlight;
    }

    const fetchFn = getFetch();
    if (!fetchFn) return {};

    const url = `${host}/flags/?v=2`;
    const bodyStr = JSON.stringify({
      api_key: activeConfig.posthogKey,
      distinct_id: distinctId,
    });

    flagsInFlight = (async () => {
      try {
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr,
        });
        if (!res || !res.ok) return {};
        const parsedJson: unknown = await res.json();
        const flags = parseFlagsResponse(parsedJson);
        flagsCache = flags;
        flagsLoadedForKey = sessionKey;
        writeCachedFlagsToSession(distinctId, host, flags);
        notifyFlagListeners();
        return { ...flagsCache };
      } catch {
        return {};
      } finally {
        flagsInFlight = null;
      }
    })();

    return flagsInFlight;
  }

  function evaluateExperiment(flagKey: string, fallbackVariant = 'control'): string {
    if (!flagKey || !isEnabledNow()) {
      return fallbackVariant;
    }
    const raw = flagsCache[flagKey];
    if (raw === undefined || raw === false) {
      return fallbackVariant;
    }
    const resolved = typeof raw === 'string' && raw.trim() ? raw.trim() : 'test';
    const exposureKey = `${flagKey}::${resolved}`;
    if (!flagExposureSent.has(exposureKey)) {
      flagExposureSent.add(exposureKey);
      trackUxEvent('$feature_flag_called', {
        $feature_flag: flagKey,
        $feature_flag_response: resolved,
      });
    }
    return resolved;
  }

  function getCachedFlags(): FeatureFlagsMap {
    return { ...flagsCache };
  }

  function subscribeFlags(listener: () => void): () => void {
    flagListeners.add(listener);
    return () => {
      flagListeners.delete(listener);
    };
  }

  function resetUxIdentity(): void {
    clearFlushTimer();
    queue = [];
    flagsCache = {};
    flagsLoadedForKey = null;
    flagsInFlight = null;
    activeIdentity = null;
    flagExposureSent.clear();
    const store = resolveSessionStore(deps.sessionStorage);
    if (store) {
      try {
        store.removeItem(POSTHOG_FLAGS_SESSION_KEY);
        store.removeItem(DEMO_DISTINCT_ID_STORAGE_KEY);
      } catch {
        // Ignore sessionStorage cleanup errors.
      }
    }
    notifyFlagListeners();
  }

  function getPendingCount(): number {
    return queue.length;
  }

  return {
    init,
    trackUxEvent,
    flush,
    loadFeatureFlags,
    evaluateExperiment,
    getCachedFlags,
    subscribeFlags,
    resetUxIdentity,
    getPendingCount,
  };
}

const defaultPosthogClient = createPosthogClient();

export function initPosthogClient(
  config: UxAnalyticsRuntimeConfig | null | undefined,
  identity: PosthogIdentity,
): void {
  defaultPosthogClient.init(config, identity);
}

export function trackUxEvent(
  eventName: string,
  properties?: Record<string, unknown>,
): boolean {
  return defaultPosthogClient.trackUxEvent(eventName, properties);
}

export function flushUxEvents(
  options?: { readonly useBeacon?: boolean },
): Promise<boolean> {
  return defaultPosthogClient.flush(options);
}

export function loadFeatureFlags(): Promise<FeatureFlagsMap> {
  return defaultPosthogClient.loadFeatureFlags();
}

export function evaluateExperiment(
  flagKey: string,
  fallbackVariant = 'control',
): string {
  return defaultPosthogClient.evaluateExperiment(flagKey, fallbackVariant);
}

export function resetUxIdentity(): void {
  defaultPosthogClient.resetUxIdentity();
}

export function subscribeUxFlags(listener: () => void): () => void {
  return defaultPosthogClient.subscribeFlags(listener);
}
