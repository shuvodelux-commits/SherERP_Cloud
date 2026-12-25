/**
 * M16-W2: Idempotent Async Microsoft Clarity Loader (Strict Masking, Zero Inline JS).
 *
 * - Injects `<script async src="https://www.clarity.ms/tag/<projectId>">` ONLY when
 *   enabled, valid `clarityProjectId` is present, not on Admin Control Center, and
 *   neither DNT nor user opt-out is set.
 * - Defers script load until after first paint (`requestIdleCallback` / `setTimeout`)
 *   so POS interactivity suffers zero lag.
 * - Tags ONLY non-PII allowlisted metadata (`surface`, `category`, `role`).
 * - Never throws on ad-blockers, offline environments, or missing DOM globals.
 */
import { containsForbiddenPiiValue } from './piiScrubber.ts';
import {
  isAdminControlLocation,
  isDoNotTrackEnabled,
  isUxAnalyticsOptedOut,
  isValidClarityProjectId,
  type LocationLike,
  type NavigatorLike,
  type StorageLike,
  type UxAnalyticsRuntimeConfig,
  type WindowLike,
} from './uxConfig.ts';

export const CLARITY_SCRIPT_ID = 'hisabiq-clarity-sdk';
export const CLARITY_TAG_BASE_URL = 'https://www.clarity.ms/tag/';

const ALLOWED_CLARITY_TAG_KEYS: ReadonlySet<string> = new Set(['surface', 'category', 'role']);

export interface ClarityQueueFn {
  (...args: unknown[]): void;
  q?: unknown[][];
}

export interface ClarityWindowLike extends WindowLike {
  clarity?: ClarityQueueFn;
  requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
  setTimeout?: (cb: () => void, ms: number) => unknown;
}

export interface ClarityScriptElementLike {
  id: string;
  async: boolean;
  src: string;
  referrerPolicy?: string;
}

export interface ClarityDocumentLike {
  getElementById(id: string): unknown;
  querySelector?(selector: string): unknown;
  createElement(tagName: string): ClarityScriptElementLike;
  readonly head?: { appendChild(node: unknown): unknown } | null;
  readonly body?: { appendChild(node: unknown): unknown } | null;
}

export interface ClarityTags {
  readonly surface?: string;
  readonly category?: string;
  readonly role?: string;
}

export interface LoadClarityOptions {
  readonly tags?: ClarityTags;
  readonly immediate?: boolean;
  readonly doc?: ClarityDocumentLike | null;
  readonly win?: ClarityWindowLike | null;
  readonly nav?: NavigatorLike | null;
  readonly storage?: StorageLike | null;
  readonly loc?: LocationLike | null;
}

export interface LoadClarityResult {
  readonly loaded: boolean;
  readonly scheduled: boolean;
  readonly reason:
    | 'injected'
    | 'already_loaded'
    | 'scheduled'
    | 'disabled'
    | 'invalid_project_id'
    | 'admin_blocked'
    | 'opted_out'
    | 'no_dom';
}

function ensureClarityStub(win: ClarityWindowLike): ClarityQueueFn {
  if (typeof win.clarity === 'function') {
    return win.clarity;
  }
  const stub: ClarityQueueFn = (...args: unknown[]) => {
    if (!stub.q) stub.q = [];
    stub.q.push(args);
  };
  stub.q = [];
  win.clarity = stub;
  return stub;
}

export function tagClarityMetadata(
  tags: ClarityTags | null | undefined,
  win?: ClarityWindowLike | null,
): void {
  if (!tags || typeof tags !== 'object') return;
  const targetWin = win ?? (typeof window !== 'undefined' ? (window as unknown as ClarityWindowLike) : null);
  if (!targetWin || typeof targetWin.clarity !== 'function') return;

  for (const [key, rawVal] of Object.entries(tags)) {
    if (!ALLOWED_CLARITY_TAG_KEYS.has(key)) continue;
    if (typeof rawVal !== 'string') continue;
    const trimmed = rawVal.trim();
    if (!trimmed || containsForbiddenPiiValue(trimmed)) continue;
    try {
      targetWin.clarity('set', key, trimmed);
    } catch {
      // Never throw on analytics calls.
    }
  }
}

