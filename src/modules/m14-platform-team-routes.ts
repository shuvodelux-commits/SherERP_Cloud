/**
 * M14-W7: Multi-Staff Admin Auth & Team Management HTTP Routes (Issue #1182).
 *
 * Security invariants:
 * - Flag-gated behind `PLATFORM_STAFF_AUTH_ENABLED === 'true'` (`404` when off).
 * - 100% POST JSON endpoints; zero URL query parameters (`400` on any query string).
 * - Strict same-origin check (`403` when `Origin` does not match `PLATFORM_AUTH_ORIGIN`).
 * - `limitIngress`, `limitBody`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
 * - Every `/api/platform/saas/team/*` endpoint requires live `SUPER_ADMIN` principal.
 */
import { setCookie } from 'hono/cookie';
import type {
  D1DatabaseLike,
  HonoRouteAppLike,
  HonoRouteContextLike,
  PlatformAdminRouteInstallerDeps,
} from '../types/worker-env.js';
import { PLATFORM_SESSION_COOKIE } from './m03-platform-signup-admin-routes.ts';
import {
  PLATFORM_CHALLENGE_COOKIE,
  STAFF_SESSION_MS,
  hasPlatformPermission,
  resolvePlatformAdminPrincipal,
  type PlatformAdminPrincipal,
  type TeamTotpEnvView,
} from '../auth/platform-staff-auth.ts';
import {
  archivePlatformRole,
  completeStaffEnrollment,
  createPlatformRole,
  invitePlatformStaff,
  listPlatformRoles,
  listPlatformTeam,
  resetPlatformStaffTotp,
  revokePlatformStaffSessions,
  startStaffEnrollment,
  issuePlatformStaffSession,
  updatePlatformRole,
  updatePlatformStaffRole,
  updatePlatformStaffStatus,
} from '../db/m14-platform-team.ts';

interface TeamWorkerEnv extends TeamTotpEnvView {
  readonly CONTROL_DB?: D1DatabaseLike | null;
  readonly PLATFORM_AUTH_ORIGIN?: unknown;
}

const API_CSP = "default-src 'none'; frame-ancestors 'none'";

export const PLATFORM_TEAM_ROUTE_PATHS = Object.freeze([
  '/api/platform/auth/staff/enroll/start',
  '/api/platform/auth/staff/enroll/complete',
  '/api/platform/auth/staff/login',
  '/api/platform/saas/team/list',
  '/api/platform/saas/team/invite',
  '/api/platform/saas/team/role/update',
  '/api/platform/saas/team/status/update',
  '/api/platform/saas/team/totp/reset',
  '/api/platform/saas/team/sessions/revoke',
  '/api/platform/saas/roles/list',
  '/api/platform/saas/roles/create',
  '/api/platform/saas/roles/update',
  '/api/platform/saas/roles/archive',
]);

function jsonResponse(
  c: HonoRouteContextLike,
  status: number,
  payload: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': API_CSP,
    ...extraHeaders,
  };
  for (const [k, v] of Object.entries(headers)) {
    c.header(k, v);
  }
  return c.json(payload, status);
}

function readExactCookie(cookieHeader: string | undefined, cookieName: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  const prefix = `${cookieName}=`;
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      const value = trimmed.slice(prefix.length).trim();
      return /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : null;
    }
  }
  return null;
}

function hasQueryString(urlStr: string): boolean {
  try {
    return new URL(urlStr).search.length > 0;
  } catch {
    return urlStr.includes('?');
  }
}

function isOriginAllowed(c: HonoRouteContextLike, env: TeamWorkerEnv): boolean {
  const expected = typeof env.PLATFORM_AUTH_ORIGIN === 'string' ? env.PLATFORM_AUTH_ORIGIN.trim() : '';
  const origin = c.req.header('Origin') || '';
  return Boolean(expected) && origin === expected;
}

