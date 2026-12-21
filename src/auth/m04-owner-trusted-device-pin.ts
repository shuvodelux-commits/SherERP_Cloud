/**
 * M04/M03 Phase 3: Device-Bound Quick Login (Trusted Device + Mobile + 6-Digit PIN)
 * (M13-W8 TypeScript).
 *
 * Cloudflare Workers Free ($0) CPU safety:
 * - Uses native WebCrypto PBKDF2-SHA256 at 100,000 iterations (`QUICK_PIN_PBKDF2_ITERATIONS`).
 *   Cloudflare Workers executes WebCrypto PBKDF2 natively outside the 10ms JS CPU ceiling
 *   up to 100,000 iterations.
 *
 * Security invariants:
 * - Quick login ALWAYS requires a registered, unexpired, non-revoked Trusted Device token
 *   (`__Host-shererp-trusted-device`) + canonical Bangladeshi mobile + 6-digit PIN.
 * - Stolen PIN alone never authenticates on an unregistered phone/browser.
 * - Rejects trivial/weak PINs (000000..999999, 123456, 654321, 012345, etc.).
 * - Enforces atomic 5-attempt / 15-minute lockout in Control D1.
 * - Verifies `security_epoch` and `platform_shop_owner_access.enabled = 1` so Admin
 *   freeze or Owner recovery instantly kills all existing trusted devices and PINs.
 */
import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';
import { createOpaqueSessionToken, hashOpaqueSessionToken } from './session-token.ts';
import { canonicalStaffLoginPhone } from './m04-shop-staff-session-scope.ts';

export const QUICK_PIN_PBKDF2_ITERATIONS = 100_000;
export const TRUSTED_DEVICE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const QUICK_PIN_LOCK_MS = 15 * 60 * 1000; // 15 minutes
export const QUICK_PIN_MAX_FAILURES = 5;

export interface RegisterQuickPinOptions {
  readonly shopId?: unknown;
  readonly ownerSubject?: unknown;
  readonly mobile?: unknown;
  readonly pin?: unknown;
  readonly deviceLabel?: unknown;
  readonly nowMs?: number;
}

export interface RegisterQuickPinResult {
  readonly status: 'unavailable' | 'invalid' | 'denied' | 'conflict' | 'registered';
  readonly message?: string;
  readonly shopId?: string;
  readonly deviceId?: string;
  readonly deviceLabel?: string;
  readonly mobileKey?: string;
  readonly securityEpoch?: number;
  readonly expiresAtMs?: number;
  readonly deviceToken?: string;
}

export interface QuickLoginOptions {
  readonly mobile?: unknown;
  readonly pin?: unknown;
  readonly deviceToken?: unknown;
  readonly nowMs?: number;
}

export interface QuickLoginResult {
  readonly authenticated: boolean;
  readonly frozen?: boolean;
  readonly locked?: boolean;
  readonly lockedUntilMs?: number;
  readonly shopId?: string;
  readonly deviceId?: string;
  readonly ownerSubject?: string;
  readonly mobileKey?: string;
  readonly securityEpoch?: number;
  readonly deviceExpiresAtMs?: number;
  readonly sessionToken?: string | null;
}

export interface TrustedDeviceListResult {
  readonly status: 'invalid' | 'ok';
  readonly devices: readonly Record<string, unknown>[];
}

export interface QuickPinStatusResult {
  readonly status: 'invalid' | 'ok';
  readonly configured: boolean;
  readonly mobileKey: string | null;
  readonly updatedAtMs: number | null;
  readonly lockedUntilMs: number;
}

export interface QuickPinDisableResult {
  readonly status: 'invalid' | 'disabled';
  readonly shopId?: string;
}

export interface TrustedDeviceRevokeResult {
  readonly status: 'invalid' | 'revoked' | 'not-found';
  readonly deviceId?: string;
}

interface SecurityEpochRow {
  readonly epoch?: number | string | null;
}

interface ShopAccessRow {
  readonly enabled?: number;
}

