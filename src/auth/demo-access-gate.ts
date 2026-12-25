/**
 * Server-Side Demo Access Gate Service (Gmail OTP + BD Mobile + Single-Category Lock)
 * (M13-W8 TypeScript).
 *
 * - Requires a real @gmail.com address (no +alias) + valid Bangladesh mobile (01[3-9]XXXXXXXX)
 *   verified via 6-digit Gmail OTP before serving ANY HisabIQ React ERP HTML or JS assets.
 * - Locks each verified demo session to ONE selected business category so competitors cannot
 *   casually browse all 6 vertical templates or scrape the React UI without verification.
 * - Works out-of-the-box with zero D1 using HMAC-SHA256 signed tokens & HttpOnly cookies, and
 *   automatically enforces permanent per-Gmail / per-mobile category lock + lead capture when
 *   an isolated `DEMO_DB` D1 binding is attached (never touches production Shop/Control D1s).
 */
import type { D1DatabaseLike, OwnerWorkerEnv } from '../types/worker-env.js';
import { canonicalGmailKey, normalizeGmail, normalizeOtpCode } from './platform-email-otp.ts';

export interface DemoCategoryDef {
  readonly id: string;
  readonly label: string;
  readonly labelBn: string;
  readonly badge: string;
  readonly tagline: string;
}

export interface NormalizedDemoGmail {
  readonly gmail: string;
  readonly canonicalGmail: string;
}

export interface IssueDemoChallengeOptions {
  readonly gmail?: unknown;
  readonly mobile?: unknown;
  readonly category?: unknown;
  readonly shopName?: unknown;
  readonly ownerName?: unknown;
  readonly nowMs?: number;
}

export interface IssueDemoChallengeResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly code?: string;
  readonly lockedCategory?: string;
  readonly retryAfterSeconds?: number;
  readonly message?: string;
  readonly challengeToken?: string;
  readonly otpCode?: string;
  readonly gmail?: string;
  readonly canonicalGmail?: string;
  readonly mobileKey?: string;
  readonly category?: string;
  readonly shopName?: string;
  readonly ownerName?: string;
  readonly expiresInSeconds?: number;
}

export interface VerifyDemoChallengeOptions {
  readonly challengeToken?: unknown;
  readonly otpCode?: unknown;
  readonly gmail?: unknown;
  readonly mobile?: unknown;
  readonly nowMs?: number;
}

export interface DemoSessionTokenPayload {
  readonly v: 1;
  readonly locked: true;
  readonly category: string;
  readonly shopName: string;
  readonly ownerName: string;
  readonly gmailMasked: string;
  readonly mobileMasked: string;
  readonly canonicalGmail?: string;
  readonly iat?: number;
  readonly exp: number;
}

export interface VerifyDemoChallengeResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly code?: string;
  readonly lockedCategory?: string;
  readonly message?: string;
  readonly session?: DemoSessionTokenPayload;
  readonly cookieValue?: string;
}

export interface VerifiedDemoSession {
  readonly locked: true;
  readonly category: string;
  readonly shopName: string;
  readonly ownerName: string;
  readonly gmailMasked: string;
  readonly mobileMasked: string;
  readonly expiresAtMs: number;
}

interface DemoLeadRow {
  readonly canonical_gmail: string;
  readonly mobile_key: string;
  readonly locked_category: string;
  readonly shop_name: string;
  readonly owner_name?: string;
}

interface DemoAccountControlRow {
  readonly canonical_gmail: string;
  readonly mobile_key: string;
  readonly status: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
  readonly reason: string;
  readonly sessions_revoked_before_ms: number;
  readonly otp_reset_after_ms: number;
}

interface DemoStoreSettingsRow {
  readonly singleton: number;
  readonly paused: number;
  readonly pause_message: string;
}

interface DemoRecentOtpRow {
  readonly last_issued_ms?: number | string | null;
  readonly sent_24h?: number | string | null;
}

interface DemoChallengeRow {
  readonly challenge_id: string;
  readonly canonical_gmail: string;
  readonly mobile_key: string;
  readonly category: string;
  readonly code_hash: string;
  readonly attempts: number | string;
  readonly expires_at_ms: number | string;
  readonly consumed_at_ms: number | null;
}

