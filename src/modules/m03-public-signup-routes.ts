/**
 * M03 Phase 2 (M13-W5 TypeScript): Flag-gated Public Business Signup, 6-Digit Gmail OTP & Staff Shop Resolver routes.
 *
 * Mounted on the Owner Worker via registerOwnerStaffAuthRoutes so `/signup` and
 * `/api/owner/signup*` share the exact HTTPS/Origin/no-query-string middleware
 * boundary (`protectLogin`) without modifying any existing Owner login flow.
 *
 * Security hardening:
 * - Mandatory Gmail OTP verification on `POST /api/owner/signup` whenever Resend/Brevo is enabled.
 * - 60-second per-Gmail resend cooldown & 5/day cap (canonicalized across dot/alias tricks).
 * - Anti-bombing & anti-enumeration on `POST /api/owner/recovery/otp/send` (emails only approved owners).
 * - Optional Cloudflare Turnstile (`TURNSTILE_SECRET` + `TURNSTILE_SITE_KEY`) & honeypot bot trap.
 * - Dedicated strict rate limiter (`OWNER_OTP_LIMITER` / `OWNER_SIGNUP_INGRESS`) per IP + target key.
 * - Allowlisted `SHOP_POOL_01..09` binding resolution and physical `shop_identity` attestation on
 *   all multi-shop staff lookup, code issuance, and simplified password activation queries.
 *
 * Signup routes remain 404 unless `OWNER_PUBLIC_SIGNUP_ENABLED === 'true'`.
 */
import { getCookie } from 'hono/cookie';
import type {
  D1DatabaseLike,
  HonoRouteAppLike,
  HonoRouteContextLike,
  OwnerRouteInstallerDeps,
  OwnerWorkerEnv,
} from '../types/worker-env.js';
import {
  BD_BUSINESS_CATEGORIES,
  submitBusinessSignup,
} from '../auth/platform-signup-requests.ts';
import { verifyGoogleLoginIdToken } from '../auth/google-id-token.ts';
import {
  canonicalGmailKey,
  issueEmailOtp,
  normalizeGmail,
  verifyEmailOtp,
} from '../auth/platform-email-otp.ts';
import {
  consumeStaffActivationCode,
  issueStaffActivationCode,
} from '../auth/platform-staff-simple-code.ts';
import {
  resolveTurnstileSiteKey,
  verifyTurnstileToken,
} from '../auth/turnstile-verify.ts';
import { OWNER_SESSION_FRESH_SQL } from '../auth/platform-owner-session-deadline.ts';
import { hashOpaqueSessionToken } from '../auth/session-token.ts';
import { hashOwnerStaffPassword } from '../auth/m04-owner-staff-browser-auth.ts';
import { sendOtpEmail } from '../notifications/otp-email-sender.ts';
import { renderPublicSignupHtml } from '../ui/public-signup-page.ts';

export interface OwnerApprovalStatusResult {
  readonly status: 'NOT_REGISTERED' | 'PENDING' | 'REJECTED' | 'APPROVED';
  readonly businessName: string;
  readonly message: string;
}

interface ResolvedShopBinding {
  readonly shopId: string;
  readonly databaseId: string;
  readonly databaseMarker: string;
  readonly shopName: string;
  readonly shopDb: D1DatabaseLike;
}

interface ControlShopRow {
  readonly shop_id?: unknown;
  readonly database_id?: unknown;
  readonly database_marker?: unknown;
  readonly display_name?: unknown;
  readonly binding_key?: unknown;
}

interface TurnstileCheckResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly status?: number;
}

interface OtpVerifyResult {
  readonly verified?: boolean;
  readonly message?: string;
  readonly status?: number;
  readonly gmail?: string;
}

interface OtpIssueResult {
  readonly ok?: boolean;
  readonly message?: string;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly challengeToken?: string;
  readonly gmail?: string;
  readonly otpCode?: string;
  readonly expiresInSeconds?: number;
}

interface SignupSubmitResult {
  readonly status?: string;
  readonly message?: string;
  readonly signupId?: string;
  readonly gmail?: string;
  readonly mobileKey?: string;
  readonly businessName?: string;
  readonly businessCategory?: string;
}

interface StaffCodeIssueResult {
  readonly ok?: boolean;
  readonly message?: string;
  readonly status?: number;
  readonly code?: string;
  readonly mobile?: string;
  readonly expiresInSeconds?: number;
}

interface StaffCodeConsumeResult {
  readonly verified?: boolean;
  readonly message?: string;
  readonly status?: number;
}

const OWNER_SESSION_COOKIE = '__Host-shererp-owner-session';
const CLIENT_IP_RE = /^[0-9a-fA-F:.]{3,45}$/;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;

const BASE_SIGNUP_PAGE_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
].join('; ');

function buildSignupPageCsp(env: OwnerWorkerEnv | undefined): string {
  if (!resolveTurnstileSiteKey(env)) return BASE_SIGNUP_PAGE_CSP;
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
    "script-src 'unsafe-inline' https://challenges.cloudflare.com",
    "style-src 'unsafe-inline'",
    "frame-src https://challenges.cloudflare.com",
    "connect-src 'self'",
  ].join('; ');
}

