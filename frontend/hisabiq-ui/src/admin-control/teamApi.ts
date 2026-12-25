/**
 * M14-W7: Admin Control Center Team & Roles HTTP Client (`/api/platform/saas/team/*`).
 * Zero URL query parameters; same-origin HttpOnly platform session cookie; no-store cache.
 */
import type { AdminFetchOptions, ApiReply } from './adminApi';

export type BuiltInPlatformRoleCode =
  | 'SUPER_ADMIN'
  | 'OPS_ADMIN'
  | 'BILLING_ADMIN'
  | 'SUPPORT_AGENT'
  | 'READ_ONLY_AUDITOR';

export type PlatformStaffRoleCode = string;

export type PlatformStaffStatus = 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export interface PlatformRoleDefinition {
  readonly code: BuiltInPlatformRoleCode;
  readonly label: string;
  readonly bn: string;
  readonly summary: string;
  readonly permitted: readonly string[];
  readonly denied: readonly string[];
}

export interface PlatformPermissionCatalogItem {
  readonly key: string;
  readonly group: string;
  readonly groupBn: string;
  readonly label: string;
  readonly labelBn: string;
}

export interface PlatformRoleDto {
  readonly roleCode: string;
  readonly label: string;
  readonly description: string;
  readonly isSystem: boolean;
  readonly isLocked: boolean;
  readonly permissions: readonly string[];
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly activeStaffCount: number;
  readonly createdBySubject: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface PlatformRolesListResponse {
  readonly status: string;
  readonly tableReady: boolean;
  readonly roles: readonly PlatformRoleDto[];
  readonly permissionCatalog: readonly PlatformPermissionCatalogItem[];
}

export interface PlatformRoleMutationResponse {
  readonly status: string;
  readonly role: PlatformRoleDto;
}

export const SUPER_ADMIN_ONLY_PERMISSIONS: readonly string[] = [
  '*',
  'team.manage',
  'roles.manage',
  'shops.delete',
  'shops.purge',
  'support.config_edit',
];

export const PLATFORM_ROLE_DEFINITIONS: readonly PlatformRoleDefinition[] = [
  {
    code: 'SUPER_ADMIN',
    label: 'Super Admin',
    bn: 'সুপার অ্যাডমিন',
    summary: 'Full Control Center authority including Team & Roles, Security Freeze, and TOTP emergency overrides.',
    permitted: ['All Control Center APIs', 'Team & Roles CRUD', 'Security Freeze / Unfreeze', 'TOTP Override & Safe Config Edit'],
    denied: ['Shop financial writes & SQL deletes (hard-blocked by W5 wall)'],
  },
  {
    code: 'OPS_ADMIN',
    label: 'Operations Admin',
    bn: 'অপারেশনস অ্যাডমিন',
    summary: 'Day-to-day shop onboarding, subscriptions, account controls, demo controls, and owner-approved support.',
    permitted: ['Shops & Signups', 'Shop & Demo Account Controls', 'Subscriptions & CRM', 'Owner-Approved Read-Only Support'],
    denied: ['Team & Roles mutations', 'Security Freeze / Unfreeze', 'TOTP Override', 'Refunds'],
  },
  {
    code: 'BILLING_ADMIN',
    label: 'Billing Admin',
    bn: 'বিলিং অ্যাডমিন',
    summary: 'Invoices, manual payment verification, refunds, catalog plans/offers, SMS credits, and reports.',
    permitted: ['Shops Read', 'Subscriptions & Invoices', 'Payment Verification & Refunds', 'Plans, Add-ons, Offers, SMS Credits & Reports'],
    denied: ['Team & Roles', 'Support Sessions & Requests', 'Security Freeze / Unfreeze', 'Assisted Config Edit'],
  },
  {
    code: 'SUPPORT_AGENT',
    label: 'Support Agent',
    bn: 'সাপোর্ট এজেন্ট',
    summary: 'Merchant ticket resolution, concierge services, knowledge base, and owner-approved read-only ERP diagnostics.',
    permitted: ['Shops Read', 'Support Tickets & Services', 'Knowledge Base', 'Owner-Approved Read-Only Support'],
    denied: ['Billing, Payments & Refunds', 'Plans & Offers', 'Security Freeze', 'TOTP Override', 'Team & Roles'],
  },
  {
    code: 'READ_ONLY_AUDITOR',
    label: 'Read-Only Auditor',
    bn: 'অডিটর (শুধু দেখুন)',
    summary: 'Zero-mutation visibility across directory, inbox, financial summaries, and immutable audit logs.',
    permitted: ['All list & detail read endpoints', 'Inbox & Platform Reports', 'Immutable Audit Log'],
    denied: ['All write and mutation endpoints (403)'],
  },
];

export interface PlatformStaffMember {
  readonly staffId: string;
  readonly email: string;
  readonly displayName: string;
  readonly roleCode: PlatformStaffRoleCode;
  readonly status: PlatformStaffStatus;
  readonly totpEnrolled: boolean;
  readonly totpEnrolledAtMs: number | null;
  readonly factorVersion: number;
  readonly activeSessionCount: number;
  readonly invitedBySubject: string;
  readonly lastActiveAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface PlatformTeamListResponse {
  readonly status: string;
  readonly staff: readonly PlatformStaffMember[];
  readonly rootSuperAdminEnabled: boolean;
  readonly activeSuperAdminCount: number;
}

export interface InvitePlatformStaffResponse {
  readonly status: string;
  readonly staff: PlatformStaffMember;
  readonly inviteToken: string;
  readonly expiresAtMs: number;
}

export interface UpdatePlatformStaffResponse {
  readonly status: string;
  readonly staff: PlatformStaffMember;
  readonly revokedSessions?: number;
}

export interface ResetStaffTotpResponse {
  readonly status: string;
  readonly staff: PlatformStaffMember;
  readonly inviteToken: string;
  readonly expiresAtMs: number;
  readonly revokedSessions: number;
}

export interface RevokeStaffSessionsResponse {
  readonly status: string;
  readonly staffId: string;
  readonly revokedSessions: number;
}

async function teamPost<T>(
  path: string,
  body: Record<string, unknown> = {},
  { fetchImpl = globalThis.fetch }: AdminFetchOptions = {},
): Promise<ApiReply<T>> {
  if (path.includes('?')) {
    return {
      ok: false,
      status: 400,
      data: null,
      code: 'QUERY_STRING_FORBIDDEN',
      error: 'Query strings are forbidden on Control Center endpoints.',
    };
  }
  try {
    const res = await fetchImpl(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: null,
        code: typeof parsed?.code === 'string' ? parsed.code : undefined,
        error:
          typeof parsed?.message === 'string'
            ? parsed.message
            : typeof parsed?.error === 'string'
              ? parsed.error
              : `Request failed (HTTP ${res.status})`,
      };
    }
    return { ok: true, status: res.status, data: (parsed ?? {}) as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export function fetchPlatformTeam(
  filters: {
    readonly status?: string;
    readonly roleCode?: string;
    readonly search?: string;
    readonly limit?: number;
  } = {},
  options?: AdminFetchOptions,
): Promise<ApiReply<PlatformTeamListResponse>> {
  const payload: Record<string, unknown> = {};
  if (filters.status && filters.status !== 'ALL') payload.status = filters.status;
  if (filters.roleCode && filters.roleCode !== 'ALL') payload.roleCode = filters.roleCode;
  if (filters.search && filters.search.trim()) payload.search = filters.search.trim();
  if (typeof filters.limit === 'number') payload.limit = filters.limit;
  return teamPost<PlatformTeamListResponse>('/api/platform/saas/team/list', payload, options);
}

export function invitePlatformStaff(
  payload: {
    readonly email: string;
    readonly displayName: string;
    readonly roleCode: PlatformStaffRoleCode;
    readonly totpCode: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<InvitePlatformStaffResponse>> {
  return teamPost<InvitePlatformStaffResponse>(
    '/api/platform/saas/team/invite',
    {
      email: payload.email.trim().toLowerCase(),
      displayName: payload.displayName.trim(),
      roleCode: payload.roleCode,
      totpCode: payload.totpCode.trim(),
    },
    options,
  );
}

export function updatePlatformStaffRole(
  payload: {
    readonly staffId: string;
    readonly roleCode: PlatformStaffRoleCode;
    readonly totpCode: string;
    readonly reason: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<UpdatePlatformStaffResponse>> {
  return teamPost<UpdatePlatformStaffResponse>(
    '/api/platform/saas/team/role/update',
    {
      staffId: payload.staffId,
      roleCode: payload.roleCode,
      totpCode: payload.totpCode.trim(),
      reason: payload.reason.trim(),
    },
    options,
  );
}

export function updatePlatformStaffStatus(
  payload: {
    readonly staffId: string;
    readonly status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
    readonly totpCode: string;
    readonly reason: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<UpdatePlatformStaffResponse>> {
  return teamPost<UpdatePlatformStaffResponse>(
    '/api/platform/saas/team/status/update',
    {
      staffId: payload.staffId,
      status: payload.status,
      totpCode: payload.totpCode.trim(),
      reason: payload.reason.trim(),
    },
    options,
  );
}

export function resetPlatformStaffTotp(
  payload: {
    readonly staffId: string;
    readonly totpCode: string;
    readonly reason: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<ResetStaffTotpResponse>> {
  return teamPost<ResetStaffTotpResponse>(
    '/api/platform/saas/team/totp/reset',
    {
      staffId: payload.staffId,
      totpCode: payload.totpCode.trim(),
      reason: payload.reason.trim(),
    },
    options,
  );
}

export function revokePlatformStaffSessions(
  payload: {
    readonly staffId: string;
    readonly reason?: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<RevokeStaffSessionsResponse>> {
  return teamPost<RevokeStaffSessionsResponse>(
    '/api/platform/saas/team/sessions/revoke',
    {
      staffId: payload.staffId,
      ...(payload.reason && payload.reason.trim() ? { reason: payload.reason.trim() } : {}),
    },
    options,
  );
}

export function fetchPlatformRoles(
  options?: AdminFetchOptions,
): Promise<ApiReply<PlatformRolesListResponse>> {
  return teamPost<PlatformRolesListResponse>('/api/platform/saas/roles/list', {}, options);
}

export function createPlatformRole(
  payload: {
    readonly roleCode: string;
    readonly label: string;
    readonly description: string;
    readonly permissions: readonly string[];
    readonly totpCode: string;
    readonly reason: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<PlatformRoleMutationResponse>> {
  return teamPost<PlatformRoleMutationResponse>(
    '/api/platform/saas/roles/create',
    {
      roleCode: payload.roleCode.trim().toUpperCase(),
      label: payload.label.trim(),
      description: payload.description.trim(),
      permissions: [...payload.permissions],
      totpCode: payload.totpCode.trim(),
      reason: payload.reason.trim(),
    },
    options,
  );
}

export function updatePlatformRole(
  payload: {
    readonly roleCode: string;
    readonly label: string;
    readonly description: string;
    readonly permissions: readonly string[];
    readonly totpCode: string;
    readonly reason: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<PlatformRoleMutationResponse>> {
  return teamPost<PlatformRoleMutationResponse>(
    '/api/platform/saas/roles/update',
    {
      roleCode: payload.roleCode.trim().toUpperCase(),
      label: payload.label.trim(),
      description: payload.description.trim(),
      permissions: [...payload.permissions],
      totpCode: payload.totpCode.trim(),
      reason: payload.reason.trim(),
    },
    options,
  );
}

export function archivePlatformRole(
  payload: {
    readonly roleCode: string;
    readonly archived: boolean;
    readonly totpCode: string;
    readonly reason: string;
  },
  options?: AdminFetchOptions,
): Promise<ApiReply<PlatformRoleMutationResponse>> {
  return teamPost<PlatformRoleMutationResponse>(
    '/api/platform/saas/roles/archive',
    {
      roleCode: payload.roleCode.trim().toUpperCase(),
      archived: payload.archived,
      totpCode: payload.totpCode.trim(),
      reason: payload.reason.trim(),
    },
    options,
  );
}