interface QuickLoginJoinedRow {
  readonly device_id: string;
  readonly shop_id: string;
  readonly owner_subject: string;
  readonly device_epoch: number;
  readonly device_status: string;
  readonly device_expires_at_ms: number;
  readonly mobile_key: string;
  readonly pin_hash: string;
  readonly pin_epoch: number;
  readonly failed_attempts: number;
  readonly locked_until_ms: number;
  readonly pin_status: string;
  readonly access_enabled: number | null;
}

interface QuickPinStatusRow {
  readonly mobileKey?: string | null;
  readonly status?: string;
  readonly updatedAtMs?: number | string | null;
  readonly lockedUntilMs?: number | string | null;
}

interface DeviceIdRow {
  readonly device_id?: string;
}

const PIN_RE = /^[0-9]{6}$/;
const PBKDF2_PIN_RE = /^pbkdf2\$(100000)\$((?:[0-9a-f]{48}))\$((?:[0-9a-f]{64}))$/;
const TOKEN_RE = /^[0-9a-f]{64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LABEL_RE = /^[^\u0000-\u001f\u007f]{1,120}$/u;

const WEAK_PINS = new Set([
  '000000', '111111', '222222', '333333', '444444',
  '555555', '666666', '777777', '888888', '999999',
  '123456', '654321', '012345', '543210', '123123',
  '112233', '121212', '789456', '654987', '000001',
]);

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function hexToBytes(value: string): Uint8Array {
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(value.slice(2 * i, 2 * i + 2), 16);
  }
  return out;
}

function fixedEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isAcceptableQuickPin(pin: unknown): pin is string {
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) return false;
  return !WEAK_PINS.has(pin);
}

async function derivePinPbkdf2Hex(pin: string, saltBytes: Uint8Array): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations: QUICK_PIN_PBKDF2_ITERATIONS,
    },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}

/** Hashes a 6-digit PIN using native WebCrypto PBKDF2-SHA256 (100,000 iterations). */
export async function hashOwnerQuickPin(pin: unknown): Promise<string | null> {
  if (!isAcceptableQuickPin(pin)) return null;
  const saltBytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const derivedHex = await derivePinPbkdf2Hex(pin, saltBytes);
  return `pbkdf2$${QUICK_PIN_PBKDF2_ITERATIONS}$${hex(saltBytes)}$${derivedHex}`;
}

/** Verifies a 6-digit PIN against a stored 100k WebCrypto PBKDF2-SHA256 hash. */
export async function verifyOwnerQuickPin(pin: unknown, storedHash: unknown): Promise<boolean> {
  if (typeof pin !== 'string' || !PIN_RE.test(pin) || typeof storedHash !== 'string') {
    return false;
  }
  const match = PBKDF2_PIN_RE.exec(storedHash);
  if (!match) return false;
  const actualHex = await derivePinPbkdf2Hex(pin, hexToBytes(match[2]));
  return fixedEqual(actualHex, match[3]);
}

async function currentShopSecurityEpoch(controlDb: D1DatabaseLike, shopId: string): Promise<number> {
  const row = await controlDb
    .prepare(`
      SELECT COALESCE(MAX(security_epoch), 1) AS epoch
      FROM platform_owner_identities
      WHERE shop_id = ? AND status = 'Active'
    `)
    .bind(shopId)
    .first<SecurityEpochRow>()
    .catch(() => null);
  const epoch = Number(row?.epoch ?? 1);
  return Number.isSafeInteger(epoch) && epoch >= 1 ? epoch : 1;
}

/**
 * Owner-authenticated setup: sets/rotates the shop's 6-digit Quick Login PIN and
 * registers the current browser/phone as a 30-day Trusted Device bound to the
 * shop's current `security_epoch`.
 */