export const DEMO_SESSION_COOKIE = '__Host-hisabiq-demo-session' as const;
export const DEMO_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const DEMO_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEMO_OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const DEMO_OTP_MAX_PER_DAY = 5;
export const DEMO_OTP_MAX_ATTEMPTS = 5;

export const DEMO_CATEGORIES: readonly DemoCategoryDef[] = Object.freeze([
  {
    id: 'hardware',
    label: 'Hardware & Sanitary',
    labelBn: 'হার্ডওয়্যার ও স্যানিটারি',
    badge: 'Box ↔ Pcs · FIFO',
    tagline: 'Plumbing, electrical, multi-unit Box/Pcs & supplier dues',
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy & Medicine',
    labelBn: 'ফার্মেসি ও ওষুধ',
    badge: 'Expiry ON · FEFO',
    tagline: 'Batch tracking, 90-day expiry alerts & Strip/Pcs billing',
  },
  {
    id: 'fabric',
    label: 'Fabric & Cloth Shop',
    labelBn: 'কাপড় ও গজ কাপড়ের দোকান',
    badge: 'Gaj ↔ 16 Gira',
    tagline: 'Compound Gaj & Gira billing, thaan stock & tailor dues',
  },
  {
    id: 'tiles',
    label: 'Tiles & Ceramics',
    labelBn: 'টাইলস ও সিরামিকস',
    badge: 'Sqft ↔ Box POS',
    tagline: 'Exact Sqft ↔ Box + loose Pcs & wastage POS calculator',
  },
  {
    id: 'electronics',
    label: 'Electronics & Mobile',
    labelBn: 'ইলেকট্রনিক্স ও মোবাইল',
    badge: 'Serial + Warranty',
    tagline: 'IMEI/Serial tracking, 12–24m warranty slips & replacements',
  },
  {
    id: 'grocery',
    label: 'Grocery / Super Shop',
    labelBn: 'মুদি ও সুপার শপ',
    badge: 'Kg/Bag · FEFO',
    tagline: 'Fast counter billing, Kg/Bag/Liter pricing & expiry alerts',
  },
]);

export const DEMO_CATEGORY_IDS: readonly string[] = Object.freeze(DEMO_CATEGORIES.map((c) => c.id));
const VALID_CATEGORY_SET = new Set<string>(DEMO_CATEGORY_IDS);
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const NAME_CLEAN_RE = /[\u0000-\u001f\u007f<>]/g;

const ENSURE_DEMO_LEADS_SQL = `CREATE TABLE IF NOT EXISTS demo_access_leads (
  canonical_gmail TEXT PRIMARY KEY CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
  gmail TEXT NOT NULL CHECK(length(gmail) BETWEEN 11 AND 128),
  mobile_key TEXT NOT NULL UNIQUE CHECK(length(mobile_key) = 11),
  locked_category TEXT NOT NULL CHECK(locked_category IN ('hardware','pharmacy','fabric','tiles','electronics','grocery')),
  shop_name TEXT NOT NULL CHECK(length(shop_name) BETWEEN 2 AND 120),
  owner_name TEXT NOT NULL DEFAULT '' CHECK(length(owner_name) <= 80),
  verified_at_ms INTEGER NOT NULL CHECK(verified_at_ms > 0),
  last_visit_ms INTEGER NOT NULL CHECK(last_visit_ms > 0),
  visit_count INTEGER NOT NULL DEFAULT 1 CHECK(visit_count >= 1)
) STRICT`;

const ENSURE_DEMO_OTP_SQL = `CREATE TABLE IF NOT EXISTS demo_otp_challenges (
  challenge_id TEXT PRIMARY KEY CHECK(length(challenge_id) BETWEEN 16 AND 64),
  canonical_gmail TEXT NOT NULL CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
  mobile_key TEXT NOT NULL CHECK(length(mobile_key) = 11),
  category TEXT NOT NULL CHECK(category IN ('hardware','pharmacy','fabric','tiles','electronics','grocery')),
  code_hash TEXT NOT NULL CHECK(length(code_hash) = 64),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  issued_at_ms INTEGER NOT NULL CHECK(issued_at_ms > 0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > issued_at_ms),
  consumed_at_ms INTEGER
) STRICT`;

const ENSURE_DEMO_OTP_IDX_SQL = `CREATE INDEX IF NOT EXISTS idx_demo_otp_gmail_time
  ON demo_otp_challenges(canonical_gmail, issued_at_ms DESC)`;