function isEmailOtpActive(env: OwnerWorkerEnv | undefined): boolean {
  const explicit = String(env?.EMAIL_PROVIDER ?? '').trim().toLowerCase();
  if (explicit === 'disabled') return false;
  if (explicit === 'brevo' || explicit === 'resend') return true;
  return Boolean(String(env?.RESEND_API_KEY ?? '').trim());
}

function randomHex(byteCount: number = 32): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hasHoneypotValue(body: Record<string, unknown> | null): boolean {
  return typeof body?.website === 'string' && body.website.trim().length > 0;
}

function clientIpKey(c: HonoRouteContextLike): string {
  const raw = c.req.header('CF-Connecting-IP') ?? '';
  return CLIENT_IP_RE.test(raw) ? raw.toLowerCase() : 'unidentified';
}

async function enforceStrictRateLimit(
  c: HonoRouteContextLike,
  bucket: string,
  targetKey: string = '',
): Promise<Response | null> {
  const limiter = c.env?.OWNER_OTP_LIMITER ?? c.env?.OWNER_SIGNUP_INGRESS;
  if (typeof limiter?.limit !== 'function') return null;

  const ipVerdict = await limiter
    .limit({ key: `ip:${clientIpKey(c)}:${bucket}`.slice(0, 128) })
    .catch(() => ({ success: false }));
  if (ipVerdict?.success !== true) {
    return c.json({ success: false, message: 'Too many requests. Please wait a minute and try again.' }, 429);
  }

  if (targetKey) {
    const targetVerdict = await limiter
      .limit({ key: `target:${bucket}:${targetKey}`.slice(0, 128) })
      .catch(() => ({ success: false }));
    if (targetVerdict?.success !== true) {
      return c.json({ success: false, message: 'Too many requests for this account. Please try again later.' }, 429);
    }
  }
  return null;
}

function normalizeBdMobile(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const latin = raw
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .trim()
    .replace(/[\s-]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(latin)) return latin.replace(/^\+?880/, '0');
  if (/^1[3-9]\d{8}$/.test(latin)) return `0${latin}`;
  return /^01[3-9]\d{8}$/.test(latin) ? latin : null;
}

function resolveAllowlistedShopDb(
  env: OwnerWorkerEnv | undefined,
  row: ControlShopRow | null | undefined,
): D1DatabaseLike | null {
  if (!env || !row || typeof row.shop_id !== 'string') return null;
  const rawBinding = typeof row.binding_key === 'string' ? row.binding_key.trim() : '';
  if (rawBinding) {
    if (!POOL_BINDING_RE.test(rawBinding) || !Object.hasOwn(env, rawBinding)) {
      return null;
    }
    const poolDb = env[rawBinding] as D1DatabaseLike | undefined;
    return typeof poolDb?.prepare === 'function' ? poolDb : null;
  }
  const pilotDb = env.PLATFORM_PILOT_DB || env.PILOT_SHOP_DB;
  if (typeof pilotDb?.prepare !== 'function') return null;
  if (
    typeof env.PLATFORM_PILOT_SHOP_ID === 'string' &&
    env.PLATFORM_PILOT_SHOP_ID &&
    row.shop_id !== env.PLATFORM_PILOT_SHOP_ID
  ) {
    return null;
  }
  if (
    typeof env.PLATFORM_PILOT_D1_ID === 'string' &&
    env.PLATFORM_PILOT_D1_ID &&
    typeof row.database_id === 'string' &&
    row.database_id !== env.PLATFORM_PILOT_D1_ID
  ) {
    return null;
  }
  return pilotDb;
}

async function verifyPhysicalShopIdentity(
  shopDb: D1DatabaseLike | null | undefined,
  {
    shopId,
    databaseId,
    databaseMarker,
  }: { readonly shopId: string; readonly databaseId: string; readonly databaseMarker: string },
): Promise<boolean> {
  if (typeof shopDb?.prepare !== 'function' || !shopId || !databaseId || !databaseMarker) {
    return false;
  }
  try {
    const identity = await shopDb.prepare(
      'SELECT shop_id, database_id, database_marker FROM shop_identity WHERE singleton = 1 LIMIT 1',
    ).first();
    return Boolean(
      identity &&
      identity.shop_id === shopId &&
      identity.database_id === databaseId &&
      identity.database_marker === databaseMarker,
    );
  } catch {
    return false;
  }
}

async function hasActiveStaffMobile(
  shopDb: D1DatabaseLike | null | undefined,
  phoneKey: string | null,
): Promise<boolean> {
  if (!shopDb?.prepare || !phoneKey) return false;
  const intlPlus = `+88${phoneKey}`;
  const intlNoPlus = `88${phoneKey}`;
  const found = await shopDb.prepare(
    `SELECT 1 FROM owner_staff_users
     WHERE status = 'Active'
       AND (
         mobile IN (?, ?, ?)
         OR replace(replace(trim(mobile), ' ', ''), '-', '') IN (?, ?, ?)
       )
     LIMIT 1`,
  ).bind(phoneKey, intlPlus, intlNoPlus, phoneKey, intlPlus, intlNoPlus).first().catch(() => null);
  return Boolean(found);
}