export async function registerOwnerQuickPinAndDevice(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId, ownerSubject, mobile, pin, deviceLabel = 'Trusted Device', nowMs = Date.now() }: RegisterQuickPinOptions = {},
): Promise<RegisterQuickPinResult> {
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  const phoneKey = canonicalStaffLoginPhone(mobile);
  const cleanLabel = typeof deviceLabel === 'string' ? deviceLabel.trim() : '';
  if (
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    typeof ownerSubject !== 'string' ||
    !ownerSubject.trim() ||
    !phoneKey ||
    !LABEL_RE.test(cleanLabel) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid', message: 'Valid shopId, ownerSubject, BD mobile, and deviceLabel are required.' };
  }
  if (!isAcceptableQuickPin(pin)) {
    return { status: 'invalid', message: 'Choose a 6-digit PIN that is not repetitive or sequential (e.g. avoid 123456).' };
  }

  // Ensure shop is not frozen
  const access = await controlDb
    .prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<ShopAccessRow>()
    .catch(() => null);
  if (access && access.enabled !== 1) {
    return { status: 'denied', message: 'Shop access is currently frozen.' };
  }

  const epoch = await currentShopSecurityEpoch(controlDb, shopId);
  const pinHash = await hashOwnerQuickPin(pin);
  if (!pinHash) return { status: 'invalid', message: 'Invalid 6-digit PIN.' };

  const deviceId = crypto.randomUUID();
  const deviceToken = createOpaqueSessionToken();
  const deviceTokenHash = await hashOpaqueSessionToken(deviceToken);
  const expiresAtMs = nowMs + TRUSTED_DEVICE_LIFETIME_MS;

  const [pinRes, devRes] = await controlDb.batch<D1QueryResultLike>([
    controlDb
      .prepare(`
        INSERT INTO platform_owner_quick_pins(
          shop_id, mobile_key, pin_hash, security_epoch, failed_attempts, locked_until_ms, status, updated_at_ms
        )
        VALUES (?, ?, ?, ?, 0, 0, 'Active', ?)
        ON CONFLICT(shop_id) DO UPDATE SET
          mobile_key = excluded.mobile_key,
          pin_hash = excluded.pin_hash,
          security_epoch = excluded.security_epoch,
          failed_attempts = 0,
          locked_until_ms = 0,
          status = 'Active',
          updated_at_ms = excluded.updated_at_ms
        RETURNING shop_id
      `)
      .bind(shopId, phoneKey, pinHash, epoch, nowMs),
    controlDb
      .prepare(`
        INSERT INTO platform_shop_trusted_devices(
          device_id, shop_id, owner_subject, device_label, device_token_hash,
          security_epoch, status, created_at_ms, last_seen_at_ms, expires_at_ms
        )
        VALUES (?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?)
        RETURNING device_id
      `)
      .bind(deviceId, shopId, ownerSubject.trim(), cleanLabel, deviceTokenHash, epoch, nowMs, nowMs, expiresAtMs),
  ]);

  if (pinRes?.results?.length !== 1 || devRes?.results?.length !== 1) {
    return { status: 'conflict', message: 'Could not register trusted device and quick PIN.' };
  }

  return {
    status: 'registered',
    shopId,
    deviceId,
    deviceLabel: cleanLabel,
    mobileKey: phoneKey,
    securityEpoch: epoch,
    expiresAtMs,
    deviceToken,
  };
}

/**
 * Authenticates an Owner via Trusted Device cookie + canonical BD mobile + 6-digit PIN.
 * Enforces device trust, non-frozen access, matching security_epoch, and 5-attempt lockout.
 */
