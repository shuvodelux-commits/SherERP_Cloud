/**
 * M16-W1: Privacy-First UX Analytics Runtime Config & Conditional CSP Helper.
 *
 * Pure, zero-secret, fail-closed module shared by `shererp` (Owner ERP `/hisabiq`
 * shell ONLY) and `hisabiq-demo` (verified interactive demo HTML ONLY).
 *
 * Hard Invariants:
 * - Default OFF: when flag !== 'true' or zero valid provider IDs exist, emits NO
 *   `<meta name="hisabiq-ux-config">` tag and returns the base CSP byte-for-byte unchanged.
 * - Zero secrets & zero PII: rejects `phx_` personal API keys and arbitrary hosts,
 *   and never embeds tenant names, emails, mobile numbers, or user identifiers.
 * - Zero Worker proxy invocations: clients talk directly to Clarity / PostHog only when enabled.
 */

export type UxAnalyticsSurface = 'owner_erp' | 'demo';
export type PosthogAllowedHost = 'https://us.i.posthog.com' | 'https://eu.i.posthog.com';

export interface UxAnalyticsRuntimeConfig {
  readonly v: 1;
  readonly enabled: true;
  readonly surface: UxAnalyticsSurface;
  readonly clarityProjectId: string | null;
  readonly posthogKey: string | null;
  readonly posthogHost: PosthogAllowedHost;
  readonly strictMasking: true;
  readonly posthogReplayDisabled: true;
}

export interface UxAnalyticsEnvLike {
  readonly OWNER_UX_ANALYTICS_ENABLED?: string;
  readonly DEMO_UX_ANALYTICS_ENABLED?: string;
  readonly UX_CLARITY_PROJECT_ID?: string;
  readonly UX_POSTHOG_PUBLIC_KEY?: string;
  readonly UX_POSTHOG_HOST?: string;
  readonly [key: string]: unknown;
}

export const DEFAULT_POSTHOG_HOST: PosthogAllowedHost = 'https://us.i.posthog.com';
export const ALLOWED_POSTHOG_HOSTS: readonly PosthogAllowedHost[] = Object.freeze([
  'https://us.i.posthog.com',
  'https://eu.i.posthog.com',
]);

const CLARITY_PROJECT_ID_RE = /^[a-z0-9]{6,20}$/i;
const POSTHOG_PUBLIC_KEY_RE = /^phc_[A-Za-z0-9_-]{16,80}$/;

const CLARITY_SCRIPT_HOSTS: readonly string[] = Object.freeze([
  'https://www.clarity.ms',
  'https://scripts.clarity.ms',
]);
const CLARITY_CONNECT_AND_IMG_HOSTS: readonly string[] = Object.freeze([
  'https://*.clarity.ms',
  'https://c.bing.com',
]);

export function isValidClarityProjectId(value: unknown): value is string {
  return typeof value === 'string' && CLARITY_PROJECT_ID_RE.test(value);
}

export function isValidPosthogPublicKey(value: unknown): value is string {
  return typeof value === 'string' && POSTHOG_PUBLIC_KEY_RE.test(value);
}

export function isValidPosthogHost(value: unknown): value is PosthogAllowedHost {
  return value === 'https://us.i.posthog.com' || value === 'https://eu.i.posthog.com';
}

export function resolveUxAnalyticsConfig(
  env: UxAnalyticsEnvLike | null | undefined,
  surface: UxAnalyticsSurface,
): UxAnalyticsRuntimeConfig | null {
  if (!env || typeof env !== 'object') return null;

  const flagValue = surface === 'owner_erp'
    ? env.OWNER_UX_ANALYTICS_ENABLED
    : env.DEMO_UX_ANALYTICS_ENABLED;
  if (flagValue !== 'true') return null;

  const clarityProjectId = isValidClarityProjectId(env.UX_CLARITY_PROJECT_ID)
    ? env.UX_CLARITY_PROJECT_ID
    : null;

  const rawHost = env.UX_POSTHOG_HOST;
  const hostOmitted = rawHost === undefined || rawHost === null || rawHost === '';
  const hostValid = hostOmitted || isValidPosthogHost(rawHost);
  const posthogHost: PosthogAllowedHost = hostOmitted
    ? DEFAULT_POSTHOG_HOST
    : (isValidPosthogHost(rawHost) ? rawHost : DEFAULT_POSTHOG_HOST);

  const posthogKey = hostValid && isValidPosthogPublicKey(env.UX_POSTHOG_PUBLIC_KEY)
    ? env.UX_POSTHOG_PUBLIC_KEY
    : null;

  if (!clarityProjectId && !posthogKey) return null;

  return {
    v: 1,
    enabled: true,
    surface,
    clarityProjectId,
    posthogKey,
    posthogHost,
    strictMasking: true,
    posthogReplayDisabled: true,
  };
}

export function resolveOwnerUxAnalyticsConfig(
  env: UxAnalyticsEnvLike | null | undefined,
): UxAnalyticsRuntimeConfig | null {
  return resolveUxAnalyticsConfig(env, 'owner_erp');
}

export function resolveDemoUxAnalyticsConfig(
  env: UxAnalyticsEnvLike | null | undefined,
): UxAnalyticsRuntimeConfig | null {
  return resolveUxAnalyticsConfig(env, 'demo');
}

function appendCspTokens(directive: string, extraTokens: readonly string[]): string {
  if (extraTokens.length === 0) return directive;
  const existing = new Set(directive.split(/\s+/).filter(Boolean));
  const additions = extraTokens.filter((token) => !existing.has(token));
  if (additions.length === 0) return directive;
  return `${directive} ${additions.join(' ')}`;
}

/**
 * Returns `baseCsp` byte-for-byte unchanged when `config` is null.
 * Otherwise appends ONLY the exact hosts required by the enabled valid providers.
 */
export function applyUxAnalyticsCsp(
  baseCsp: string,
  config: UxAnalyticsRuntimeConfig | null | undefined,
): string {
  if (!config) return baseCsp;

  const scriptAdditions = config.clarityProjectId ? CLARITY_SCRIPT_HOSTS : [];
  const connectAdditions = [
    ...(config.clarityProjectId ? CLARITY_CONNECT_AND_IMG_HOSTS : []),
    ...(config.posthogKey ? [config.posthogHost] : []),
  ];
  const imgAdditions = config.clarityProjectId ? CLARITY_CONNECT_AND_IMG_HOSTS : [];

  const parts = baseCsp.split(';').map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('script-src ')) {
      return appendCspTokens(trimmed, scriptAdditions);
    }
    if (trimmed.startsWith('connect-src ')) {
      return appendCspTokens(trimmed, connectAdditions);
    }
    if (trimmed.startsWith('img-src ')) {
      return appendCspTokens(trimmed, imgAdditions);
    }
    return trimmed;
  }).filter(Boolean);

  return parts.join('; ');
}

export function encodeUxAnalyticsMetaContent(config: UxAnalyticsRuntimeConfig): string {
  const bytes = new TextEncoder().encode(JSON.stringify(config));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Injects `<meta name="hisabiq-ux-config" content="<base64>">` into `<head>`
 * ONLY when `config` is non-null. Returns `html` unchanged otherwise.
 */
export function injectUxAnalyticsMeta(
  html: string,
  config: UxAnalyticsRuntimeConfig | null | undefined,
): string {
  if (!config) return html;
  const tag = `<meta name="hisabiq-ux-config" content="${encodeUxAnalyticsMetaContent(config)}">`;
  if (html.includes('</head>')) {
    return html.replace('</head>', `  ${tag}\n</head>`);
  }
  return `${tag}\n${html}`;
}
