/**
 * Cloudflare Turnstile server-side siteverify helper for public auth/signup endpoints
 * (M13-W6 TypeScript).
 *
 * Opt-in fail-closed contract:
 * - When `env.TURNSTILE_SECRET` is unset/empty, returns `{ ok: true, skipped: true }`
 *   so local tests and deployments without Turnstile configured continue to run.
 * - Once `env.TURNSTILE_SECRET` is configured, every guarded endpoint requires a
 *   valid single-use Turnstile token (`<= 2048` chars), verifies `success === true`,
 *   enforces `expectedAction` (when provided) and allowed hostnames, and fails closed
 *   on network errors or timeouts.
 */
import type { OwnerWorkerEnv } from '../types/worker-env.js';

export interface TurnstileRequestLike {
  readonly url?: string;
  readonly headers?: {
    get?(name: string): string | null | undefined;
  };
}

export interface VerifyTurnstileOptions {
  readonly expectedAction?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

export type TurnstileVerifyResult =
  | { readonly ok: true; readonly skipped: true }
  | { readonly ok: true; readonly skipped: false; readonly hostname: string; readonly action: string }
  | { readonly ok: false; readonly status: number; readonly message: string };

interface TurnstileSiteverifyPayload {
  readonly success?: boolean;
  readonly action?: string;
  readonly hostname?: string;
}

const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DEFAULT_TIMEOUT_MS = 8_000;

export function isTurnstileConfigured(env: OwnerWorkerEnv | null | undefined): boolean {
  return Boolean(String(env?.TURNSTILE_SECRET ?? '').trim());
}

export function resolveTurnstileSiteKey(env: OwnerWorkerEnv | null | undefined): string {
  const key = String(env?.TURNSTILE_SITE_KEY ?? '').trim();
  return /^[A-Za-z0-9_-]{8,128}$/.test(key) ? key : '';
}

function allowedHostnamesForRequest(
  request: TurnstileRequestLike | Request | null | undefined,
  env: OwnerWorkerEnv | null | undefined,
): Set<string> {
  const configured = String(env?.TURNSTILE_HOSTNAMES ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (configured.length > 0) return new Set(configured);
  try {
    const host = new URL(String(request?.url ?? '')).hostname.toLowerCase();
    return host ? new Set([host]) : new Set();
  } catch {
    return new Set();
  }
}

export async function verifyTurnstileToken(
  request: TurnstileRequestLike | Request | null | undefined,
  env: OwnerWorkerEnv | null | undefined,
  token: unknown,
  {
    expectedAction = '',
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }: VerifyTurnstileOptions = {},
): Promise<TurnstileVerifyResult> {
  const secret = String(env?.TURNSTILE_SECRET ?? '').trim();
  if (!secret) {
    return { ok: true, skipped: true };
  }
  if (typeof token !== 'string' || token.trim().length === 0 || token.length > 2048) {
    return {
      ok: false,
      status: 400,
      message: 'Complete the security verification challenge and try again.',
    };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 503, message: 'Security verification unavailable.' };
  }

  const allowedHosts = allowedHostnamesForRequest(request, env);
  if (allowedHosts.size === 0) {
    return { ok: false, status: 503, message: 'Security verification host unconfigured.' };
  }

  const rawIp = request?.headers?.get?.('CF-Connecting-IP') ?? '';
  const body = new URLSearchParams({
    secret,
    response: token.trim(),
    idempotency_key: crypto.randomUUID(),
  });
  if (CLIENT_IP_RE.test(rawIp)) {
    body.set('remoteip', rawIp.toLowerCase());
  }

  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!response.ok) {
      return { ok: false, status: 503, message: 'Security verification unavailable. Please retry.' };
    }
    const result = (await response.json().catch(() => null)) as TurnstileSiteverifyPayload | null;
    if (!result || result.success !== true) {
      return { ok: false, status: 403, message: 'Security verification failed. Refresh and try again.' };
    }
    if (expectedAction && result.action !== expectedAction) {
      return { ok: false, status: 403, message: 'Security verification action mismatch.' };
    }
    const hostname = String(result.hostname ?? '').trim().toLowerCase();
    if (!hostname || !allowedHosts.has(hostname)) {
      return { ok: false, status: 403, message: 'Security verification origin mismatch.' };
    }
    return { ok: true, skipped: false, hostname, action: result.action || '' };
  } catch {
    return { ok: false, status: 503, message: 'Security verification timed out. Please retry.' };
  }
}