export async function quickLoginOwnerWithPinAndDevice(
  controlDb: D1DatabaseLike | null | undefined,
  { mobile, pin, deviceToken, nowMs = Date.now() }: QuickLoginOptions = {},
): Promise<QuickLoginResult> {
  const deny = (extra: Partial<QuickLoginResult> = {}): QuickLoginResult => ({ authenticated: false, ...extra });
  if (
    typeof controlDb?.prepare !== 'function' ||
    typeof controlDb?.batch !== 'function' ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return deny();
  }
  const phoneKey = canonicalStaffLoginPhone(mobile);
  if (
    !phoneKey ||
    typeof pin !== 'string' ||
    !PIN_RE.test(pin) ||
    typeof deviceToken !== 'string' ||
    !TOKEN_RE.test(deviceToken)
  ) {
    return deny();
  }

  const deviceTokenHash = await hashOpaqueSessionToken(deviceToken);
  if (!deviceTokenHash) return deny();

  const row = await controlDb
    .prepare(`
      SELECT
        d.device_id, d.shop_id, d.owner_subject, d.security_epoch AS device_epoch,
        d.status AS device_status, d.expires_at_ms AS device_expires_at_ms,
        p.mobile_key, p.pin_hash, p.security_epoch AS pin_epoch,
        p.failed_attempts, p.locked_until_ms, p.status AS pin_status,
        a.enabled AS access_enabled
      FROM platform_shop_trusted_devices d
      JOIN platform_owner_quick_pins p ON p.shop_id = d.shop_id
      LEFT JOIN platform_shop_owner_access a ON a.shop_id = d.shop_id
      WHERE d.device_token_hash = ?
      LIMIT 1
    `)
    .bind(deviceTokenHash)
    .first<QuickLoginJoinedRow>();

  if (!row) return deny();
  if (row.device_status !== 'Active' || row.device_expires_at_ms <= nowMs) return deny();
  if (row.pin_status !== 'Active') return deny();
  if (row.access_enabled !== 1) return deny({ frozen: row.access_enabled === 0 });

  // Verify live security_epoch against active identities so recovery/freeze immediately invalidates
  const liveEpoch = await currentShopSecurityEpoch(controlDb, row.shop_id);
  if (row.device_epoch !== liveEpoch || row.pin_epoch !== liveEpoch) {
    return deny();
  }

  // Enforce lockout window
  if (row.locked_until_ms > nowMs) {
    return deny({ locked: true, lockedUntilMs: row.locked_until_ms });
  }

  const mobileMatches = row.mobile_key === phoneKey;
  const pinMatches = mobileMatches && (await verifyOwnerQuickPin(pin, row.pin_hash));

  if (!pinMatches) {
    const baseFailures = row.locked_until_ms > 0 && row.locked_until_ms <= nowMs ? 0 : row.failed_attempts;
    const nextFailures = Math.min(baseFailures + 1, QUICK_PIN_MAX_FAILURES);
    const nextLock = nextFailures >= QUICK_PIN_MAX_FAILURES ? nowMs + QUICK_PIN_LOCK_MS : 0;
    await controlDb
      .prepare(`
        UPDATE platform_owner_quick_pins
        SET failed_attempts = ?, locked_until_ms = ?, updated_at_ms = ?
        WHERE shop_id = ? AND status = 'Active'
      `)
      .bind(nextFailures, nextLock, nowMs, row.shop_id)
      .run();
    return deny(nextLock > 0 ? { locked: true, lockedUntilMs: nextLock } : {});
  }

  // Success: reset failure counter, roll trusted-device activity timestamp
  const newDeviceExpiry = nowMs + TRUSTED_DEVICE_LIFETIME_MS;
  await controlDb.batch([
    controlDb
      .prepare(`
        UPDATE platform_owner_quick_pins
        SET failed_attempts = 0, locked_until_ms = 0, updated_at_ms = ?
        WHERE shop_id = ? AND status = 'Active'
      `)
      .bind(nowMs, row.shop_id),
    controlDb
      .prepare(`
        UPDATE platform_shop_trusted_devices
        SET last_seen_at_ms = ?, expires_at_ms = ?
        WHERE device_id = ? AND status = 'Active'
      `)
      .bind(nowMs, newDeviceExpiry, row.device_id),
  ]);

  // If platform_shop_owner_access is active, also mint/rotate a real Control D1 Owner session
  let sessionToken: string | null = null;
  if (row.access_enabled === 1) {
    sessionToken = createOpaqueSessionToken();
    const sessionHash = await hashOpaqueSessionToken(sessionToken);
    await controlDb
      .prepare(`
        INSERT INTO platform_shop_owner_sessions(shop_id, token_hash, issued_at_ms)
        VALUES (?, ?, ?)
        ON CONFLICT(shop_id) DO UPDATE SET token_hash = excluded.token_hash, issued_at_ms = excluded.issued_at_ms
      `)
      .bind(row.shop_id, sessionHash, nowMs)
      .run();
  }

  return {
    authenticated: true,
    shopId: row.shop_id,
    deviceId: row.device_id,
    ownerSubject: row.owner_subject,
    mobileKey: row.mobile_key,
    securityEpoch: liveEpoch,
    deviceExpiresAtMs: newDeviceExpiry,
    sessionToken,
  };
}