async function resolveAuthenticatedOwnerShop(
  c: HonoRouteContextLike,
): Promise<ResolvedShopBinding | null> {
  const token = getCookie(c as Parameters<typeof getCookie>[0], OWNER_SESSION_COOKIE);
  if (typeof token !== 'string' || token.length < 32 || !c.env?.CONTROL_DB?.prepare) return null;
  const tokenHash = await hashOpaqueSessionToken(token).catch(() => null);
  if (!tokenHash) return null;
  const row = await c.env.CONTROL_DB.prepare(`
    SELECT s.shop_id, b.database_id, b.database_marker, r.display_name, p.binding_key
    FROM platform_shop_owner_sessions s
    JOIN platform_shop_owner_access a ON a.shop_id = s.shop_id AND a.enabled = 1
    JOIN platform_shop_bindings b ON b.shop_id = s.shop_id
    JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
    LEFT JOIN platform_shop_provisioning p ON p.shop_id = s.shop_id
    WHERE s.token_hash = ? AND ${OWNER_SESSION_FRESH_SQL}
    LIMIT 1
  `).bind(tokenHash).first<ControlShopRow>().catch(() => null);
  if (!row?.shop_id) return null;
  const shopDb = resolveAllowlistedShopDb(c.env, row);
  if (!shopDb) return null;
  const verified = await verifyPhysicalShopIdentity(shopDb, {
    shopId: String(row.shop_id),
    databaseId: String(row.database_id || ''),
    databaseMarker: String(row.database_marker || ''),
  });
  if (!verified) return null;
  return {
    shopId: String(row.shop_id),
    databaseId: String(row.database_id),
    databaseMarker: String(row.database_marker),
    shopName: String(row.display_name || 'HisabIQ Shop'),
    shopDb,
  };
}

async function resolveStaffShopsByMobile(
  env: OwnerWorkerEnv | undefined,
  phoneKey: string,
): Promise<ResolvedShopBinding[]> {
  const matches: ResolvedShopBinding[] = [];
  const seen = new Set<string>();
  if (env?.CONTROL_DB?.prepare) {
    const hasLifecycle = Boolean(
      await env.CONTROL_DB.prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'saas_shop_lifecycle' LIMIT 1",
      ).first().catch(() => null),
    );
    const listed = await env.CONTROL_DB.prepare(`
      SELECT b.shop_id, b.database_id, b.database_marker, r.display_name, p.binding_key
      FROM platform_shop_bindings b
      JOIN platform_shop_reservations r ON r.shop_id = b.shop_id
      LEFT JOIN platform_shop_provisioning p ON p.shop_id = b.shop_id
      LEFT JOIN platform_shop_owner_access a ON a.shop_id = b.shop_id
      WHERE (a.enabled IS NULL OR a.enabled = 1)
        ${hasLifecycle ? "AND NOT EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = b.shop_id AND lc.state IN ('SOFT_DELETED', 'PURGED'))" : ''}
      LIMIT 100
    `).all<ControlShopRow>().catch(() => null);
    for (const row of listed?.results ?? []) {
      const shopDb = resolveAllowlistedShopDb(env, row);
      const rowShopId = typeof row.shop_id === 'string' ? row.shop_id : '';
      if (!shopDb || !rowShopId || seen.has(rowShopId)) continue;
      const identityOk = await verifyPhysicalShopIdentity(shopDb, {
        shopId: rowShopId,
        databaseId: String(row.database_id || ''),
        databaseMarker: String(row.database_marker || ''),
      });
      if (!identityOk) continue;
      if (await hasActiveStaffMobile(shopDb, phoneKey)) {
        seen.add(rowShopId);
        matches.push({
          shopId: rowShopId,
          databaseId: String(row.database_id),
          databaseMarker: String(row.database_marker),
          shopName: String(row.display_name || rowShopId),
          shopDb,
        });
      }
    }
  }
  const pilotDb = env?.PLATFORM_PILOT_DB || env?.PILOT_SHOP_DB;
  const pilotId = env?.PLATFORM_PILOT_SHOP_ID || env?.PILOT_SHOP_ID;
  const pilotDbId = env?.PLATFORM_PILOT_D1_ID || '';
  const pilotMarker = env?.PLATFORM_PILOT_MARKER || '';
  if (
    matches.length === 0 &&
    pilotDb?.prepare &&
    typeof pilotId === 'string' &&
    pilotId.trim() &&
    typeof pilotDbId === 'string' &&
    pilotDbId &&
    typeof pilotMarker === 'string' &&
    pilotMarker
  ) {
    const identityOk = await verifyPhysicalShopIdentity(pilotDb, {
      shopId: pilotId.trim(),
      databaseId: pilotDbId,
      databaseMarker: pilotMarker,
    });
    if (identityOk && (await hasActiveStaffMobile(pilotDb, phoneKey))) {
      matches.push({
        shopId: pilotId.trim(),
        databaseId: pilotDbId,
        databaseMarker: pilotMarker,
        shopName: String(env?.PILOT_SHOP_NAME || 'Shop'),
        shopDb: pilotDb,
      });
    }
  }
  return matches;
}

