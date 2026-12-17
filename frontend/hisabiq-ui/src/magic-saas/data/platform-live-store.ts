/**
 * Live Control Center data-layer client for `magic-saas` MVP.
 *
 * Connects the existing `magic-saas` Control Center to same-origin
 * `/api/platform/*` endpoints (protected by Super Admin Google + TOTP HttpOnly
 * cookie) with zero hardcoded hostnames so custom domain cutover works
 * automatically.
 */
export interface PlatformSignupRequest {
  readonly signupId: string;
  readonly gmail: string;
  readonly mobile: string;
  readonly businessName: string;
  readonly businessCategory: string;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly shopId: string | null;
  readonly rejectionReason: string;
  readonly createdAtMs: number;
  readonly reviewedAtMs: number | null;
  readonly trialDays?: number | null;
  readonly source?: string;
}

export interface PlatformShopSummary {
  readonly operationId: string;
  readonly shopId: string;
  readonly displayName: string;
  readonly ownerEmail?: string;
  readonly status: string;
  readonly failedStage?: string | null;
}

export interface PlatformClientOptions {
  readonly fetchImpl?: typeof fetch;
}

async function platformJson<T>(
  path: string,
  init: RequestInit = {},
  { fetchImpl = globalThis.fetch }: PlatformClientOptions = {},
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const response = await fetchImpl(`/api/platform${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const data = (await response.json().catch(() => null)) as T | null;
  return { ok: response.ok, status: response.status, data };
}

export async function fetchPlatformSignups(
  options: PlatformClientOptions = {},
): Promise<{ status: number; signups: PlatformSignupRequest[] }> {
  const res = await platformJson<{ signups?: PlatformSignupRequest[] }>('/signups', { method: 'GET' }, options);
  return {
    status: res.status,
    signups: res.ok && Array.isArray(res.data?.signups) ? res.data.signups : [],
  };
}

export async function approvePlatformSignup(
  signupId: string,
  operationId: string = crypto.randomUUID(),
  options: PlatformClientOptions = {},
) {
  return platformJson<{
    status: string;
    shopId: string;
    provisioningMode: string;
    email?: { sent: boolean; provider?: string };
  }>(
    '/signups/approve',
    { method: 'POST', body: JSON.stringify({ signupId, operationId }) },
    options,
  );
}

export async function rejectPlatformSignup(
  signupId: string,
  reason: string,
  options: PlatformClientOptions = {},
) {
  return platformJson<{ status: string; signupId: string }>(
    '/signups/reject',
    { method: 'POST', body: JSON.stringify({ signupId, reason }) },
    options,
  );
}

export async function fetchPlatformShops(
  options: PlatformClientOptions = {},
): Promise<{ status: number; shops: PlatformShopSummary[] }> {
  const res = await platformJson<{ shops?: PlatformShopSummary[] }>('/shops/list', { method: 'GET' }, options);
  return {
    status: res.status,
    shops: res.ok && Array.isArray(res.data?.shops) ? res.data.shops : [],
  };
}

export interface PlatformShopFeatureGrant {
  readonly shopId: string;
  readonly businessName: string;
  readonly featureKey: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly grantType: 'GRANT' | 'TRIAL' | 'PLAN';
  readonly expiresAtMs: number | null;
  readonly reason: string;
  readonly grantedBy: string;
  readonly updatedAtMs: number;
}

export async function fetchPlatformShopFeatureGrants(
  shopId?: string,
  options: PlatformClientOptions = {},
): Promise<{ status: number; grants: PlatformShopFeatureGrant[] }> {
  const res = await platformJson<{ grants?: PlatformShopFeatureGrant[] }>(
    '/shops/feature-grants/list',
    { method: 'POST', body: JSON.stringify(shopId ? { shopId } : {}) },
    options,
  );
  return {
    status: res.status,
    grants: res.ok && Array.isArray(res.data?.grants) ? res.data.grants : [],
  };
}

export async function setPlatformShopFeatureGrant(
  payload: {
    shopId: string;
    featureKey?: 'invoices.premium';
    enabled: boolean;
    grantType?: 'GRANT' | 'TRIAL' | 'PLAN';
    days?: number | null;
    reason?: string;
  },
  options: PlatformClientOptions = {},
) {
  return platformJson<{
    status: string;
    shopId: string;
    businessName?: string;
    featureKey: string;
    enabled: boolean;
    expiresAtMs: number | null;
  }>(
    '/shops/feature-grants/set',
    { method: 'POST', body: JSON.stringify({ featureKey: 'invoices.premium', ...payload }) },
    options,
  );
}
