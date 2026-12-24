/**
 * M14-W7: Multi-Staff Platform Admin Authentication, AES-256-GCM Per-Staff TOTP Crypto,
 * Google Workspace/Gmail ID Token Verification, and KISS 5-Role RBAC Resolver (Issue #1182).
 *
 * Security invariants (`docs/architecture/ADR-M14-W7-platform-admin-team.md`):
 * - Root singleton `platform_first_superadmin` remains authoritative break-glass principal.
 * - Plaintext per-staff TOTP secrets are NEVER stored in Control D1.
 * - AES-256-GCM encryption uses row-bound AAD (`staff_id:factor_version:totp_kek_version`).
 * - Supports zero-downtime KEK rotation via `PLATFORM_STAFF_TOTP_KEK_PREV`.
 * - Disabling `PLATFORM_STAFF_AUTH_ENABLED` immediately fails closed on staff sessions.
 */
import type { D1DatabaseLike } from '../types/worker-env.js';
import { CURRENT_PLATFORM_ADMIN_FROM, matchingStep } from './platform-superadmin-session.ts';
import { PLATFORM_ADMIN_TRUSTED_SESSION_MS } from './platform-admin-trusted-session.ts';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from './session-token.ts';

export type PlatformStaffRoleCode =
  | 'SUPER_ADMIN'
  | 'OPS_ADMIN'
  | 'BILLING_ADMIN'
  | 'SUPPORT_AGENT'
  | 'READ_ONLY_AUDITOR';

export type PlatformStaffStatus = 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export interface PlatformAdminPrincipal {
  readonly actorType: 'ADMIN';
  readonly principalId: string;
  readonly subject: string;
  readonly email: string | null;
  readonly displayName: string;
  readonly role: PlatformStaffRoleCode;
  readonly isRootSuperAdmin: boolean;
  readonly permissions: readonly string[];
  readonly sessionHash: string;
  readonly factorVersion: number;
}

export interface EncryptedStaffTotp {
  readonly ciphertext: string;
  readonly iv: string;
  readonly kekVersion: number;
}

export interface StaffGoogleIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
}

export interface TeamTotpEnvView {
  readonly PLATFORM_CLIENT_ID?: unknown;
  readonly PLATFORM_TOTP_SECRET?: unknown;
  readonly PLATFORM_FACTOR_VERSION?: unknown;
  readonly PLATFORM_FACTOR_ENCRYPTION_KEY?: unknown;
  readonly PLATFORM_STAFF_AUTH_ENABLED?: unknown;
  readonly PLATFORM_STAFF_TOTP_KEK?: unknown;
  readonly PLATFORM_STAFF_TOTP_KEK_VERSION?: unknown;
  readonly PLATFORM_STAFF_TOTP_KEK_PREV?: unknown;
}

export interface ParsedStaffKekConfig {
  readonly kekHex: string;
  readonly kekVersion: number;
  readonly prevKekHex: string | null;
}

interface RootSessionRow {
  readonly subject: string;
  readonly factor_version: number;
}

interface StaffSessionRow {
  readonly staff_id: string;
  readonly email: string;
  readonly display_name: string;
  readonly google_subject: string | null;
  readonly role_code: PlatformStaffRoleCode;
  readonly factor_version: number;
}

interface GoogleJwk {
  readonly kid?: string;
  readonly kty?: string;
  readonly alg?: string;
  readonly use?: string;
  readonly n?: string;
  readonly e?: string;
}

interface GoogleJwksResponse {
  readonly keys?: readonly GoogleJwk[];
}

export const PLATFORM_STAFF_ROLES: readonly PlatformStaffRoleCode[] = Object.freeze([
  'SUPER_ADMIN',
  'OPS_ADMIN',
  'BILLING_ADMIN',
  'SUPPORT_AGENT',
  'READ_ONLY_AUDITOR',
]);

const ROLE_SET: ReadonlySet<string> = new Set(PLATFORM_STAFF_ROLES);