async function readStrictJsonBody(
  c: HonoRouteContextLike,
): Promise<{ readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false }> {
  try {
    const parsed: unknown = await c.req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false };
    }
    if (Object.prototype.hasOwnProperty.call(parsed, '__proto__')) {
      return { ok: false };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

function mapDomainStatusToHttp(status: string): number {
  switch (status) {
    case 'created':
      return 201;
    case 'ok':
      return 200;
    case 'invalid':
      return 400;
    case 'unauthorized':
      return 401;
    case 'forbidden':
    case 'totp-denied':
      return 403;
    case 'not-found':
      return 404;
    case 'conflict':
      return 409;
    case 'rate-limited':
      return 429;
    case 'unavailable':
      return 503;
    default:
      return 400;
  }
}

export async function requireRolePermission(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  staffAuthEnabled: boolean,
  requiredPermission: string,
): Promise<
  | { readonly ok: true; readonly principal: PlatformAdminPrincipal }
  | { readonly ok: false; readonly status: 401 | 403; readonly code: string; readonly message: string }
> {
  const principal = await resolvePlatformAdminPrincipal(db, sessionToken, staffAuthEnabled);
  if (!principal) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      message: 'Valid Control Center session required.',
    };
  }
  if (!hasPlatformPermission(principal, requiredPermission)) {
    return {
      ok: false,
      status: 403,
      code: 'INSUFFICIENT_ROLE_PERMISSION',
      message: `Role ${principal.role} does not have permission '${requiredPermission}'.`,
    };
  }
  return { ok: true, principal };
}