export async function lookupOwnerApprovalStatus(
  controlDb: D1DatabaseLike | null | undefined,
  rawGmail: unknown,
): Promise<OwnerApprovalStatusResult> {
  const gmail = normalizeGmail(rawGmail) as string | null;
  if (!gmail || !controlDb?.prepare) {
    return {
      status: 'NOT_REGISTERED',
      businessName: '',
      message: 'This Gmail is not approved for any shop yet. Please register first or contact your Super Admin.',
    };
  }
  const latest = await controlDb.prepare(
    `SELECT status, business_name FROM platform_signup_requests
     WHERE gmail = ?
     ORDER BY created_at_ms DESC
     LIMIT 1`,
  ).bind(gmail).first<{ readonly status?: string; readonly business_name?: string }>().catch(() => null);

  if (latest?.status === 'PENDING') {
    const biz = String(latest.business_name || '').trim();
    return {
      status: 'PENDING',
      businessName: biz,
      message: biz
        ? `Your registration for "${biz}" is waiting for Super Admin approval. You cannot sign in until approved.`
        : 'Your registration is waiting for Super Admin approval. You cannot sign in until approved.',
    };
  }
  if (latest?.status === 'REJECTED') {
    return {
      status: 'REJECTED',
      businessName: String(latest.business_name || '').trim(),
      message: 'Your registration was not approved by the administrator. Please contact support.',
    };
  }

  const approved = await controlDb.prepare(
    `SELECT shop_id FROM platform_owner_gmail_approvals WHERE email = ? LIMIT 1`,
  ).bind(gmail).first().catch(() => null);
  if (approved || latest?.status === 'APPROVED') {
    return {
      status: 'APPROVED',
      businessName: String(latest?.business_name || '').trim(),
      message: 'Your account is approved, but Google sign-in could not be completed. Please try again.',
    };
  }

  return {
    status: 'NOT_REGISTERED',
    businessName: '',
    message: 'This Gmail is not approved for any shop yet. Please register first or contact your Super Admin.',
  };
}

async function hasRegisteredOwnerGmail(
  controlDb: D1DatabaseLike | null | undefined,
  normalizedGmail: string,
): Promise<boolean> {
  if (!controlDb?.prepare || !normalizedGmail) return false;
  const canonical = canonicalGmailKey(normalizedGmail) as string | null;
  const canonicalLocal = canonical ? canonical.slice(0, canonical.indexOf('@')) : '';

  const approvedRow = await controlDb.prepare(
    `SELECT 1 FROM platform_owner_gmail_approvals
     WHERE email = ? OR replace(substr(email, 1, instr(email, '@') - 1), '.', '') = ?
     LIMIT 1`,
  ).bind(normalizedGmail, canonicalLocal).first().catch(() => null);
  if (approvedRow) return true;

  const signupRow = await controlDb.prepare(
    `SELECT 1 FROM platform_signup_requests
     WHERE (gmail = ? OR replace(substr(gmail, 1, instr(gmail, '@') - 1), '.', '') = ?)
       AND status = 'APPROVED'
     LIMIT 1`,
  ).bind(normalizedGmail, canonicalLocal).first().catch(() => null);
  return Boolean(signupRow);
}

async function findSignupConflict(
  controlDb: D1DatabaseLike | null | undefined,
  { gmail, mobileKey }: { readonly gmail: string | null; readonly mobileKey: string | null },
): Promise<string | null> {
  if (!controlDb?.prepare) return null;
  const hasLifecycle = Boolean(
    await controlDb
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'saas_shop_lifecycle' LIMIT 1")
      .first()
      .catch(() => null),
  );
  const activeGuard = hasLifecycle
    ? `AND (
        status = 'PENDING'
        OR shop_id IS NULL
        OR NOT EXISTS(
          SELECT 1 FROM saas_shop_lifecycle lc
          WHERE lc.shop_id = platform_signup_requests.shop_id
            AND lc.state IN ('SOFT_DELETED', 'PURGED')
        )
      )`
    : '';
  if (gmail) {
    const canonical = canonicalGmailKey(gmail) as string | null;
    const canonicalLocal = canonical ? canonical.slice(0, canonical.indexOf('@')) : '';
    const byGmail = await controlDb.prepare(
      `SELECT status FROM platform_signup_requests
       WHERE (gmail = ? OR replace(substr(gmail, 1, instr(gmail, '@') - 1), '.', '') = ?)
         AND status IN ('PENDING', 'APPROVED')
         ${activeGuard}
       LIMIT 1`,
    ).bind(gmail, canonicalLocal).first<{ readonly status?: string }>().catch(() => null);
    if (byGmail) {
      return byGmail.status === 'PENDING'
        ? `Gmail ${gmail} already has an application awaiting administrator approval.`
        : `Gmail ${gmail} is already registered for an approved business. Sign in with Google instead.`;
    }
  }
  if (mobileKey) {
    const byMobile = await controlDb.prepare(
      `SELECT status FROM platform_signup_requests
       WHERE mobile_key = ?
         AND status IN ('PENDING', 'APPROVED')
         ${activeGuard}
       LIMIT 1`,
    ).bind(mobileKey).first<{ readonly status?: string }>().catch(() => null);
    if (byMobile) {
      return byMobile.status === 'PENDING'
        ? `Mobile number ${mobileKey} already has an application awaiting administrator approval.`
        : `Mobile number ${mobileKey} is already registered for an approved business. Use a different mobile number or sign in with Google.`;
    }
  }
  return null;
}