export function setClarityConsent(
  granted: boolean,
  win?: ClarityWindowLike | null,
): void {
  const targetWin = win ?? (typeof window !== 'undefined' ? (window as unknown as ClarityWindowLike) : null);
  if (!targetWin || typeof targetWin.clarity !== 'function') return;
  try {
    targetWin.clarity('consent', Boolean(granted));
  } catch {
    // Never throw on consent updates.
  }
}

function injectClarityScriptNow(
  projectId: string,
  tags: ClarityTags | undefined,
  doc: ClarityDocumentLike,
  win: ClarityWindowLike,
): 'injected' | 'already_loaded' {
  const clarity = ensureClarityStub(win);
  const src = `${CLARITY_TAG_BASE_URL}${projectId}`;

  const existingById = doc.getElementById(CLARITY_SCRIPT_ID);
  const existingBySrc = typeof doc.querySelector === 'function'
    ? doc.querySelector(`script[src="${src}"]`)
    : null;

  try {
    clarity('consent', true);
  } catch {
    // Ignore stub errors.
  }
  tagClarityMetadata(tags, win);

  if (existingById || existingBySrc) {
    return 'already_loaded';
  }

  const script = doc.createElement('script');
  script.id = CLARITY_SCRIPT_ID;
  script.async = true;
  script.src = src;
  script.referrerPolicy = 'no-referrer';

  const host = doc.head ?? doc.body;
  if (host && typeof host.appendChild === 'function') {
    host.appendChild(script);
  }
  return 'injected';
}

export function loadClarity(
  config: UxAnalyticsRuntimeConfig | null | undefined,
  options: LoadClarityOptions = {},
): LoadClarityResult {
  try {
    if (isAdminControlLocation(options.loc ?? options.win?.location)) {
      return { loaded: false, scheduled: false, reason: 'admin_blocked' };
    }
    if (!config || config.enabled !== true) {
      return { loaded: false, scheduled: false, reason: 'disabled' };
    }
    if (!isValidClarityProjectId(config.clarityProjectId)) {
      return { loaded: false, scheduled: false, reason: 'invalid_project_id' };
    }
    if (isDoNotTrackEnabled(options.nav, options.win) || isUxAnalyticsOptedOut(options.storage)) {
      return { loaded: false, scheduled: false, reason: 'opted_out' };
    }

    const doc = options.doc ?? (typeof document !== 'undefined' ? (document as unknown as ClarityDocumentLike) : null);
    const win = options.win ?? (typeof window !== 'undefined' ? (window as unknown as ClarityWindowLike) : null);
    if (!doc || !win) {
      return { loaded: false, scheduled: false, reason: 'no_dom' };
    }

    const projectId = config.clarityProjectId;
    const mergedTags: ClarityTags = {
      surface: config.surface,
      ...(options.tags ?? {}),
    };

    if (options.immediate) {
      const outcome = injectClarityScriptNow(projectId, mergedTags, doc, win);
      return { loaded: true, scheduled: false, reason: outcome };
    }

    const deferredRun = () => {
      try {
        if (isUxAnalyticsOptedOut(options.storage) || isDoNotTrackEnabled(options.nav, win)) {
          return;
        }
        injectClarityScriptNow(projectId, mergedTags, doc, win);
      } catch {
        // Swallow async load failures silently.
      }
    };

    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(deferredRun, { timeout: 2500 });
      return { loaded: false, scheduled: true, reason: 'scheduled' };
    }
    if (typeof win.setTimeout === 'function') {
      win.setTimeout(deferredRun, 1500);
      return { loaded: false, scheduled: true, reason: 'scheduled' };
    }
    const outcome = injectClarityScriptNow(projectId, mergedTags, doc, win);
    return { loaded: true, scheduled: false, reason: outcome };
  } catch {
    return { loaded: false, scheduled: false, reason: 'disabled' };
  }
}