export const PLATFORM_ROLE_PERMISSIONS: Readonly<Record<PlatformStaffRoleCode, readonly string[]>> =
  Object.freeze({
    SUPER_ADMIN: Object.freeze(['*']),
    OPS_ADMIN: Object.freeze([
      'saas.read',
      'shops.read',
      'signups.manage',
      'subscriptions.manage',
      'ops.read',
      'ops.manage',
      'tickets.read',
      'tickets.manage',
      'services.read',
      'services.manage',
      'kb.read',
      'kb.manage',
      'announcements.manage',
      'data_requests.manage',
      'sms.read',
      'sms_senders.manage',
      'support.read',
      'support.request',
      'support.erp.read',
      'catalog.read',
      'crm.read',
      'crm.manage',
      'reports.read',
      'audit.read',
      'settings.read',
    ]),
    BILLING_ADMIN: Object.freeze([
      'saas.read',
      'shops.read',
      'subscriptions.manage',
      'billing.read',
      'catalog.read',
      'catalog.manage',
      'invoices.manage',
      'payments.verify',
      'refunds.manage',
      'sms.read',
      'sms.ledger',
      'crm.read',
      'reports.read',
      'audit.read',
    ]),
    SUPPORT_AGENT: Object.freeze([
      'saas.read',
      'shops.read',
      'ops.read',
      'tickets.read',
      'tickets.manage',
      'services.read',
      'services.manage',
      'kb.read',
      'kb.manage',
      'support.read',
      'support.request',
      'support.erp.read',
      'crm.read',
      'crm.manage',
    ]),
    READ_ONLY_AUDITOR: Object.freeze([
      'saas.read',
      'shops.read',
      'billing.read',
      'catalog.read',
      'sms.read',
      'support.read',
      'ops.read',
      'tickets.read',
      'services.read',
      'kb.read',
      'crm.read',
      'reports.read',
      'audit.read',
      'settings.read',
    ]),
  });

export const PLATFORM_CHALLENGE_COOKIE = '__Host-shererp-platform-challenge' as const;
export const STAFF_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const STAFF_SESSION_MS = PLATFORM_ADMIN_TRUSTED_SESSION_MS;

const GOOGLE_ISSUER = 'https://accounts.google.com';
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const COMPACT_JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const HEX_40_RE = /^[0-9a-f]{40}$/i;
const HEX_64_RE = /^[0-9a-f]{64}$/i;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SUBJECT_RE = /^[A-Za-z0-9._-]{1,255}$/;
const EMAIL_RE = /^[a-z0-9][a-z0-9.+_-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const NOW_SQL = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const TEXT_ENCODER = new TextEncoder();

/**
 * Live SQL session fence for enrolled platform staff (parallel to `CURRENT_PLATFORM_ADMIN_FROM`).
 * Exposes `f.subject` so Control D1 audit and write statements share identical column bindings.
 */
export const CURRENT_PLATFORM_STAFF_FROM = `FROM platform_staff_sessions s
  JOIN (
    SELECT staff_id, COALESCE(google_subject, staff_id) AS subject, status, factor_version
    FROM platform_staff
  ) f
    ON f.staff_id = s.staff_id
   AND f.status = 'ACTIVE'
   AND f.factor_version = s.factor_version
  JOIN platform_staff_assignments a
    ON a.staff_id = f.staff_id
   AND a.status = 'ACTIVE'
  WHERE s.token_hash = ?
    AND s.issued_at_ms <= ${NOW_SQL}
    AND s.expires_at_ms > ${NOW_SQL}
    AND s.revoked_at_ms IS NULL`;

export async function revokePlatformStaffSessionByToken(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<boolean> {
  if (!db || typeof db.prepare !== 'function') return false;
  const tokenHash = await hashOpaqueSessionToken(sessionToken);
  if (!tokenHash) return false;
  try {
    const res = await db
      .prepare(`
        UPDATE platform_staff_sessions
        SET revoked_at_ms = ${NOW_SQL}
        WHERE token_hash = ? AND revoked_at_ms IS NULL
      `)
      .bind(tokenHash)
      .run();
    return res.success === true && Number(res.meta?.changes || 0) > 0;
  } catch {
    return false;
  }
}

export function isValidRoleCode(value: unknown): value is PlatformStaffRoleCode {
  return typeof value === 'string' && ROLE_SET.has(value);
}

export function normalizeStaffEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length < 5 || trimmed.length > 254) return null;
  if (!EMAIL_RE.test(trimmed)) return null;
  return trimmed;
}

