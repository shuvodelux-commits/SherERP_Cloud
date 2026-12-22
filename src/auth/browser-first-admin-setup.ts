/**
 * Browser-first Super Admin setup, AES-GCM factor encryption, and TOTP
 * completion flow (M13-W10a TypeScript).
 */
import type { OwnerWorkerEnv } from '../types/worker-env.js';
import { normalizeGoogleGmail, verifyGoogleLoginIdToken } from './google-id-token.ts';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from './session-token.ts';
import { matchingStep } from './platform-superadmin-session.ts';
import { commitFirstAdminEnrollment } from './browser-first-admin-enrollment.ts';

export interface BeginBrowserSetupOptions {
  readonly email?: unknown;
  readonly setupCode?: unknown;
  readonly previousToken?: unknown;
}

export interface BrowserSetupChallenge {
  readonly token: string;
  readonly nonce: string;
}

export interface VerifiedBrowserSetupFactor {
  readonly manualKey: string;
  readonly email: string;
}

export interface BrowserAdminFactorRecord {
  readonly secret: string;
  readonly factorVersion: number;
}

export interface GeneratedEncryptedBrowserAdminFactor {
  readonly manualKey: string;
  readonly encryptedSecret: string;
}

interface PendingSetupRow {
  readonly nonce: string;
  readonly email: string;
}

interface FinishSetupRow {
  readonly subject: string;
  readonly nonce: string;
  readonly encrypted_secret: string;
  readonly step: number;
}

interface StoredFactorRow {
  readonly encrypted_secret: string;
  readonly factor_version: number;
}

interface D1BatchRunResult {
  readonly meta?: { readonly changes?: number };
}

const NOW = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const ACTIVE = `token_hash=? AND expires_at_ms>${NOW}
  AND NOT EXISTS(SELECT 1 FROM platform_first_superadmin)`;
const HEX_KEY = /^[0-9a-f]{64}$/;