export function registerPlatformTeamRoutes(
  app: HonoRouteAppLike,
  {
    limitIngress = async (_c, next) => next(),
    limitBody = async (_c, next) => next(),
    sessionCookie = PLATFORM_SESSION_COOKIE,
  }: PlatformAdminRouteInstallerDeps = {},
): void {
  const guardTeamTransport = (c: HonoRouteContextLike): { readonly ok: true; readonly env: TeamWorkerEnv } | { readonly ok: false; readonly res: Response } => {
    const env = (c.env || {}) as TeamWorkerEnv;
    if (env.PLATFORM_STAFF_AUTH_ENABLED !== 'true') {
      return {
        ok: false,
        res: jsonResponse(c, 404, { error: 'Not found', code: 'PLATFORM_STAFF_AUTH_DISABLED' }),
      };
    }
    if (hasQueryString(c.req.url)) {
      return {
        ok: false,
        res: jsonResponse(c, 400, { error: 'Query strings are forbidden.', code: 'QUERY_STRING_FORBIDDEN' }),
      };
    }
    if (!isOriginAllowed(c, env)) {
      return {
        ok: false,
        res: jsonResponse(c, 403, { error: 'Origin forbidden', code: 'ORIGIN_FORBIDDEN' }),
      };
    }
    if (!env.CONTROL_DB || typeof env.CONTROL_DB.prepare !== 'function') {
      return {
        ok: false,
        res: jsonResponse(c, 503, { error: 'Control database unavailable', code: 'CONTROL_DB_UNAVAILABLE' }),
      };
    }
    return { ok: true, env };
  };

  const guardSuperAdmin = async (
    c: HonoRouteContextLike,
  ): Promise<
    | { readonly ok: true; readonly env: TeamWorkerEnv; readonly db: D1DatabaseLike; readonly principal: PlatformAdminPrincipal }
    | { readonly ok: false; readonly res: Response }
  > => {
    const transport = guardTeamTransport(c);
    if (!transport.ok) return transport;
    const token = readExactCookie(c.req.header('Cookie'), sessionCookie);
    const check = await requireRolePermission(
      transport.env.CONTROL_DB,
      token,
      true,
      'team.manage',
    );
    if (!check.ok) {
      return {
        ok: false,
        res: jsonResponse(c, check.status, {
          error: check.message,
          code: check.code,
          message: check.message,
        }),
      };
    }
    return {
      ok: true,
      env: transport.env,
      db: transport.env.CONTROL_DB!,
      principal: check.principal,
    };
  };

  // --- Staff Enrollment & Individual Google + TOTP Login ---

  app.post('/api/platform/auth/staff/enroll/start', limitIngress, limitBody, async (c) => {
    const transport = guardTeamTransport(c);
    if (!transport.ok) return transport.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const browserToken = readExactCookie(c.req.header('Cookie'), PLATFORM_CHALLENGE_COOKIE);
    const result = await startStaffEnrollment(transport.env.CONTROL_DB!, {
      env: transport.env,
      browserToken,
      inviteToken: body.data.inviteToken,
      credential: body.data.credential,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/auth/staff/enroll/complete', limitIngress, limitBody, async (c) => {
    const transport = guardTeamTransport(c);
    if (!transport.ok) return transport.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const browserToken = readExactCookie(c.req.header('Cookie'), PLATFORM_CHALLENGE_COOKIE);
    const result = await completeStaffEnrollment(transport.env.CONTROL_DB!, {
      env: transport.env,
      browserToken,
      inviteToken: body.data.inviteToken,
      totpCode: body.data.totpCode,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/auth/staff/login', limitIngress, limitBody, async (c) => {
    const transport = guardTeamTransport(c);
    if (!transport.ok) return transport.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const browserToken = readExactCookie(c.req.header('Cookie'), PLATFORM_CHALLENGE_COOKIE);
    const result = await issuePlatformStaffSession(transport.env.CONTROL_DB!, {
      env: transport.env,
      browserToken,
      credential: body.data.credential,
      totpCode: body.data.totpCode,
    });
    if (result.status !== 'ok') {
      return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
    }
    const maxAgeSec = Math.floor(STAFF_SESSION_MS / 1000);
    setCookie(c as Parameters<typeof setCookie>[0], sessionCookie, result.token, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      maxAge: maxAgeSec,
    });
    setCookie(c as Parameters<typeof setCookie>[0], PLATFORM_CHALLENGE_COOKIE, '', {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'Strict',
      maxAge: 0,
    });
    return jsonResponse(c, 200, {
      status: 'ok',
      expiresAtMs: result.expiresAtMs,
      staff: result.staff,
    });
  });

  // --- Team & Roles Management (SUPER_ADMIN only) ---

  app.post('/api/platform/saas/team/list', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await listPlatformTeam(auth.db, {
      status: body.data.status,
      roleCode: body.data.roleCode,
      search: body.data.search,
      limit: body.data.limit,
    });
    return jsonResponse(c, 200, result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/team/invite', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await invitePlatformStaff(auth.db, {
      principal: auth.principal,
      env: auth.env,
      email: body.data.email,
      displayName: body.data.displayName,
      roleCode: body.data.roleCode,
      totpCode: body.data.totpCode,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/team/role/update', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await updatePlatformStaffRole(auth.db, {
      principal: auth.principal,
      env: auth.env,
      staffId: body.data.staffId,
      roleCode: body.data.roleCode,
      totpCode: body.data.totpCode,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/team/status/update', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await updatePlatformStaffStatus(auth.db, {
      principal: auth.principal,
      env: auth.env,
      staffId: body.data.staffId,
      status: body.data.status,
      totpCode: body.data.totpCode,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/team/totp/reset', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await resetPlatformStaffTotp(auth.db, {
      principal: auth.principal,
      env: auth.env,
      staffId: body.data.staffId,
      totpCode: body.data.totpCode,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/team/sessions/revoke', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await revokePlatformStaffSessions(auth.db, {
      principal: auth.principal,
      staffId: body.data.staffId,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  // --- Custom & Editable Platform Roles (SUPER_ADMIN only) ---

  app.post('/api/platform/saas/roles/list', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await listPlatformRoles(auth.db);
    return jsonResponse(c, 200, result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/roles/create', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await createPlatformRole(auth.db, {
      principal: auth.principal,
      env: auth.env,
      roleCode: body.data.roleCode,
      label: body.data.label,
      description: body.data.description,
      permissions: body.data.permissions,
      totpCode: body.data.totpCode,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/roles/update', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await updatePlatformRole(auth.db, {
      principal: auth.principal,
      env: auth.env,
      roleCode: body.data.roleCode,
      label: body.data.label,
      description: body.data.description,
      permissions: body.data.permissions,
      totpCode: body.data.totpCode,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });

  app.post('/api/platform/saas/roles/archive', limitIngress, limitBody, async (c) => {
    const auth = await guardSuperAdmin(c);
    if (!auth.ok) return auth.res;
    const body = await readStrictJsonBody(c);
    if (!body.ok) {
      return jsonResponse(c, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
    }
    const result = await archivePlatformRole(auth.db, {
      principal: auth.principal,
      env: auth.env,
      roleCode: body.data.roleCode,
      archived: body.data.archived,
      totpCode: body.data.totpCode,
      reason: body.data.reason,
    });
    return jsonResponse(c, mapDomainStatusToHttp(result.status), result as unknown as Record<string, unknown>);
  });
}