const ENSURE_DEMO_CONTROLS_SQL = `CREATE TABLE IF NOT EXISTS demo_account_controls (
  canonical_gmail TEXT PRIMARY KEY CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
  mobile_key TEXT NOT NULL DEFAULT '' CHECK(length(mobile_key) = 0 OR length(mobile_key) = 11),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'SUSPENDED', 'BLOCKED')),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 300),
  sessions_revoked_before_ms INTEGER NOT NULL DEFAULT 0 CHECK(sessions_revoked_before_ms >= 0),
  otp_reset_after_ms INTEGER NOT NULL DEFAULT 0 CHECK(otp_reset_after_ms >= 0),
  updated_by TEXT NOT NULL DEFAULT '' CHECK(length(updated_by) <= 255),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT`;

const ENSURE_DEMO_CONTROLS_MOBILE_IDX_SQL = `CREATE INDEX IF NOT EXISTS idx_demo_controls_mobile
  ON demo_account_controls(mobile_key)`;

const ENSURE_DEMO_STORE_SETTINGS_SQL = `CREATE TABLE IF NOT EXISTS demo_store_settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0, 1)),
  pause_message TEXT NOT NULL DEFAULT '' CHECK(length(pause_message) <= 300),
  updated_by TEXT NOT NULL DEFAULT '' CHECK(length(updated_by) <= 255),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT`;

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) binary += String.fromCharCode(arr[i]);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

function fromBase64Url(str: unknown): Uint8Array | null {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padLen = (4 - (str.length % 4)) % 4;
  const b64 = str.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(padLen);
  try {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return toHex(digest);
}

async function hmacSign(secret: string, payloadStr: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadStr));
  return toBase64Url(new Uint8Array(sig));
}

function randomHex(byteCount = 16): string {
  const buf = new Uint8Array(byteCount);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function randomOtp6(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

export function normalizeDemoCategory(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return VALID_CATEGORY_SET.has(key) ? key : null;
}

export function normalizeDemoGmail(raw: unknown): NormalizedDemoGmail | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.includes('+')) return null; // Block Gmail +alias category hopping
  const gmail = normalizeGmail(trimmed);
  const canonicalGmail = canonicalGmailKey(gmail);
  if (!gmail || !canonicalGmail) return null;
  return { gmail, canonicalGmail };
}

/**
 * Validates and normalizes a Bangladesh mobile number to 11-digit `01[3-9]XXXXXXXX`.
 * Accepts Latin or Bangla digits, optional `+880` / `880` prefix, spaces, dashes, and parentheses.
 */
export function normalizeDemoBdMobile(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const latin = String(raw)
    .replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)))
    .trim()
    .replace(/[\s\-()]/g, '');
  if (/^\+?880(1[3-9]\d{8})$/.test(latin)) {
    const m = /^\+?880(1[3-9]\d{8})$/.exec(latin);
    return m ? `0${m[1]}` : null;
  }
  if (/^01[3-9]\d{8}$/.test(latin)) {
    return latin;
  }
  return null;
}

export function maskGmail(gmail: unknown): string {
  const s = String(gmail || '').trim().toLowerCase();
  const at = s.indexOf('@');
  if (at <= 1) return '***@gmail.com';
  const local = s.slice(0, at);
  return `${local[0]}***${local[local.length - 1]}${s.slice(at)}`;
}

