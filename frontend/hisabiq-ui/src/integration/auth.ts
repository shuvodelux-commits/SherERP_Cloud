import { ApiError } from './errors.ts';
import { requestJson } from './http.ts';

export interface LoginResponse {
  data: {
    accessToken: string;
    refreshToken: string;
    user: { id: string; username: string };
  };
}

export interface MyAccessResponse {
  data: {
    tenantId: string;
    timezone: string;
    user: { id: string; username: string; displayName: string; roleName: string };
    businessName: string;
    permissions: string[];
    features: string[];
  };
}

const ulidPattern = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function ulid(value: unknown): value is string {
  return typeof value === 'string' && ulidPattern.test(value);
}

// Existing Nest JWT and rotating refresh credentials are ASCII token strings.
// Reject whitespace/control-bearing tokens before the future SessionStore sees them.
function validToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value);
}

function invalidResponse(): never {
  throw new ApiError('protocol', 'Invalid API response');
}

function decodeLogin(raw: unknown): LoginResponse {
  if (!record(raw) || !record(raw.data)) return invalidResponse();
  const data = raw.data;
  if (!validToken(data.accessToken) || !validToken(data.refreshToken) || !record(data.user) ||
      !ulid(data.user.id) || !nonblank(data.user.username)) return invalidResponse();
  return raw as unknown as LoginResponse;
}

function validTimezone(value: unknown): value is string {
  if (!nonblank(value)) return false;
  // Match the backend /me schema rather than accepting unrelated Intl aliases.
  if (value !== 'UTC' && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonblank);
}

function decodeMyAccess(raw: unknown): MyAccessResponse {
  if (!record(raw) || !record(raw.data)) return invalidResponse();
  const data = raw.data;
  if (!ulid(data.tenantId) || !validTimezone(data.timezone) || !record(data.user) ||
      !ulid(data.user.id) || !nonblank(data.user.username) || !nonblank(data.user.displayName) ||
      !nonblank(data.user.roleName) || !nonblank(data.businessName) ||
      !stringList(data.permissions) || !stringList(data.features)) return invalidResponse();
  return raw as unknown as MyAccessResponse;
}

export function loginPassword(identifier: string, password: string, signal?: AbortSignal): Promise<LoginResponse> {
  return requestJson({ method: 'POST', path: '/api/v1/auth/login', body: { identifier, password }, signal }, decodeLogin);
}

export function loginPin(refreshToken: string, pin: string, signal?: AbortSignal): Promise<LoginResponse> {
  return requestJson({ method: 'POST', path: '/api/v1/auth/login/pin', body: { refreshToken, pin }, signal }, decodeLogin);
}

export function refreshSession(refreshToken: string, signal?: AbortSignal): Promise<LoginResponse> {
  return requestJson({ method: 'POST', path: '/api/v1/auth/refresh', body: { refreshToken }, signal }, decodeLogin);
}

export function logoutSession(refreshToken: string, signal?: AbortSignal): Promise<void> {
  return requestJson({ method: 'POST', path: '/api/v1/auth/logout', body: { refreshToken }, signal }, () => invalidResponse());
}

export function readMyAccess(accessToken: string, signal?: AbortSignal): Promise<MyAccessResponse> {
  return requestJson({ method: 'GET', path: '/api/v1/me', accessToken, signal }, decodeMyAccess);
}

export interface SignupRequest {
  fullName: string;
  phone: string;
  password: string;
  businessName: string;
  timezone?: string;
}

export interface SignupResponse extends LoginResponse {
  data: LoginResponse['data'] & {
    tenant: { id: string; name: string };
  };
}

export interface ConfigurePinResponse {
  data: { hasPin: boolean };
}

export interface TenantMembershipSummary {
  tenantId: string;
  businessName: string;
  roleCode: string;
  isDefault: boolean;
}

export interface MyTenantsResponse {
  data: {
    currentTenantId: string;
    tenants: TenantMembershipSummary[];
  };
}

function decodeTenantAuth(raw: unknown): SignupResponse {
  const base = decodeLogin(raw);
  const data = (raw as { data: Record<string, unknown> }).data;
  if (!record(data.tenant) || !ulid(data.tenant.id) || !nonblank(data.tenant.name)) {
    return invalidResponse();
  }
  return {
    data: {
      ...base.data,
      tenant: { id: data.tenant.id, name: data.tenant.name },
    },
  };
}

function decodeConfigurePin(raw: unknown): ConfigurePinResponse {
  if (!record(raw) || !record(raw.data) || typeof raw.data.hasPin !== 'boolean') {
    return invalidResponse();
  }
  return { data: { hasPin: raw.data.hasPin } };
}

function decodeMyTenants(raw: unknown): MyTenantsResponse {
  if (!record(raw) || !record(raw.data)) return invalidResponse();
  const data = raw.data;
  if (!ulid(data.currentTenantId) || !Array.isArray(data.tenants)) return invalidResponse();
  const tenants: TenantMembershipSummary[] = [];
  for (const item of data.tenants) {
    if (
      !record(item) ||
      !ulid(item.tenantId) ||
      !nonblank(item.businessName) ||
      !nonblank(item.roleCode) ||
      typeof item.isDefault !== 'boolean'
    ) {
      return invalidResponse();
    }
    tenants.push({
      tenantId: item.tenantId,
      businessName: item.businessName,
      roleCode: item.roleCode,
      isDefault: item.isDefault,
    });
  }
  return {
    data: {
      currentTenantId: data.currentTenantId,
      tenants,
    },
  };
}

export function signupAccount(input: SignupRequest, signal?: AbortSignal): Promise<SignupResponse> {
  return requestJson({ method: 'POST', path: '/api/v1/auth/signup', body: input, signal }, decodeTenantAuth);
}

export function configurePin(
  accessToken: string,
  newPin: string,
  currentPin?: string,
  signal?: AbortSignal,
): Promise<ConfigurePinResponse> {
  const body = currentPin !== undefined ? { currentPin, newPin } : { newPin };
  return requestJson({ method: 'POST', path: '/api/v1/auth/pin', body, accessToken, signal }, decodeConfigurePin);
}

export function listMyTenants(accessToken: string, signal?: AbortSignal): Promise<MyTenantsResponse> {
  return requestJson({ method: 'GET', path: '/api/v1/auth/tenants', accessToken, signal }, decodeMyTenants);
}

export function switchTenant(
  accessToken: string,
  tenantId: string,
  signal?: AbortSignal,
): Promise<SignupResponse> {
  return requestJson(
    { method: 'POST', path: '/api/v1/auth/switch-tenant', body: { tenantId }, accessToken, signal },
    decodeTenantAuth,
  );
}
