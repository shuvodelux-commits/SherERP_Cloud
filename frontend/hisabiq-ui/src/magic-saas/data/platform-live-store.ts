/**
 * Phase 1 Live Platform Store for `magic-saas` Control Center.
 *
 * Keeps Control Center strictly origin-agnostic: all calls use same-origin
 * `/api/platform/*` paths with `credentials: 'same-origin'` and never hardcode
 * any `workers.dev` or custom domain.
 *
 * MVP Gate:
 * - `SAAS_MVP_ACTIVE_NAV_IDS` exposes ONLY live, backend-backed MVP surfaces
 *   (Approvals Queue & Shops Directory) so fake/unwired billing or marketing
 *   tabs are hidden until their later phases are backed by D1.
 */

export const SAAS_MVP_ACTIVE_NAV_IDS = new Set<string>([
  'home',
  'businesses',
]);

export interface PlatformSignupRequest {
  readonly signupId: string;
  readonly gmail: string;
  readonly mobileKey: string;
  readonly businessName: string;
  readonly businessCategory: string;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly shopId: string | null;
  readonly reviewedBy: string | null;
  readonly reviewNotes: string;
  readonly createdAtMs: number;
  readonly reviewedAtMs: number | null;
  readonly trialDays?: number | null;
  readonly source?: string;
}

export interface PlatformApiResult<T = unknown> {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: T;
  readonly message?: string;
}

async function platformPost<T>(path: string, body?: Record<string, unknown>): Promise<PlatformApiResult<T>> {
  try {
    const res = await fetch(`/api/platform${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(body ?? {}),
    });
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message: typeof payload.message === 'string'
          ? payload.message
          : (typeof payload.error === 'string' ? payload.error : `Request failed (${res.status})`),
      };
    }
    return { ok: true, status: res.status, data: payload as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      message: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function fetchPlatformSignups(
  statusFilter: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL' = 'PENDING',
): Promise<PlatformApiResult<{ signups: PlatformSignupRequest[] }>> {
  return platformPost<{ signups: PlatformSignupRequest[] }>('/signups/list', { statusFilter });
}

export function approvePlatformSignup(
  signupId: string,
  notes = '',
): Promise<PlatformApiResult<{ shopId: string; databaseId: string; emailSent?: boolean }>> {
  return platformPost('/signups/approve', { signupId, notes });
}

export function rejectPlatformSignup(
  signupId: string,
  notes = '',
): Promise<PlatformApiResult<{ signupId: string }>> {
  return platformPost('/signups/reject', { signupId, notes });
}

export function freezePlatformShop(
  shopId: string,
  reason: string,
): Promise<PlatformApiResult<{ shopId: string; status: string; securityEpoch: number }>> {
  return platformPost('/shops/freeze', { shopId, reason });
}

export function unfreezePlatformShop(
  shopId: string,
  reason: string,
): Promise<PlatformApiResult<{ shopId: string; status: string; securityEpoch: number }>> {
  return platformPost('/shops/unfreeze', { shopId, reason });
}

export function recoverPlatformOwnerGmail(
  shopId: string,
  newGmail: string,
  reason: string,
): Promise<PlatformApiResult<{ shopId: string; newGmail: string; securityEpoch: number }>> {
  return platformPost('/shops/recover-owner', { shopId, newGmail, reason });
}

export interface PlatformShopFeatureGrant {
  readonly shopId: string;
  readonly featureKey: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly grantedBy: string;
  readonly grantedAtMs: number;
  readonly expiresAtMs: number | null;
  readonly notes: string;
}

export function fetchPlatformFeatureGrants(
  shopId?: string,
): Promise<PlatformApiResult<{ grants: PlatformShopFeatureGrant[] }>> {
  return platformPost<{ grants: PlatformShopFeatureGrant[] }>(
    '/shops/feature-grants/list',
    shopId ? { shopId } : {},
  );
}

export function setPlatformPremiumInvoiceGrant(
  shopId: string,
  enabled: boolean,
  durationDays = 0,
  notes = '',
): Promise<PlatformApiResult<{ shopId: string; featureKey: string; enabled: boolean; expiresAtMs: number | null }>> {
  return platformPost('/shops/feature-grants/set', {
    shopId,
    featureKey: 'invoices.premium',
    enabled,
    durationDays: enabled ? durationDays : 0,
    notes,
  });
}