export function maskBdMobile(mobile: unknown): string {
  const m = String(mobile || '').trim();
  if (m.length < 7) return '01***';
  return `${m.slice(0, 3)}****${m.slice(-4)}`;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(NAME_CLEAN_RE, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Resolves the HMAC signing secret for demo OTP challenges and HttpOnly demo sessions.
 * Uses `DEMO_SESSION_SECRET` when set, or derives a domain-separated key from the
 * Worker's email API secret so zero extra manual secrets are required on first deploy.
 */
export function resolveDemoSigningSecret(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
): string | null {
  const explicit = String(env?.DEMO_SESSION_SECRET ?? '').trim();
  if (explicit.length >= 16) return explicit;
  const resend = String(env?.RESEND_API_KEY ?? '').trim();
  if (resend.length >= 12) return `hisabiq-demo-hmac-v1:${resend}`;
  const brevo = String(env?.BREVO_API_KEY ?? '').trim();
  if (brevo.length >= 12) return `hisabiq-demo-hmac-v1:${brevo}`;
  return null;
}

export function hasDemoEmailProviderConfigured(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
): boolean {
  const provider = String(env?.EMAIL_PROVIDER ?? '').trim().toLowerCase();
  if (provider === 'disabled') return false;
  const hasResend = Boolean(String(env?.RESEND_API_KEY ?? '').trim());
  const hasBrevo = Boolean(String(env?.BREVO_API_KEY ?? '').trim());
  const hasFrom = Boolean(String(env?.EMAIL_FROM ?? '').trim());
  return hasFrom && (hasResend || hasBrevo);
}

export async function ensureDemoTables(demoDb: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (!demoDb || typeof demoDb.prepare !== 'function') return false;
  try {
    await demoDb.prepare(ENSURE_DEMO_LEADS_SQL).run();
    await demoDb.prepare(ENSURE_DEMO_OTP_SQL).run();
    await demoDb.prepare(ENSURE_DEMO_OTP_IDX_SQL).run();
    await demoDb.prepare(ENSURE_DEMO_CONTROLS_SQL).run();
    await demoDb.prepare(ENSURE_DEMO_CONTROLS_MOBILE_IDX_SQL).run();
    await demoDb.prepare(ENSURE_DEMO_STORE_SETTINGS_SQL).run();
    return true;
  } catch {
    return false;
  }
}

async function readDemoPauseStatus(
  demoDb: D1DatabaseLike,
): Promise<{ readonly paused: boolean; readonly pauseMessage: string }> {
  const row = await demoDb
    .prepare('SELECT singleton, paused, pause_message FROM demo_store_settings WHERE singleton = 1 LIMIT 1')
    .first<DemoStoreSettingsRow>()
    .catch(() => null);
  return {
    paused: Number(row?.paused ?? 0) === 1,
    pauseMessage: row?.pause_message || '',
  };
}

async function readDemoAccountControl(
  demoDb: D1DatabaseLike,
  canonicalGmail: string,
  mobileKey?: string | null,
): Promise<DemoAccountControlRow | null> {
  if (mobileKey && mobileKey.length === 11) {
    return (
      (await demoDb
        .prepare(`
          SELECT canonical_gmail, mobile_key, status, reason, sessions_revoked_before_ms, otp_reset_after_ms
          FROM demo_account_controls
          WHERE canonical_gmail = ? OR mobile_key = ?
          ORDER BY CASE status WHEN 'BLOCKED' THEN 0 WHEN 'SUSPENDED' THEN 1 ELSE 2 END ASC
          LIMIT 1
        `)
        .bind(canonicalGmail, mobileKey)
        .first<DemoAccountControlRow>()
        .catch(() => null)) || null
    );
  }
  return (
    (await demoDb
      .prepare(`
        SELECT canonical_gmail, mobile_key, status, reason, sessions_revoked_before_ms, otp_reset_after_ms
        FROM demo_account_controls
        WHERE canonical_gmail = ?
        LIMIT 1
      `)
      .bind(canonicalGmail)
      .first<DemoAccountControlRow>()
      .catch(() => null)) || null
  );
}

async function signPayload(secret: string, obj: object): Promise<string> {
  const bodyB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
  const sig = await hmacSign(secret, bodyB64);
  return `${bodyB64}.${sig}`;
}

async function verifySignedPayload(
  secret: string,
  token: unknown,
): Promise<Record<string, unknown> | null> {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [bodyB64, sig] = parts;
  if (!bodyB64 || !sig || bodyB64.length > 4096 || sig.length > 128) return null;
  const expected = await hmacSign(secret, bodyB64);
  if (!constantTimeEqual(sig, expected)) return null;
  const bytes = fromBase64Url(bodyB64);
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function categoryLabelById(id: string): string {
  return DEMO_CATEGORIES.find((c) => c.id === id)?.label || id;
}

export async function issueDemoChallenge(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  { gmail, mobile, category, shopName, ownerName = '', nowMs = Date.now() }: IssueDemoChallengeOptions = {},
): Promise<IssueDemoChallengeResult> {
  const secret = resolveDemoSigningSecret(env);
  if (!secret) {
    return { ok: false, status: 503, code: 'DEMO_AUTH_UNCONFIGURED', message: 'Demo verification is not configured yet.' };
  }

  const parsedGmail = normalizeDemoGmail(gmail);
  if (!parsedGmail) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_GMAIL',
      message: 'Enter a valid primary @gmail.com address (without "+" aliases).',
    };
  }

  const mobileKey = normalizeDemoBdMobile(mobile);
  if (!mobileKey) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_BD_MOBILE',
      message: 'Enter a valid 11-digit Bangladesh mobile number (e.g. 017XXXXXXXX).',
    };
  }

  const safeCategory = normalizeDemoCategory(category);
  if (!safeCategory) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_CATEGORY',
      message: 'Choose one valid shop category for your demo.',
    };
  }

  const cleanShop = cleanText(shopName, 120);
  if (cleanShop.length < 2) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_SHOP_NAME',
      message: 'Enter your shop name (at least 2 characters).',
    };
  }
  const cleanOwner = cleanText(ownerName, 80);

  const demoDb = (env as OwnerWorkerEnv | null | undefined)?.DEMO_DB;
  const hasDb = demoDb ? await ensureDemoTables(demoDb) : false;

  if (hasDb && demoDb) {
    const pauseStatus = await readDemoPauseStatus(demoDb);
    if (pauseStatus.paused) {
      return {
        ok: false,
        status: 503,
        code: 'DEMO_STORE_PAUSED',
        message: pauseStatus.pauseMessage || 'Demo store sign-ins are temporarily paused. Please try again shortly.',
      };
    }

    const controlRow = await readDemoAccountControl(demoDb, parsedGmail.canonicalGmail, mobileKey);
    if (controlRow?.status === 'BLOCKED') {
      return {
        ok: false,
        status: 403,
        code: 'DEMO_ACCOUNT_BLOCKED',
        message: controlRow.reason
          ? `Demo access is blocked for this account (${controlRow.reason}).`
          : 'Demo access is blocked for this Gmail or mobile number.',
      };
    }
    if (controlRow?.status === 'SUSPENDED') {
      return {
        ok: false,
        status: 403,
        code: 'DEMO_ACCOUNT_SUSPENDED',
        message: controlRow.reason
          ? `Demo access is currently suspended (${controlRow.reason}).`
          : 'Demo access is currently suspended for this account.',
      };
    }

    // Enforce permanent single-category lock per Gmail OR BD mobile number
    const existingLead = await demoDb
      .prepare(
        `SELECT canonical_gmail, mobile_key, locked_category, shop_name
         FROM demo_access_leads
         WHERE canonical_gmail = ? OR mobile_key = ?
         LIMIT 1`,
      )
      .bind(parsedGmail.canonicalGmail, mobileKey)
      .first<DemoLeadRow>();

    if (existingLead && existingLead.locked_category !== safeCategory) {
      const lockedLabel = categoryLabelById(existingLead.locked_category);
      return {
        ok: false,
        status: 403,
        code: 'DEMO_CATEGORY_LOCKED',
        lockedCategory: existingLead.locked_category,
        message: `This Gmail or mobile number is already registered for the "${lockedLabel}" demo. Each visitor can access only one shop category.`,
      };
    }

    // Cooldown & 24-hour OTP cap (honoring admin otp_reset_after_ms override)
    const otpResetAfter = Number(controlRow?.otp_reset_after_ms ?? 0);
    const windowStartMs = Math.max(nowMs - 24 * 60 * 60 * 1000, otpResetAfter);
    const recent = await demoDb
      .prepare(
        `SELECT MAX(issued_at_ms) AS last_issued_ms, COUNT(*) AS sent_24h
         FROM demo_otp_challenges
         WHERE canonical_gmail = ? AND issued_at_ms > ?`,
      )
      .bind(parsedGmail.canonicalGmail, windowStartMs)
      .first<DemoRecentOtpRow>();

    if (recent?.last_issued_ms !== null && recent?.last_issued_ms !== undefined) {
      const elapsedMs = nowMs - Number(recent.last_issued_ms);
      if (elapsedMs >= 0 && elapsedMs < DEMO_OTP_COOLDOWN_MS) {
        const retryAfterSeconds = Math.max(1, Math.ceil((DEMO_OTP_COOLDOWN_MS - elapsedMs) / 1000));
        return {
          ok: false,
          status: 429,
          code: 'OTP_COOLDOWN',
          retryAfterSeconds,
          message: `Please wait ${retryAfterSeconds}s before requesting another code.`,
        };
      }
    }
    if (Number(recent?.sent_24h ?? 0) >= DEMO_OTP_MAX_PER_DAY) {
      return {
        ok: false,
        status: 429,
        code: 'OTP_DAILY_LIMIT',
        message: 'Daily demo verification code limit reached for this Gmail. Try again tomorrow.',
      };
    }
  }

  const challengeId = randomHex(16);
  const otpCode = randomOtp6();
  const codeHash = await sha256Hex(`${secret}:${challengeId}:${otpCode}`);
  const expiresAtMs = nowMs + DEMO_OTP_TTL_MS;

  if (hasDb && demoDb) {
    await demoDb
      .prepare(
        `UPDATE demo_otp_challenges
         SET consumed_at_ms = CASE WHEN ? >= issued_at_ms THEN ? ELSE issued_at_ms END
         WHERE canonical_gmail = ? AND consumed_at_ms IS NULL`,
      )
      .bind(nowMs, nowMs, parsedGmail.canonicalGmail)
      .run();

    await demoDb
      .prepare(
        `INSERT INTO demo_otp_challenges(
           challenge_id, canonical_gmail, mobile_key, category, code_hash,
           attempts, issued_at_ms, expires_at_ms, consumed_at_ms
         ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
      )
      .bind(
        challengeId,
        parsedGmail.canonicalGmail,
        mobileKey,
        safeCategory,
        codeHash,
        nowMs,
        expiresAtMs,
      )
      .run();
  }

  const challengeToken = await signPayload(secret, {
    v: 1,
    cid: challengeId,
    g: parsedGmail.canonicalGmail,
    gr: parsedGmail.gmail,
    m: mobileKey,
    c: safeCategory,
    s: cleanShop,
    o: cleanOwner,
    h: codeHash,
    exp: expiresAtMs,
  });

  return {
    ok: true,
    challengeToken,
    otpCode,
    gmail: parsedGmail.gmail,
    canonicalGmail: parsedGmail.canonicalGmail,
    mobileKey,
    category: safeCategory,
    shopName: cleanShop,
    ownerName: cleanOwner,
    expiresInSeconds: Math.floor(DEMO_OTP_TTL_MS / 1000),
  };
}

export async function verifyDemoChallenge(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  { challengeToken, otpCode, gmail, mobile, nowMs = Date.now() }: VerifyDemoChallengeOptions = {},
): Promise<VerifyDemoChallengeResult> {
  const secret = resolveDemoSigningSecret(env);
  if (!secret) {
    return { ok: false, status: 503, code: 'DEMO_AUTH_UNCONFIGURED', message: 'Demo verification is not configured yet.' };
  }

  const code = normalizeOtpCode(otpCode);
  if (!code) {
    return { ok: false, status: 400, code: 'INVALID_OTP', message: 'Enter a valid 6-digit verification code.' };
  }

  const payload = await verifySignedPayload(secret, challengeToken);
  if (!payload || payload.v !== 1 || typeof payload.cid !== 'string' || typeof payload.h !== 'string') {
    return { ok: false, status: 401, code: 'INVALID_CHALLENGE', message: 'Verification session is invalid. Request a fresh code.' };
  }
  if (nowMs > Number(payload.exp)) {
    return { ok: false, status: 401, code: 'OTP_EXPIRED', message: 'Verification code has expired. Request a new code.' };
  }

  // Optional cross-check if caller passes gmail/mobile again
  if (gmail !== undefined) {
    const g = normalizeDemoGmail(gmail);
    if (!g || g.canonicalGmail !== payload.g) {
      return { ok: false, status: 401, code: 'GMAIL_MISMATCH', message: 'Gmail does not match the verification code.' };
    }
  }
  if (mobile !== undefined) {
    const m = normalizeDemoBdMobile(mobile);
    if (!m || m !== payload.m) {
      return { ok: false, status: 401, code: 'MOBILE_MISMATCH', message: 'Mobile number does not match the verification code.' };
    }
  }

  const safeCategory = normalizeDemoCategory(payload.c);
  if (!safeCategory) {
    return { ok: false, status: 401, code: 'INVALID_CATEGORY', message: 'Invalid demo category.' };
  }

  const demoDb = (env as OwnerWorkerEnv | null | undefined)?.DEMO_DB;
  const hasDb = demoDb ? await ensureDemoTables(demoDb) : false;

  if (hasDb && demoDb) {
    const pauseStatus = await readDemoPauseStatus(demoDb);
    if (pauseStatus.paused) {
      return {
        ok: false,
        status: 503,
        code: 'DEMO_STORE_PAUSED',
        message: pauseStatus.pauseMessage || 'Demo store sign-ins are temporarily paused. Please try again shortly.',
      };
    }

    const controlRow = await readDemoAccountControl(demoDb, String(payload.g || ''), String(payload.m || ''));
    if (controlRow?.status === 'BLOCKED') {
      return {
        ok: false,
        status: 403,
        code: 'DEMO_ACCOUNT_BLOCKED',
        message: controlRow.reason
          ? `Demo access is blocked for this account (${controlRow.reason}).`
          : 'Demo access is blocked for this Gmail or mobile number.',
      };
    }
    if (controlRow?.status === 'SUSPENDED') {
      return {
        ok: false,
        status: 403,
        code: 'DEMO_ACCOUNT_SUSPENDED',
        message: controlRow.reason
          ? `Demo access is currently suspended (${controlRow.reason}).`
          : 'Demo access is currently suspended for this account.',
      };
    }

    const row = await demoDb
      .prepare(
        `SELECT challenge_id, canonical_gmail, mobile_key, category, code_hash, attempts, expires_at_ms, consumed_at_ms
         FROM demo_otp_challenges
         WHERE challenge_id = ? LIMIT 1`,
      )
      .bind(payload.cid)
      .first<DemoChallengeRow>();

    if (!row || row.consumed_at_ms !== null || row.canonical_gmail !== payload.g || row.mobile_key !== payload.m) {
      return { ok: false, status: 401, code: 'OTP_USED_OR_INVALID', message: 'Verification code is invalid or already used.' };
    }
    if (nowMs > Number(row.expires_at_ms)) {
      return { ok: false, status: 401, code: 'OTP_EXPIRED', message: 'Verification code has expired. Request a new code.' };
    }
    if (Number(row.attempts) >= DEMO_OTP_MAX_ATTEMPTS) {
      return { ok: false, status: 429, code: 'OTP_TOO_MANY_ATTEMPTS', message: 'Too many wrong attempts. Request a new code.' };
    }

    const expectedHash = await sha256Hex(`${secret}:${payload.cid}:${code}`);
    if (!constantTimeEqual(expectedHash, String(row.code_hash))) {
      await demoDb
        .prepare(
          `UPDATE demo_otp_challenges SET attempts = attempts + 1
           WHERE challenge_id = ? AND attempts < ?`,
        )
        .bind(payload.cid, DEMO_OTP_MAX_ATTEMPTS)
        .run();
      return { ok: false, status: 401, code: 'OTP_INCORRECT', message: 'Incorrect 6-digit verification code.' };
    }

    const consumed = await demoDb
      .prepare(
        `UPDATE demo_otp_challenges
         SET consumed_at_ms = ?
         WHERE challenge_id = ? AND consumed_at_ms IS NULL AND attempts < ? AND expires_at_ms >= ?`,
      )
      .bind(nowMs, payload.cid, DEMO_OTP_MAX_ATTEMPTS, nowMs)
      .run();
    if (Number(consumed?.meta?.changes ?? 0) !== 1) {
      return { ok: false, status: 401, code: 'OTP_USED_OR_INVALID', message: 'Verification code is no longer valid.' };
    }

    // Re-check permanent category lock before recording lead
    const existingLead = await demoDb
      .prepare(
        `SELECT canonical_gmail, mobile_key, locked_category, shop_name, owner_name
         FROM demo_access_leads
         WHERE canonical_gmail = ? OR mobile_key = ?
         LIMIT 1`,
      )
      .bind(payload.g, payload.m)
      .first<DemoLeadRow>();

    if (existingLead && existingLead.locked_category !== safeCategory) {
      return {
        ok: false,
        status: 403,
        code: 'DEMO_CATEGORY_LOCKED',
        lockedCategory: existingLead.locked_category,
        message: `This Gmail or mobile number is locked to "${categoryLabelById(existingLead.locked_category)}".`,
      };
    }

    if (existingLead) {
      await demoDb
        .prepare(
          `UPDATE demo_access_leads
           SET last_visit_ms = ?, visit_count = visit_count + 1
           WHERE canonical_gmail = ?`,
        )
        .bind(nowMs, existingLead.canonical_gmail)
        .run();
    } else {
      await demoDb
        .prepare(
          `INSERT INTO demo_access_leads(
             canonical_gmail, gmail, mobile_key, locked_category,
             shop_name, owner_name, verified_at_ms, last_visit_ms, visit_count
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .bind(
          payload.g,
          String(payload.gr || payload.g),
          payload.m,
          safeCategory,
          String(payload.s || ''),
          String(payload.o || ''),
          nowMs,
          nowMs,
        )
        .run();
    }
  } else {
    // Zero-D1 cryptographic OTP verification
    const expectedHash = await sha256Hex(`${secret}:${payload.cid}:${code}`);
    if (!constantTimeEqual(expectedHash, payload.h)) {
      return { ok: false, status: 401, code: 'OTP_INCORRECT', message: 'Incorrect 6-digit verification code.' };
    }
  }

  const session: DemoSessionTokenPayload = {
    v: 1,
    locked: true,
    category: safeCategory,
    shopName: cleanText(String(payload.s || ''), 120),
    ownerName: cleanText(String(payload.o || ''), 80),
    gmailMasked: maskGmail(String(payload.gr || payload.g)),
    mobileMasked: maskBdMobile(String(payload.m)),
    canonicalGmail: String(payload.g || ''),
    iat: nowMs,
    exp: nowMs + DEMO_SESSION_TTL_MS,
  };
  const cookieValue = await signPayload(secret, session);
  return { ok: true, session, cookieValue };
}