export function hasPlatformPermission(
  principal: PlatformAdminPrincipal | null | undefined,
  requiredPermission: string,
): boolean {
  if (!principal) return false;
  if (principal.isRootSuperAdmin || principal.role === 'SUPER_ADMIN') return true;
  if (principal.permissions.includes('*')) return true;
  return principal.permissions.includes(requiredPermission);
}

export function createOpaqueStaffInviteToken(): string {
  return createOpaqueSessionToken();
}

export function generateStaffTotpSecretHex(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < hex.length; i += 2) {
    out[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function base64UrlToBytes(encoded: string): Uint8Array | null {
  if (typeof encoded !== 'string' || !/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    const padded = encoded.replaceAll('-', '+').replaceAll('_', '/') +
      '='.repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function hexToBase32(hex: string): string {
  if (!HEX_40_RE.test(hex)) {
    throw new Error('Expected 40-char hex TOTP secret');
  }
  const bytes = hexToBytes(hex.toLowerCase());
  let bits = '';
  for (const byte of bytes) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let out = '';
  for (let i = 0; i < bits.length; i += 5) {
    const chunk = bits.slice(i, i + 5).padEnd(5, '0');
    out += BASE32_ALPHABET[Number.parseInt(chunk, 2)];
  }
  return out;
}

export function buildTotpOtpauthUri({
  secretHex,
  email,
  issuer = 'HisabIQ Admin',
}: {
  readonly secretHex: string;
  readonly email: string;
  readonly issuer?: string;
}): string {
  const secret = hexToBase32(secretHex);
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function parseStaffKekConfig(env: TeamTotpEnvView | null | undefined): ParsedStaffKekConfig | null {
  if (!env) return null;
  const kekHex = typeof env.PLATFORM_STAFF_TOTP_KEK === 'string' ? env.PLATFORM_STAFF_TOTP_KEK.trim() : '';
  if (!HEX_64_RE.test(kekHex)) return null;
  const rawVer = env.PLATFORM_STAFF_TOTP_KEK_VERSION;
  const parsedVer = typeof rawVer === 'number'
    ? rawVer
    : typeof rawVer === 'string' && /^[1-9][0-9]*$/.test(rawVer.trim())
      ? Number.parseInt(rawVer.trim(), 10)
      : 1;
  if (!Number.isSafeInteger(parsedVer) || parsedVer < 1) return null;
  const prevRaw = typeof env.PLATFORM_STAFF_TOTP_KEK_PREV === 'string' ? env.PLATFORM_STAFF_TOTP_KEK_PREV.trim() : '';
  const prevKekHex = HEX_64_RE.test(prevRaw) ? prevRaw.toLowerCase() : null;
  return {
    kekHex: kekHex.toLowerCase(),
    kekVersion: parsedVer,
    prevKekHex,
  };
}

function buildTotpAad(staffId: string, factorVersion: number, kekVersion: number): Uint8Array {
  const encoded = TEXT_ENCODER.encode(`${staffId}:${factorVersion}:${kekVersion}`);
  const out = new Uint8Array(new ArrayBuffer(encoded.byteLength));
  out.set(encoded);
  return out;
}

export async function encryptStaffTotpSecret({
  secretHex,
  staffId,
  factorVersion,
  kekHex,
  kekVersion,
}: {
  readonly secretHex: string;
  readonly staffId: string;
  readonly factorVersion: number;
  readonly kekHex: string;
  readonly kekVersion: number;
}): Promise<EncryptedStaffTotp> {
  if (!HEX_40_RE.test(secretHex)) throw new Error('Invalid TOTP secret hex');
  if (typeof staffId !== 'string' || staffId.length !== 36) throw new Error('Invalid staffId');
  if (!Number.isSafeInteger(factorVersion) || factorVersion < 1) throw new Error('Invalid factorVersion');
  if (!HEX_64_RE.test(kekHex)) throw new Error('Invalid 256-bit KEK hex');
  if (!Number.isSafeInteger(kekVersion) || kekVersion < 1) throw new Error('Invalid kekVersion');

  const key = await crypto.subtle.importKey(
    'raw',
    hexToBytes(kekHex.toLowerCase()),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(iv);
  const aad = buildTotpAad(staffId, factorVersion, kekVersion);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    key,
    hexToBytes(secretHex.toLowerCase()),
  );
  return {
    ciphertext: bytesToBase64Url(new Uint8Array(encrypted)),
    iv: bytesToBase64Url(iv),
    kekVersion,
  };
}

export async function decryptStaffTotpSecret({
  ciphertext,
  iv,
  staffId,
  factorVersion,
  kekVersion,
  kekHex,
  currentKekVersion,
  prevKekHex,
}: {
  readonly ciphertext: string;
  readonly iv: string;
  readonly staffId: string;
  readonly factorVersion: number;
  readonly kekVersion: number;
  readonly kekHex: string;
  readonly currentKekVersion: number;
  readonly prevKekHex?: string | null;
}): Promise<string | null> {
  if (typeof staffId !== 'string' || staffId.length !== 36) return null;
  if (!Number.isSafeInteger(factorVersion) || factorVersion < 1) return null;
  if (!Number.isSafeInteger(kekVersion) || kekVersion < 1) return null;
  if (!Number.isSafeInteger(currentKekVersion) || currentKekVersion < 1) return null;
  if (!HEX_64_RE.test(kekHex)) return null;

  const cipherBytes = base64UrlToBytes(ciphertext);
  const ivBytes = base64UrlToBytes(iv);
  if (!cipherBytes || !ivBytes || ivBytes.byteLength !== 12) return null;

  const activeVersion = currentKekVersion;
  let candidateKek: string | null = null;
  if (kekVersion === activeVersion) {
    candidateKek = kekHex.toLowerCase();
  } else if (
    typeof prevKekHex === 'string' &&
    HEX_64_RE.test(prevKekHex) &&
    kekVersion === activeVersion - 1
  ) {
    candidateKek = prevKekHex.toLowerCase();
  }
  if (!candidateKek) return null;

  try {
    const key = await crypto.subtle.importKey(
      'raw',
      hexToBytes(candidateKek),
      { name: 'AES-GCM' },
      false,
      ['decrypt'],
    );
    const aad = buildTotpAad(staffId, factorVersion, kekVersion);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes, additionalData: aad, tagLength: 128 },
      key,
      cipherBytes,
    );
    const hex = bytesToHex(new Uint8Array(plaintext));
    return HEX_40_RE.test(hex) ? hex : null;
  } catch {
    return null;
  }
}

export async function verifyMatchingTotpStep({
  secretHex,
  code,
  step,
}: {
  readonly secretHex: string;
  readonly code: string;
  readonly step: number;
}): Promise<number | null> {
  if (!HEX_40_RE.test(secretHex) || !/^[0-9]{6}$/.test(code)) return null;
  return matchingStep(secretHex.toLowerCase(), code, step);
}

function decodeJwtJsonPart(part: string): Record<string, unknown> | null {
  const bytes = base64UrlToBytes(part);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Verifies a Google ID token for Control Center staff (accepts both `@gmail.com`
 * and verified Google Workspace custom domains).
 */
export async function verifyStaffGoogleIdToken({
  token,
  clientId,
  expectedNonce,
}: {
  readonly token: unknown;
  readonly clientId: unknown;
  readonly expectedNonce: unknown;
}): Promise<StaffGoogleIdentity | null> {
  if (
    typeof token !== 'string' ||
    token.length > 8192 ||
    !COMPACT_JWT_RE.test(token) ||
    typeof clientId !== 'string' ||
    !clientId.trim() ||
    typeof expectedNonce !== 'string' ||
    expectedNonce.length < 16
  ) {
    return null;
  }

  const parts = token.split('.');
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = decodeJwtJsonPart(headerB64);
  const claims = decodeJwtJsonPart(payloadB64);
  if (!header || !claims) return null;
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (claims.iss !== GOOGLE_ISSUER) return null;
  if (claims.aud !== clientId) return null;
  if (claims.nonce !== expectedNonce) return null;
  if (claims.email_verified !== true) return null;
  if (typeof claims.sub !== 'string' || !SUBJECT_RE.test(claims.sub)) return null;
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= nowSec - 60) {
    return null;
  }
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat) || claims.iat > nowSec + 60) {
    return null;
  }
  if (
    claims.nbf !== undefined &&
    (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > nowSec + 60)
  ) {
    return null;
  }

  const email = normalizeStaffEmail(claims.email);
  if (!email) return null;

  let jwks: GoogleJwksResponse | null = null;
  try {
    const res = await fetch(GOOGLE_CERTS_URL, { redirect: 'manual' });
    if (!res.ok) return null;
    jwks = (await res.json()) as GoogleJwksResponse;
  } catch {
    return null;
  }
  const jwk = jwks?.keys?.find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!jwk || typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return null;

  const sigBytes = base64UrlToBytes(signatureB64);
  if (!sigBytes) return null;
  const signingInput = TEXT_ENCODER.encode(`${headerB64}.${payloadB64}`);
  const dataBuf = new Uint8Array(new ArrayBuffer(signingInput.byteLength));
  dataBuf.set(signingInput);

  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      jwk as JsonWebKey,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      sigBytes,
      dataBuf,
    );
    if (!valid) return null;
  } catch {
    return null;
  }

  return {
    issuer: GOOGLE_ISSUER,
    subject: claims.sub,
    email,
  };
}