const bytes = (hexValue: string): Uint8Array =>
  Uint8Array.from(hexValue.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const hex = (raw: Uint8Array): string =>
  Array.from(raw, (byte) => byte.toString(16).padStart(2, '0')).join('');
const encode = (raw: Uint8Array): string => btoa(String.fromCharCode(...raw));
const decode = (value: string): Uint8Array =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const aad = new TextEncoder().encode('shererp:platform:first-factor:v1');
const key = (value: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', bytes(value), 'AES-GCM', false, ['encrypt', 'decrypt']);

export function browserSetupConfigured(
  env: Partial<OwnerWorkerEnv> | null | undefined,
): boolean {
  if (!env) return false;
  return (
    HEX_KEY.test(env.PLATFORM_BOOTSTRAP_CODE ?? '') &&
    HEX_KEY.test(env.PLATFORM_FACTOR_ENCRYPTION_KEY ?? '') &&
    env.PLATFORM_BOOTSTRAP_CODE !== env.PLATFORM_FACTOR_ENCRYPTION_KEY
  );
}

export async function beginBrowserSetup(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  { email, setupCode, previousToken }: BeginBrowserSetupOptions,
): Promise<BrowserSetupChallenge | null> {
  const normalized = normalizeGoogleGmail(email);
  if (
    !env ||
    !browserSetupConfigured(env) ||
    !normalized ||
    typeof setupCode !== 'string' ||
    !HEX_KEY.test(setupCode)
  ) {
    return null;
  }
  const bootstrapCode = env.PLATFORM_BOOTSTRAP_CODE;
  const db = env.CONTROL_DB;
  if (
    typeof bootstrapCode !== 'string' ||
    !db ||
    typeof db.prepare !== 'function' ||
    typeof db.batch !== 'function'
  ) {
    return null;
  }
  const allowed = await crypto.subtle.importKey(
    'raw',
    bytes(bootstrapCode),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
  const supplied = await crypto.subtle.importKey(
    'raw',
    bytes(setupCode),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  if (
    !(await crypto.subtle.verify(
      'HMAC',
      allowed,
      await crypto.subtle.sign('HMAC', supplied, aad),
      aad,
    ))
  ) {
    return null;
  }
  const token = createOpaqueSessionToken();
  const hash = await hashOpaqueSessionToken(token);
  const nonce = encode(crypto.getRandomValues(new Uint8Array(32)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  const previousHash = await hashOpaqueSessionToken(previousToken);
  const [, result] = await db.batch<D1BatchRunResult>([
    db
      .prepare(`DELETE FROM platform_browser_setup WHERE expires_at_ms<=${NOW} OR token_hash=?`)
      .bind(previousHash),
    db
      .prepare(`INSERT INTO platform_browser_setup (token_hash,nonce,email,expires_at_ms)
      SELECT ?,?,?,${NOW}+600000 WHERE NOT EXISTS(SELECT 1 FROM platform_first_superadmin)
      AND (SELECT count(*) FROM platform_browser_setup)<8`)
      .bind(hash, nonce, normalized),
  ]);
  return result?.meta?.changes === 1 ? { token, nonce } : null;
}

function base32(raw: Uint8Array): string {
  let buffer = 0;
  let bits = 0;
  let result = '';
  for (const byte of raw) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[(buffer >>> bits) & 31];
    }
  }
  return result;
}

export async function verifyBrowserSetupGoogle(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  token: unknown,
  credential: unknown,
): Promise<VerifiedBrowserSetupFactor | null> {
  const hash = await hashOpaqueSessionToken(token);
  if (!hash || !env || !browserSetupConfigured(env)) return null;
  const db = env.CONTROL_DB;
  const factorKey = env.PLATFORM_FACTOR_ENCRYPTION_KEY;
  if (!db || typeof db.prepare !== 'function' || typeof factorKey !== 'string') return null;
  const pending = await db
    .prepare(`SELECT nonce,email FROM platform_browser_setup
    WHERE ${ACTIVE} AND subject IS NULL`)
    .bind(hash)
    .first<PendingSetupRow>();
  if (!pending) return null;
  const identity = await verifyGoogleLoginIdToken({
    token: credential,
    clientId: env.PLATFORM_CLIENT_ID,
    expectedNonce: pending.nonce,
    requireGmail: true,
  });
  if (identity?.email !== pending.email) return null;
  const secret = crypto.getRandomValues(new Uint8Array(20));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    await key(factorKey),
    secret,
  );
  const ciphertext = encode(iv) + '.' + encode(new Uint8Array(encrypted));
  const result = await db
    .prepare(`UPDATE platform_browser_setup SET subject=?,encrypted_secret=?
    WHERE ${ACTIVE} AND subject IS NULL`)
    .bind(identity.subject, ciphertext, hash)
    .run();
  return result.meta?.changes === 1 ? { manualKey: base32(secret), email: pending.email } : null;
}

async function decryptFactor(factorKey: string, ciphertext: string): Promise<string> {
  const [iv, data] = ciphertext.split('.');
  const raw = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(iv ?? ''), additionalData: aad },
    await key(factorKey),
    decode(data ?? ''),
  );
  return hex(new Uint8Array(raw));
}

export async function finishBrowserSetup(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  token: unknown,
  code: unknown,
): Promise<string | false | null> {
  const hash = await hashOpaqueSessionToken(token);
  if (
    !hash ||
    !env ||
    !browserSetupConfigured(env) ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  ) {
    return false;
  }
  const db = env.CONTROL_DB;
  const factorKey = env.PLATFORM_FACTOR_ENCRYPTION_KEY;
  if (!db || typeof db.prepare !== 'function' || typeof factorKey !== 'string') return false;
  const row = await db
    .prepare(`UPDATE platform_browser_setup SET attempts=attempts+1
    WHERE ${ACTIVE} AND attempts<5 AND subject IS NOT NULL
    RETURNING subject,nonce,encrypted_secret,CAST(${NOW}/30000 AS INTEGER) AS step`)
    .bind(hash)
    .first<FinishSetupRow>();
  if (!row) return false;
  const secret = await decryptFactor(factorKey, row.encrypted_secret);
  const otpStep = await matchingStep(secret, code, row.step);
  if (otpStep === null) return false;
  const sessionToken = createOpaqueSessionToken();
  const enrolled = await commitFirstAdminEnrollment(db, {
    subject: row.subject,
    enrollmentHash: hash,
    nonce: row.nonce,
    encryptedSecret: row.encrypted_secret,
    requirePending: true,
    otpStep,
    sessionHash: await hashOpaqueSessionToken(sessionToken),
  });
  return enrolled ? sessionToken : null;
}

export async function readBrowserAdminFactorRecord(
  env: Partial<OwnerWorkerEnv> | null | undefined,
): Promise<BrowserAdminFactorRecord | null> {
  const factorKey = env?.PLATFORM_FACTOR_ENCRYPTION_KEY;
  const db = env?.CONTROL_DB;
  if (
    typeof factorKey !== 'string' ||
    !HEX_KEY.test(factorKey) ||
    !db ||
    typeof db.prepare !== 'function'
  ) {
    return null;
  }
  const row = await db
    .prepare(`SELECT encrypted_secret,factor_version FROM platform_browser_first_factor
    JOIN platform_admin_auth USING(singleton) WHERE enabled=1`)
    .first<StoredFactorRow>();
  return row
    ? {
        secret: await decryptFactor(factorKey, row.encrypted_secret),
        factorVersion: row.factor_version,
      }
    : null;
}

export async function readBrowserAdminFactor(
  env: Partial<OwnerWorkerEnv> | null | undefined,
): Promise<string | null> {
  return (await readBrowserAdminFactorRecord(env))?.secret ?? null;
}

/** New factor is never stored in plaintext; only an AES-GCM encrypted copy is persisted. */
export async function generateEncryptedBrowserAdminFactor(
  env: Partial<OwnerWorkerEnv> | null | undefined,
): Promise<GeneratedEncryptedBrowserAdminFactor | null> {
  const factorKey = env?.PLATFORM_FACTOR_ENCRYPTION_KEY;
  if (typeof factorKey !== 'string' || !HEX_KEY.test(factorKey)) return null;
  const secret = crypto.getRandomValues(new Uint8Array(20));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    await key(factorKey),
    secret,
  );
  return {
    manualKey: base32(secret),
    encryptedSecret: encode(iv) + '.' + encode(new Uint8Array(encrypted)),
  };
}

export async function decryptBrowserAdminFactor(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  encryptedSecret: unknown,
): Promise<string | null> {
  const factorKey = env?.PLATFORM_FACTOR_ENCRYPTION_KEY;
  if (
    typeof factorKey !== 'string' ||
    !HEX_KEY.test(factorKey) ||
    typeof encryptedSecret !== 'string'
  ) {
    return null;
  }
  return decryptFactor(factorKey, encryptedSecret);
}