/** Lists trusted devices for a shop (never returns token hashes). */
export async function listOwnerTrustedDevices(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId }: { readonly shopId?: unknown } = {},
): Promise<TrustedDeviceListResult> {
  if (typeof controlDb?.prepare !== 'function' || typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { status: 'invalid', devices: [] };
  }
  const res = await controlDb
    .prepare(`
      SELECT device_id AS deviceId, device_label AS deviceLabel, status,
             security_epoch AS securityEpoch, created_at_ms AS createdAtMs,
             last_seen_at_ms AS lastSeenAtMs, expires_at_ms AS expiresAtMs,
             revoked_at_ms AS revokedAtMs
      FROM platform_shop_trusted_devices
      WHERE shop_id = ?
      ORDER BY created_at_ms DESC
    `)
    .bind(shopId)
    .all();
  return { status: 'ok', devices: res?.results || [] };
}

/** Reads non-secret Quick-PIN configuration status for a shop (never returns pin_hash). */
export async function readOwnerQuickPinStatus(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId }: { readonly shopId?: unknown } = {},
): Promise<QuickPinStatusResult> {
  if (typeof controlDb?.prepare !== 'function' || typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { status: 'invalid', configured: false, mobileKey: null, updatedAtMs: null, lockedUntilMs: 0 };
  }
  const row = await controlDb
    .prepare(`
      SELECT mobile_key AS mobileKey, status, updated_at_ms AS updatedAtMs, locked_until_ms AS lockedUntilMs
      FROM platform_owner_quick_pins
      WHERE shop_id = ?
      LIMIT 1
    `)
    .bind(shopId)
    .first<QuickPinStatusRow>()
    .catch(() => null);
  const active = row?.status === 'Active';
  return {
    status: 'ok',
    configured: active,
    mobileKey: active && typeof row?.mobileKey === 'string' ? row.mobileKey : null,
    updatedAtMs: active && Number.isFinite(Number(row?.updatedAtMs)) ? Number(row?.updatedAtMs) : null,
    lockedUntilMs: active && Number.isFinite(Number(row?.lockedUntilMs)) ? Number(row?.lockedUntilMs) : 0,
  };
}

/** Disables Quick-PIN and revokes all active trusted devices for a shop. */
export async function disableOwnerQuickPin(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId, nowMs = Date.now() }: { readonly shopId?: unknown; readonly nowMs?: number } = {},
): Promise<QuickPinDisableResult> {
  if (
    typeof controlDb?.prepare !== 'function' ||
    typeof controlDb?.batch !== 'function' ||
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid' };
  }
  await controlDb.batch([
    controlDb
      .prepare(`
        UPDATE platform_owner_quick_pins
        SET status = 'Revoked', failed_attempts = 0, locked_until_ms = 0, updated_at_ms = ?
        WHERE shop_id = ? AND status = 'Active'
      `)
      .bind(nowMs, shopId),
    controlDb
      .prepare(`
        UPDATE platform_shop_trusted_devices
        SET status = 'Revoked', revoked_at_ms = ?
        WHERE shop_id = ? AND status = 'Active'
      `)
      .bind(nowMs, shopId),
  ]);
  return { status: 'disabled', shopId };
}

/** Revokes a single trusted device for a shop. */
export async function revokeOwnerTrustedDevice(
  controlDb: D1DatabaseLike | null | undefined,
  { shopId, deviceId, nowMs = Date.now() }: { readonly shopId?: unknown; readonly deviceId?: unknown; readonly nowMs?: number } = {},
): Promise<TrustedDeviceRevokeResult> {
  if (
    typeof controlDb?.prepare !== 'function' ||
    typeof shopId !== 'string' ||
    !UUID_RE.test(shopId) ||
    typeof deviceId !== 'string' ||
    !UUID_RE.test(deviceId) ||
    !Number.isSafeInteger(nowMs) ||
    nowMs <= 0
  ) {
    return { status: 'invalid' };
  }
  const updated = await controlDb
    .prepare(`
      UPDATE platform_shop_trusted_devices
      SET status = 'Revoked', revoked_at_ms = ?
      WHERE shop_id = ? AND device_id = ? AND status = 'Active'
      RETURNING device_id
    `)
    .bind(nowMs, shopId, deviceId)
    .first<DeviceIdRow>();
  return updated?.device_id ? { status: 'revoked', deviceId } : { status: 'not-found' };
}