function parseCookieValue(cookieHeader: unknown, name: string): string | null {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export async function readVerifiedDemoSession(
  env: OwnerWorkerEnv | Record<string, unknown> | null | undefined,
  cookieHeader: unknown,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<VerifiedDemoSession | null> {
  const secret = resolveDemoSigningSecret(env);
  if (!secret) return null;
  const rawToken = parseCookieValue(cookieHeader, DEMO_SESSION_COOKIE);
  if (!rawToken) return null;
  const payload = await verifySignedPayload(secret, rawToken);
  if (!payload || payload.v !== 1 || payload.locked !== true) return null;
  if (nowMs > Number(payload.exp)) return null;
  let safeCategory = normalizeDemoCategory(payload.category);
  if (!safeCategory) return null;

  const demoDb = (env as OwnerWorkerEnv | null | undefined)?.DEMO_DB;
  if (demoDb && typeof demoDb.prepare === 'function') {
    const hasDb = await ensureDemoTables(demoDb);
    if (hasDb) {
      const pauseStatus = await readDemoPauseStatus(demoDb);
      if (pauseStatus.paused) return null;

      const canonicalGmail = typeof payload.canonicalGmail === 'string' ? payload.canonicalGmail.trim() : '';
      if (canonicalGmail) {
        const ctrl = await readDemoAccountControl(demoDb, canonicalGmail);
        if (ctrl) {
          if (ctrl.status === 'BLOCKED' || ctrl.status === 'SUSPENDED') return null;
          const issuedAt = Number(payload.iat ?? 0);
          if (Number(ctrl.sessions_revoked_before_ms || 0) > 0 && issuedAt <= Number(ctrl.sessions_revoked_before_ms)) {
            return null;
          }
        }
        const leadRow = await demoDb
          .prepare('SELECT locked_category FROM demo_access_leads WHERE canonical_gmail = ? LIMIT 1')
          .bind(canonicalGmail)
          .first<{ readonly locked_category?: string }>()
          .catch(() => null);
        if (leadRow?.locked_category) {
          const updatedCat = normalizeDemoCategory(leadRow.locked_category);
          if (updatedCat) safeCategory = updatedCat;
        }
      }
    }
  }

  return {
    locked: true,
    category: safeCategory,
    shopName: cleanText(String(payload.shopName || ''), 120),
    ownerName: cleanText(String(payload.ownerName || ''), 80),
    gmailMasked: String(payload.gmailMasked || ''),
    mobileMasked: String(payload.mobileMasked || ''),
    expiresAtMs: Number(payload.exp),
  };
}

export function buildDemoSessionSetCookie(cookieValue: string): string {
  const maxAge = Math.floor(DEMO_SESSION_TTL_MS / 1000);
  return `${DEMO_SESSION_COOKIE}=${cookieValue}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function buildDemoSessionClearCookie(): string {
  return `${DEMO_SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