/**
 * Unified Control Center principal resolver.
 * 1. Checks root `platform_admin_sessions` first (always active for break-glass recovery).
 * 2. Only when `staffAuthEnabled === true`, checks `platform_staff_sessions` joined with
 *    `platform_staff.status = 'ACTIVE'`, matching `factor_version`, and active role assignment.
 */
export async function resolvePlatformAdminPrincipal(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  staffAuthEnabled: boolean,
): Promise<PlatformAdminPrincipal | null> {
  if (!db || typeof db.prepare !== 'function') return null;
  const tokenHash = await hashOpaqueSessionToken(sessionToken);
  if (!tokenHash) return null;

  const root = await db
    .prepare(`SELECT f.subject, s.factor_version ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(tokenHash)
    .first<RootSessionRow>();
  if (root && typeof root.subject === 'string' && root.subject.length > 0) {
    return {
      actorType: 'ADMIN',
      principalId: root.subject,
      subject: root.subject,
      email: null,
      displayName: 'Root Super Admin',
      role: 'SUPER_ADMIN',
      isRootSuperAdmin: true,
      permissions: PLATFORM_ROLE_PERMISSIONS.SUPER_ADMIN,
      sessionHash: tokenHash,
      factorVersion: Number(root.factor_version) || 1,
    };
  }

  if (!staffAuthEnabled) return null;

  try {
    const staff = await db
      .prepare(`
        SELECT st.staff_id, st.email, st.display_name, st.google_subject, a.role_code, st.factor_version
        FROM platform_staff_sessions s
        JOIN platform_staff st
          ON st.staff_id = s.staff_id
         AND st.status = 'ACTIVE'
         AND st.factor_version = s.factor_version
        JOIN platform_staff_assignments a
          ON a.staff_id = st.staff_id
         AND a.status = 'ACTIVE'
        WHERE s.token_hash = ?
          AND s.issued_at_ms <= ${NOW_SQL}
          AND s.expires_at_ms > ${NOW_SQL}
          AND s.revoked_at_ms IS NULL
        LIMIT 1
      `)
      .bind(tokenHash)
      .first<StaffSessionRow>();

    if (!staff || !isValidRoleCode(staff.role_code)) return null;
    return {
      actorType: 'ADMIN',
      principalId: staff.staff_id,
      subject: staff.google_subject || staff.staff_id,
      email: staff.email,
      displayName: staff.display_name,
      role: staff.role_code,
      isRootSuperAdmin: false,
      permissions: PLATFORM_ROLE_PERMISSIONS[staff.role_code],
      sessionHash: tokenHash,
      factorVersion: Number(staff.factor_version) || 1,
    };
  } catch {
    return null;
  }
}