export function registerPublicSignupRoutes(
  app: HonoRouteAppLike,
  { protectLogin, limitBody }: Pick<OwnerRouteInstallerDeps, 'protectLogin' | 'limitBody'> = {},
): void {
  if (
    typeof app?.get !== 'function' ||
    typeof app?.post !== 'function' ||
    typeof protectLogin !== 'function' ||
    typeof limitBody !== 'function'
  ) {
    throw new TypeError('Trusted M03 public signup route integration required');
  }

  const signupEnabled = (c: HonoRouteContextLike): boolean =>
    c.env?.OWNER_PUBLIC_SIGNUP_ENABLED === 'true';

  async function readJson(c: HonoRouteContextLike): Promise<Record<string, unknown> | null> {
    if (c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return null;
    }
    try {
      const body: unknown = await c.req.json();
      return body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  // Public Business Signup HTML page (origin-agnostic, English + Bangla toggle + 6-digit Gmail OTP)
  app.get('/signup', protectLogin, async (c) => {
    if (!signupEnabled(c)) return c.notFound();
    c.header('Cache-Control', 'no-store');
    c.header('Content-Security-Policy', buildSignupPageCsp(c.env));
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    return c.body(renderPublicSignupHtml({
      turnstileSiteKey: resolveTurnstileSiteKey(c.env),
      prefill: new URL(c.req.url).searchParams,
    }), 200, {
      'Content-Type': 'text/html; charset=utf-8',
    });
  });

  // Public allowlisted Bangladeshi business categories
  app.get('/api/owner/signup/categories', protectLogin, async (c) => {
    if (!signupEnabled(c)) return c.notFound();
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, categories: BD_BUSINESS_CATEGORIES }, 200);
  });

  // Cryptographically verified Gmail approval status check (used when Google sign-in is rejected before admin approval)
  app.post('/api/owner/signup/status', protectLogin, limitBody, async (c) => {
    if (c.env?.OWNER_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body || typeof body.credential !== 'string' || typeof body.nonce !== 'string' || body.nonce.length < 16) {
      return c.json({ success: false, message: 'Valid Google credential and nonce are required.' }, 400);
    }
    const verified = (await verifyGoogleLoginIdToken({
      token: body.credential,
      clientId: c.env?.PLATFORM_OWNER_CLIENT_ID,
      expectedNonce: body.nonce,
      requireGmail: true,
    })) as { readonly email?: string } | null;
    if (!verified?.email) {
      return c.json({ success: false, message: 'Google verification failed.' }, 401);
    }
    const info = await lookupOwnerApprovalStatus(c.env?.CONTROL_DB, verified.email);
    return c.json({ success: true, data: info }, 200);
  });

  // Public signup submission -> CONTROL_DB platform_signup_requests (PENDING)
  app.post('/api/owner/signup', protectLogin, limitBody, async (c) => {
    if (!signupEnabled(c)) return c.notFound();

    const rateBlocked = await enforceStrictRateLimit(c, 'signup');
    if (rateBlocked) return rateBlocked;

    const body = await readJson(c);
    if (!body) {
      return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    }
    if (hasHoneypotValue(body)) {
      return c.json({ success: false, message: 'Invalid signup submission.' }, 400);
    }

    const turnstileCheck = (await verifyTurnstileToken(
      c.req.raw,
      c.env,
      body.turnstileToken ?? body['cf-turnstile-response'],
      { expectedAction: 'signup', fetchImpl: c.env?.__TURNSTILE_FETCH_IMPL },
    )) as TurnstileCheckResult;
    if (!turnstileCheck.ok) {
      return c.json({ success: false, message: turnstileCheck.message }, turnstileCheck.status);
    }

    const otpChallengeToken = body.otpChallengeToken;
    const otpCode = body.otpCode;
    const signupPayload: Record<string, unknown> = { ...body };
    delete signupPayload.otpChallengeToken;
    delete signupPayload.otpCode;
    delete signupPayload.turnstileToken;
    delete signupPayload['cf-turnstile-response'];
    delete signupPayload.website;

    // Enforce Gmail OTP unconditionally whenever an email provider is active (closes OTP-skip bypass).
    if (isEmailOtpActive(c.env) || otpChallengeToken !== undefined || otpCode !== undefined) {
      const otpCheck = (await verifyEmailOtp(c.env?.CONTROL_DB, {
        challengeToken: otpChallengeToken,
        gmail: signupPayload.gmail,
        purpose: 'signup',
        otpCode,
      })) as OtpVerifyResult;
      if (!otpCheck.verified) {
        return c.json({ success: false, message: otpCheck.message }, otpCheck.status || 401);
      }
    }

    try {
      const result = (await submitBusinessSignup(c.env?.CONTROL_DB, signupPayload)) as SignupSubmitResult;
      if (result.status === 'created') {
        return c.json({
          success: true,
          message: result.message,
          data: {
            signupId: result.signupId,
            gmail: result.gmail,
            mobileKey: result.mobileKey,
            businessName: result.businessName,
            businessCategory: result.businessCategory,
            status: 'PENDING',
          },
        }, 201);
      }
      if (result.status === 'invalid') {
        return c.json({ success: false, message: result.message }, 400);
      }
      if (result.status === 'conflict') {
        const specific = await findSignupConflict(c.env?.CONTROL_DB, {
          gmail: normalizeGmail(signupPayload.gmail) as string | null,
          mobileKey: normalizeBdMobile(signupPayload.mobile),
        });
        return c.json({ success: false, message: specific || result.message }, 409);
      }
      return c.json({ success: false, message: 'Signup intake temporarily unavailable.' }, 503);
    } catch {
      return c.json({ success: false, message: 'Signup intake temporarily unavailable.' }, 503);
    }
  });

  // 6-digit Gmail OTP for Registration (sent via Resend / configured EMAIL_PROVIDER)
  app.post('/api/owner/signup/otp/send', protectLogin, limitBody, async (c) => {
    if (!signupEnabled(c)) return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    if (hasHoneypotValue(body)) {
      return c.json({ success: false, message: 'Invalid verification request.' }, 400);
    }

    const normalizedGmail = normalizeGmail(body.gmail) as string | null;
    if (!normalizedGmail) {
      return c.json({ success: false, message: 'Enter a valid @gmail.com address.' }, 400);
    }
    if (normalizedGmail.includes('+')) {
      return c.json({ success: false, message: 'Enter your primary @gmail.com address without "+" aliases.' }, 400);
    }

    const rateBlocked = await enforceStrictRateLimit(
      c,
      'signup-otp',
      (canonicalGmailKey(normalizedGmail) as string | null) || '',
    );
    if (rateBlocked) return rateBlocked;

    const turnstileCheck = (await verifyTurnstileToken(
      c.req.raw,
      c.env,
      body.turnstileToken ?? body['cf-turnstile-response'],
      { expectedAction: 'signup', fetchImpl: c.env?.__TURNSTILE_FETCH_IMPL },
    )) as TurnstileCheckResult;
    if (!turnstileCheck.ok) {
      return c.json({ success: false, message: turnstileCheck.message }, turnstileCheck.status);
    }

    try {
      const conflictMsg = await findSignupConflict(c.env?.CONTROL_DB, {
        gmail: normalizedGmail,
        mobileKey: normalizeBdMobile(body.mobile),
      });
      if (conflictMsg) {
        return c.json({ success: false, message: conflictMsg }, 409);
      }
      if (!isEmailOtpActive(c.env)) {
        return c.json({
          success: false,
          otpProviderDisabled: true,
          message: 'Email verification is not enabled yet. Set EMAIL_PROVIDER=resend and RESEND_API_KEY.',
        }, 503);
      }
      const issued = (await issueEmailOtp(c.env?.CONTROL_DB, {
        gmail: normalizedGmail,
        purpose: 'signup',
      })) as OtpIssueResult;
      if (!issued.ok) {
        if (issued.retryAfterSeconds) c.header('Retry-After', String(issued.retryAfterSeconds));
        return c.json({ success: false, message: issued.message }, issued.status || 400);
      }
      const delivery = await sendOtpEmail(
        c.env,
        {
          to: issued.gmail,
          otpCode: issued.otpCode,
          purpose: 'signup',
          businessName: body.businessName,
        },
        c.env?.__EMAIL_FETCH_IMPL ? { fetchImpl: c.env.__EMAIL_FETCH_IMPL } : {},
      );
      if (!delivery.sent) {
        return c.json({
          success: false,
          otpProviderDisabled: delivery.skipped === true,
          message: delivery.skipped
            ? 'Email verification is not enabled yet. Set EMAIL_PROVIDER=resend and RESEND_API_KEY.'
            : 'Could not send verification email. Please try again.',
        }, 503);
      }
      return c.json({
        success: true,
        data: {
          challengeToken: issued.challengeToken,
          gmail: issued.gmail,
          expiresInSeconds: issued.expiresInSeconds,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not send verification code.' }, 503);
    }
  });

  // 6-digit Gmail OTP for Owner Password / PIN Recovery (anti-bombing + anti-enumeration)
  app.post('/api/owner/recovery/otp/send', protectLogin, limitBody, async (c) => {
    if (c.env?.OWNER_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    if (hasHoneypotValue(body)) {
      return c.json({ success: false, message: 'Invalid recovery request.' }, 400);
    }

    const normalizedGmail = normalizeGmail(body.gmail) as string | null;
    if (!normalizedGmail) {
      return c.json({ success: false, message: 'Enter a valid @gmail.com address.' }, 400);
    }
    if (normalizedGmail.includes('+')) {
      return c.json({ success: false, message: 'Enter your primary @gmail.com address without "+" aliases.' }, 400);
    }

    const rateBlocked = await enforceStrictRateLimit(
      c,
      'recovery-otp',
      (canonicalGmailKey(normalizedGmail) as string | null) || '',
    );
    if (rateBlocked) return rateBlocked;

    const turnstileCheck = (await verifyTurnstileToken(
      c.req.raw,
      c.env,
      body.turnstileToken ?? body['cf-turnstile-response'],
      { expectedAction: 'recovery', fetchImpl: c.env?.__TURNSTILE_FETCH_IMPL },
    )) as TurnstileCheckResult;
    if (!turnstileCheck.ok) {
      return c.json({ success: false, message: turnstileCheck.message }, turnstileCheck.status);
    }

    try {
      if (!isEmailOtpActive(c.env)) {
        return c.json({
          success: false,
          otpProviderDisabled: true,
          message: 'Email recovery is not enabled yet. Set EMAIL_PROVIDER=resend and RESEND_API_KEY.',
        }, 503);
      }

      // Only email approved shop owners; return an indistinguishable 200 response for unknown Gmails
      // to stop third-party inbox bombing and prevent account enumeration.
      const registered = await hasRegisteredOwnerGmail(c.env?.CONTROL_DB, normalizedGmail);
      if (!registered) {
        return c.json({
          success: true,
          data: {
            challengeToken: randomHex(32),
            gmail: normalizedGmail,
            expiresInSeconds: 600,
          },
        }, 200);
      }

      const issued = (await issueEmailOtp(c.env?.CONTROL_DB, {
        gmail: normalizedGmail,
        purpose: 'recovery',
      })) as OtpIssueResult;
      if (!issued.ok) {
        if (issued.retryAfterSeconds) c.header('Retry-After', String(issued.retryAfterSeconds));
        return c.json({ success: false, message: issued.message }, issued.status || 400);
      }
      const delivery = await sendOtpEmail(
        c.env,
        {
          to: issued.gmail,
          otpCode: issued.otpCode,
          purpose: 'recovery',
        },
        c.env?.__EMAIL_FETCH_IMPL ? { fetchImpl: c.env.__EMAIL_FETCH_IMPL } : {},
      );
      if (!delivery.sent) {
        return c.json({
          success: false,
          otpProviderDisabled: delivery.skipped === true,
          message: delivery.skipped
            ? 'Email recovery is not enabled yet. Set EMAIL_PROVIDER=resend and RESEND_API_KEY.'
            : 'Could not send recovery code. Please try again.',
        }, 503);
      }
      return c.json({
        success: true,
        data: {
          challengeToken: issued.challengeToken,
          gmail: issued.gmail,
          expiresInSeconds: issued.expiresInSeconds,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not send recovery code.' }, 503);
    }
  });

  app.post('/api/owner/recovery/otp/verify', protectLogin, limitBody, async (c) => {
    if (c.env?.OWNER_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    const rateBlocked = await enforceStrictRateLimit(
      c,
      'recovery-verify',
      (canonicalGmailKey(body.gmail) as string | null) || '',
    );
    if (rateBlocked) return rateBlocked;
    try {
      const verified = (await verifyEmailOtp(c.env?.CONTROL_DB, {
        challengeToken: body.challengeToken,
        gmail: body.gmail,
        purpose: 'recovery',
        otpCode: body.otpCode,
      })) as OtpVerifyResult;
      if (!verified.verified) {
        return c.json({ success: false, message: verified.message }, verified.status || 401);
      }
      return c.json({
        success: true,
        data: { verified: true, gmail: verified.gmail },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not verify recovery code.' }, 503);
    }
  });

  // Mobile-only Staff Shop Resolver (avoids forcing staff to memorize 36-char Shop UUIDs for login or activation)
  app.post('/api/owner/staff/resolve-shop', protectLogin, limitBody, async (c) => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    const phoneKey = normalizeBdMobile(body.mobile);
    if (!phoneKey) {
      return c.json({ success: false, message: 'Enter a valid Bangladesh mobile number.' }, 400);
    }
    const rateBlocked = await enforceStrictRateLimit(c, 'staff-resolve', phoneKey);
    if (rateBlocked) return rateBlocked;
    const turnstileCheck = (await verifyTurnstileToken(
      c.req.raw,
      c.env,
      body.turnstileToken ?? body['cf-turnstile-response'],
      { expectedAction: 'staff-resolve', fetchImpl: c.env?.__TURNSTILE_FETCH_IMPL },
    )) as TurnstileCheckResult;
    if (!turnstileCheck.ok) {
      return c.json({ success: false, message: turnstileCheck.message }, turnstileCheck.status);
    }
    try {
      const matches = await resolveStaffShopsByMobile(c.env, phoneKey);
      return c.json({
        success: true,
        shops: matches.map(({ shopId, shopName }) => ({ shopId, shopName })),
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Shop lookup unavailable.' }, 503);
    }
  });

  // Authenticated Shop Owner issues a 6-digit numeric activation/reset code for an active staff member in THEIR OWN shop
  app.post('/api/owner/staff/code', protectLogin, limitBody, async (c) => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const ownerShop = await resolveAuthenticatedOwnerShop(c);
    if (!ownerShop) {
      return c.json({ success: false, message: 'Owner session required.' }, 401);
    }
    const body = await readJson(c);
    if (!body) {
      return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    }
    const phoneKey = normalizeBdMobile(body.mobile);
    if (!phoneKey) {
      return c.json({ success: false, message: 'Enter a valid Bangladesh mobile number.' }, 400);
    }
    try {
      const existsInOwnShop = await hasActiveStaffMobile(ownerShop.shopDb, phoneKey);
      if (!existsInOwnShop) {
        return c.json({ success: false, message: 'No active staff member with this mobile number in your shop.' }, 404);
      }
      const issued = (await issueStaffActivationCode(c.env?.CONTROL_DB, {
        shopId: ownerShop.shopId,
        mobile: phoneKey,
      })) as StaffCodeIssueResult;
      if (!issued.ok) {
        return c.json({ success: false, message: issued.message }, issued.status || 400);
      }
      const loginOrigin = String(c.env?.OWNER_AUTH_ORIGIN || '').trim();
      const whatsappText = [
        `HisabIQ (${ownerShop.shopName})`,
        `Mobile: ${issued.mobile}`,
        `6-Digit Code: ${issued.code} (valid 10 min)`,
        loginOrigin ? `Sign in: ${loginOrigin}` : '',
        'Tap "Staff sign-in" -> "First time? Set password" to set your password.',
      ].filter(Boolean).join('\n');
      c.header('Cache-Control', 'no-store');
      return c.json({
        success: true,
        data: {
          code: issued.code,
          shopId: ownerShop.shopId,
          shopName: ownerShop.shopName,
          mobile: issued.mobile,
          expiresInSeconds: issued.expiresInSeconds,
          whatsappText,
        },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Could not generate staff code.' }, 503);
    }
  });

  // Simplified Staff Password Setup / Activation (Mobile + 6-Digit Code + New Password — zero Shop UUID)
  app.post('/api/owner/staff/simple-activate', protectLogin, limitBody, async (c) => {
    if (c.env?.OWNER_STAFF_LOGIN_ENABLED !== 'true') return c.notFound();
    const body = await readJson(c);
    if (!body) return c.json({ success: false, message: 'Valid JSON payload is required.' }, 400);
    const phoneKey = normalizeBdMobile(body.mobile);
    if (!phoneKey) {
      return c.json({ success: false, message: 'Enter a valid Bangladesh mobile number.' }, 400);
    }
    const rateBlocked = await enforceStrictRateLimit(c, 'staff-activate', phoneKey);
    if (rateBlocked) return rateBlocked;
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8 || password.length > 1024) {
      return c.json({ success: false, message: 'Password must be at least 8 characters.' }, 400);
    }
    try {
      const matches = await resolveStaffShopsByMobile(c.env, phoneKey);
      if (matches.length === 0) {
        return c.json({ success: false, message: 'No active staff account found for this mobile number.' }, 404);
      }
      const requestedShopId = typeof body.selectedShopId === 'string' ? body.selectedShopId.trim() : '';
      let target = requestedShopId ? matches.find((m) => m.shopId === requestedShopId) : null;
      if (!target) {
        if (matches.length > 1) {
          return c.json({
            success: false,
            message: 'Select your shop first.',
            shops: matches.map(({ shopId, shopName }) => ({ shopId, shopName })),
          }, 409);
        }
        target = matches[0];
      }

      const verified = (await consumeStaffActivationCode(c.env?.CONTROL_DB, {
        shopId: target.shopId,
        mobile: phoneKey,
        code: body.code,
      })) as StaffCodeConsumeResult;
      if (!verified.verified) {
        return c.json({ success: false, message: verified.message }, verified.status || 401);
      }

      const passwordHash = await hashOwnerStaffPassword(password);
      const intlPlus = `+88${phoneKey}`;
      const intlNoPlus = `88${phoneKey}`;
      const updated = await target.shopDb.prepare(
        `UPDATE owner_staff_users
         SET password_hash = ?, auth_version = auth_version + 1, updated_at_ms = ?
         WHERE status = 'Active'
           AND EXISTS(
             SELECT 1 FROM shop_identity
             WHERE singleton = 1 AND shop_id = ? AND database_id = ? AND database_marker = ?
           )
           AND (
             mobile IN (?, ?, ?)
             OR replace(replace(trim(mobile), ' ', ''), '-', '') IN (?, ?, ?)
           )`,
      ).bind(
        passwordHash,
        Date.now(),
        target.shopId,
        target.databaseId,
        target.databaseMarker,
        phoneKey,
        intlPlus,
        intlNoPlus,
        phoneKey,
        intlPlus,
        intlNoPlus,
      ).run();

      if (Number(updated?.meta?.changes ?? 0) < 1) {
        return c.json({ success: false, message: 'Could not update staff password.' }, 500);
      }
      return c.json({
        success: true,
        data: { activated: true, shopId: target.shopId, mobile: phoneKey },
      }, 200);
    } catch {
      return c.json({ success: false, message: 'Staff activation temporarily unavailable.' }, 503);
    }
  });
}
