/**
 * M14-W5: Support Assisted Non-Financial Config Edit (Issue #1180).
 *
 * Security & D1 invariants:
 * - Strictly allowlisted non-financial Shop D1 `settings` keys ONLY:
 *   1. `HisabIQ Business Profile v1`
 *   2. `HisabIQ Invoice Studio v1` (enforces `invoices.premium` entitlement)
 *   3. `HisabIQ Invoice Design v2` (enforces `invoices.premium` entitlement)
 *   4. `HisabIQ Dashboard Layout v1`
 *   5. `HisabIQ Table Preferences v1` (max 8KB, allowlisted table IDs & primitive booleans/strings)
 *   6. Display-only scalars: `Shop Name`, `Shop Address`, `Shop Phone`,
 *      `Receipt Footer`, `Invoice Footer`, `Language`, `Theme`
 * - HARD DENY (`403 SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN`) for ANY financial setting,
 *   financial domain, or delete/remove/void/purge/reset action — EVEN FOR SUPER ADMIN WITH VALID TOTP.
 * - ZERO SQL DELETE/DROP/TRUNCATE statements anywhere in this module; strictly guarded
 *   single-row `INSERT ... ON CONFLICT(key) DO UPDATE` anchored to physical `shop_identity`.
 * - Active, unexpired, unended `saas_support_sessions` row required (respecting security-freeze
 *   and owner-revocation rules for `OWNER_APPROVED`, while `SUPER_ADMIN_TOTP_OVERRIDE` works
 *   on frozen shops with `ownerVisible: false`).
 * - Live 6-digit Super Admin TOTP verification throttled via `saas_support_totp_attempts`
 *   (max 5/60s -> `429`) and atomic monotonic + PK anti-replay via `saas_audit_log`.
 */
import type {
  D1DatabaseLike,
  OwnerWorkerEnv,
} from '../types/worker-env.js';
import {
  CURRENT_PLATFORM_ADMIN_FROM,
  matchingStep,
} from '../auth/platform-superadmin-session.ts';
import { readBrowserAdminFactorRecord } from '../auth/browser-first-admin-setup.ts';
import { resolveVerifiedSupportShopScope } from '../auth/m03-hosted-support-scope.ts';
import { readShopEntitlementsFromControlDb } from '../auth/platform-shop-entitlements.ts';
import {
  BUSINESS_PROFILE_V1_KEY,
  DASHBOARD_LAYOUT_V1_KEY,
  INVOICE_DESIGN_V2_KEY,
  isPremiumHisabiqInvoiceDesign,
  normalizeHisabiqBusinessProfileV1,
  normalizeHisabiqDashboardLayoutV1,
  normalizeHisabiqInvoiceDesignV2,
} from './m03-owner-settings.ts';
import {
  INVOICE_PROFILE_KEY,
  normalizeInvoiceProfile,
} from '../modules/m09-owner-invoice-profile.ts';
import { requirePlatformSaasAdmin } from './m14-saas-commerce.ts';
import { deriveAdminTotpStepAuditUuid } from './m14-saas-support.ts';
import {
  HEX_TOTP_SECRET_RE,
  OPERATION_ID_RE,
  TOTP_CODE_RE,
  cleanText,
  isPlainObject,
  isUniqueConstraintError,
  isUuid,
  parseTimestampMs,
  safeJsonParse,
} from './m14-saas-validation.ts';

export const TABLE_PREFERENCES_V1_KEY = 'HisabIQ Table Preferences v1' as const;

export const SUPPORT_SAFE_DISPLAY_SCALAR_KEYS = Object.freeze([
  'Shop Name',
  'Shop Address',
  'Shop Phone',
  'Receipt Footer',
  'Invoice Footer',
  'Language',
  'Theme',
] as const);

export const SUPPORT_CONFIG_ALLOWED_KEYS: readonly string[] = Object.freeze([
  BUSINESS_PROFILE_V1_KEY,
  INVOICE_PROFILE_KEY,
  INVOICE_DESIGN_V2_KEY,
  DASHBOARD_LAYOUT_V1_KEY,
  TABLE_PREFERENCES_V1_KEY,
  ...SUPPORT_SAFE_DISPLAY_SCALAR_KEYS,
]);

export const ALLOWED_TABLE_VIEW_IDS: readonly string[] = Object.freeze([
  'sales',
  'products',
  'purchases',
  'parties',
  'customers',
  'suppliers',
  'vendors',
  'returns',
  'expenses',
  'daybook',
  'quotations',
  'cheques',
  'reports',
]);

export const ALLOWED_TABLE_DENSITIES: readonly string[] = Object.freeze([
  'compact',
  'comfortable',
  'spacious',
]);

export const SUPPORT_FINANCIAL_OR_DELETE_ERROR_MESSAGE =
  'Super Admin support cannot edit financial transactions or delete any records.';

const ALLOWED_KEY_SET: ReadonlySet<string> = new Set(SUPPORT_CONFIG_ALLOWED_KEYS);
const ALLOWED_TABLE_ID_SET: ReadonlySet<string> = new Set(ALLOWED_TABLE_VIEW_IDS);
const ALLOWED_DENSITY_SET: ReadonlySet<string> = new Set(ALLOWED_TABLE_DENSITIES);
const ALLOWED_LANGUAGES: ReadonlySet<string> = new Set([
  'en',
  'bn',
  'mixed',
  'English',
  'Bangla',
  'English + বাংলা',
]);
const ALLOWED_THEMES: ReadonlySet<string> = new Set(['light', 'dark', 'system']);
const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const COLUMN_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const MULTILINE_SAFE_RE = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u;
const MAX_TABLE_PREFS_BYTES = 8192;
const MAX_COLUMNS_PER_TABLE = 40;

const FORBIDDEN_ACTION_RE =
  /\b(?:delete|remove|void|purge|reset|drop|truncate|destroy|clear|wipe|erase)\b/i;

const FORBIDDEN_FINANCIAL_OR_DELETE_KEY_RE =
  /\b(?:delete|remove|void|purge|reset|drop|truncate|cash|tax|vat|gst|discount|opening|balance|freedom|sales?|purchases?|returns?|bank|ledger|stock|inventory|invoices?|journal|accounts?|part(?:y|ies)|payments?|expenses?|financ(?:e|ial)|users?|roles?|staff|permissions?|passwords?|pins?|secrets?|tokens?|grants?|subscriptions?|plans?|quotas?|sms|backups?|day\s*book|daybook|currency|credits?|debits?|dues?|receivables?|payables?|profits?|cogs|lots?|fifo|fefo|serials?|imei|cheques?|quotations?|low\s*stock)\b/i;

function normalizeSecurityProbe(raw: string): string {
  return raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export interface TableViewPreferenceV1 {
  readonly visibleColumns?: Record<string, boolean>;
  readonly columnOrder?: readonly string[];
  readonly density?: 'compact' | 'comfortable' | 'spacious';
  readonly compactMode?: boolean;
}

export interface NormalizedTablePreferencesV1 {
  readonly version: 1;
  readonly tables: Record<string, TableViewPreferenceV1>;
}

interface SupportSessionDbRow {
  readonly session_id: string;
  readonly shop_id: string;
  readonly request_id: string | null;
  readonly access_mode: string;
  readonly owner_visible: number;
  readonly actor_subject: string;
  readonly admin_session_hash: string;
  readonly expires_at_ms: number;
  readonly ended_at_ms: number | null;
}

interface ActiveSessionCheckOk {
  readonly ok: true;
  readonly session: SupportSessionDbRow;
  readonly ownerAccountId: string | null;
}

interface ActiveSessionCheckErr {
  readonly ok: false;
  readonly status: 'forbidden' | 'conflict';
  readonly code: string;
  readonly message: string;
}

type ActiveSessionCheckResult = ActiveSessionCheckOk | ActiveSessionCheckErr;

interface SettingRow {
  readonly key: string;
  readonly value: string;
}

interface TargetClassification {
  readonly allowed: boolean;
  readonly code?: 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN' | 'SUPPORT_NON_FINANCIAL_ONLY';
  readonly message?: string;
}

export function classifySupportConfigTarget({
  configKey,
  action,
  operation,
  domain,
  table,
}: {
  readonly configKey?: unknown;
  readonly action?: unknown;
  readonly operation?: unknown;
  readonly domain?: unknown;
  readonly table?: unknown;
}): TargetClassification {
  for (const probe of [action, operation, domain, table]) {
    if (typeof probe === 'string' && probe.trim() !== '') {
      const normalizedProbe = normalizeSecurityProbe(probe);
      if (
        FORBIDDEN_ACTION_RE.test(normalizedProbe) ||
        FORBIDDEN_FINANCIAL_OR_DELETE_KEY_RE.test(normalizedProbe)
      ) {
        return {
          allowed: false,
          code: 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN',
          message: SUPPORT_FINANCIAL_OR_DELETE_ERROR_MESSAGE,
        };
      }
    }
  }

  if (typeof configKey !== 'string' || !configKey.trim()) {
    return {
      allowed: false,
      code: 'SUPPORT_NON_FINANCIAL_ONLY',
      message: 'An allowlisted non-financial configKey is required.',
    };
  }

  const key = configKey.trim();
  if (ALLOWED_KEY_SET.has(key)) {
    return { allowed: true };
  }

  const normalizedKey = normalizeSecurityProbe(key);
  if (
    FORBIDDEN_ACTION_RE.test(normalizedKey) ||
    FORBIDDEN_FINANCIAL_OR_DELETE_KEY_RE.test(normalizedKey)
  ) {
    return {
      allowed: false,
      code: 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN',
      message: SUPPORT_FINANCIAL_OR_DELETE_ERROR_MESSAGE,
    };
  }

  return {
    allowed: false,
    code: 'SUPPORT_NON_FINANCIAL_ONLY',
    message: `Setting "${key}" is outside the Support Assisted non-financial allowlist.`,
  };
}

export function normalizeTablePreferencesV1(
  input: unknown,
):
  | { readonly ok: true; readonly value: NormalizedTablePreferencesV1; readonly serialized: string }
  | { readonly ok: false; readonly message: string } {
  if (!isPlainObject(input)) {
    return { ok: false, message: 'Table preferences must be a JSON object.' };
  }
  const topKeys = Object.keys(input);
  for (const k of topKeys) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) {
      return { ok: false, message: 'Unsafe key in table preferences.' };
    }
  }

  let rawTables: Record<string, unknown>;
  if (Object.hasOwn(input, 'tables')) {
    for (const k of topKeys) {
      if (k !== 'version' && k !== 'tables') {
        return { ok: false, message: `Unsupported table preferences field: ${k}.` };
      }
    }
    if (Object.hasOwn(input, 'version') && input.version !== 1) {
      return { ok: false, message: 'Table preferences version must be 1.' };
    }
    if (!isPlainObject(input.tables)) {
      return { ok: false, message: 'Table preferences "tables" must be an object.' };
    }
    rawTables = input.tables;
  } else {
    rawTables = input;
  }

  const tableKeys = Object.keys(rawTables);
  if (tableKeys.length > ALLOWED_TABLE_VIEW_IDS.length) {
    return { ok: false, message: 'Too many table preference entries.' };
  }

  const normalizedTables: Record<string, TableViewPreferenceV1> = {};
  for (const tableId of tableKeys) {
    if (FORBIDDEN_PROTO_KEYS.has(tableId) || !ALLOWED_TABLE_ID_SET.has(tableId)) {
      return { ok: false, message: `Unsupported table view ID: ${tableId}.` };
    }
    const rawEntry = rawTables[tableId];
    if (!isPlainObject(rawEntry)) {
      return { ok: false, message: `Invalid table preference entry for ${tableId}.` };
    }
    const entryKeys = Object.keys(rawEntry);
    for (const field of entryKeys) {
      if (
        FORBIDDEN_PROTO_KEYS.has(field) ||
        !['visibleColumns', 'columnOrder', 'density', 'compactMode'].includes(field)
      ) {
        return { ok: false, message: `Unsupported preference field "${field}" on table ${tableId}.` };
      }
    }

    let visibleColumns: Record<string, boolean> | undefined;
    if (rawEntry.visibleColumns !== undefined) {
      if (!isPlainObject(rawEntry.visibleColumns)) {
        return { ok: false, message: `visibleColumns for ${tableId} must be an object.` };
      }
      const cols = Object.keys(rawEntry.visibleColumns);
      if (cols.length > MAX_COLUMNS_PER_TABLE) {
        return { ok: false, message: `Too many columns configured for ${tableId}.` };
      }
      visibleColumns = {};
      for (const col of cols) {
        if (FORBIDDEN_PROTO_KEYS.has(col) || !COLUMN_ID_RE.test(col)) {
          return { ok: false, message: `Invalid column identifier "${col}" on table ${tableId}.` };
        }
        const vis = rawEntry.visibleColumns[col];
        if (typeof vis !== 'boolean') {
          return { ok: false, message: `Column visibility for "${col}" on ${tableId} must be boolean.` };
        }
        visibleColumns[col] = vis;
      }
    }

    let columnOrder: string[] | undefined;
    if (rawEntry.columnOrder !== undefined) {
      if (!Array.isArray(rawEntry.columnOrder) || rawEntry.columnOrder.length > MAX_COLUMNS_PER_TABLE) {
        return { ok: false, message: `columnOrder for ${tableId} must be a valid column array.` };
      }
      const seenCols = new Set<string>();
      columnOrder = [];
      for (const col of rawEntry.columnOrder) {
        if (typeof col !== 'string' || !COLUMN_ID_RE.test(col) || seenCols.has(col)) {
          return { ok: false, message: `Invalid or duplicate columnOrder entry on ${tableId}.` };
        }
        seenCols.add(col);
        columnOrder.push(col);
      }
    }

    let density: 'compact' | 'comfortable' | 'spacious' | undefined;
    if (rawEntry.density !== undefined) {
      if (typeof rawEntry.density !== 'string' || !ALLOWED_DENSITY_SET.has(rawEntry.density)) {
        return { ok: false, message: `density for ${tableId} must be compact, comfortable, or spacious.` };
      }
      density = rawEntry.density as 'compact' | 'comfortable' | 'spacious';
    }

    let compactMode: boolean | undefined;
    if (rawEntry.compactMode !== undefined) {
      if (typeof rawEntry.compactMode !== 'boolean') {
        return { ok: false, message: `compactMode for ${tableId} must be boolean.` };
      }
      compactMode = rawEntry.compactMode;
    }

    normalizedTables[tableId] = {
      ...(visibleColumns !== undefined ? { visibleColumns } : {}),
      ...(columnOrder !== undefined ? { columnOrder } : {}),
      ...(density !== undefined ? { density } : {}),
      ...(compactMode !== undefined ? { compactMode } : {}),
    };
  }

  const normalized: NormalizedTablePreferencesV1 = {
    version: 1,
    tables: normalizedTables,
  };
  const serialized = JSON.stringify(normalized);
  if (new TextEncoder().encode(serialized).byteLength > MAX_TABLE_PREFS_BYTES) {
    return { ok: false, message: 'Table preferences payload exceeds 8KB maximum size.' };
  }
  return { ok: true, value: normalized, serialized };
}

function cleanMultilineText(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  if (!MULTILINE_SAFE_RE.test(value)) return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

function validateAndNormalizeConfigValue(
  configKey: string,
  value: unknown,
):
  | { readonly ok: true; readonly normalized: unknown; readonly serialized: string; readonly requiresPremiumInvoice: boolean }
  | { readonly ok: false; readonly message: string } {
  if (configKey === BUSINESS_PROFILE_V1_KEY) {
    const checked = normalizeHisabiqBusinessProfileV1(value);
    if (!checked.ok) return { ok: false, message: checked.message };
    return {
      ok: true,
      normalized: checked.value,
      serialized: JSON.stringify(checked.value),
      requiresPremiumInvoice: false,
    };
  }

  if (configKey === INVOICE_PROFILE_KEY) {
    try {
      const normalized = normalizeInvoiceProfile(value);
      const requiresPremiumInvoice =
        normalized.template !== 'Standard' || normalized.paper === 'Business Pad';
      return {
        ok: true,
        normalized,
        serialized: JSON.stringify(normalized),
        requiresPremiumInvoice,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : 'Invalid invoice studio profile.',
      };
    }
  }

  if (configKey === INVOICE_DESIGN_V2_KEY) {
    const checked = normalizeHisabiqInvoiceDesignV2(value);
    if (!checked.ok) return { ok: false, message: checked.message };
    return {
      ok: true,
      normalized: checked.value,
      serialized: JSON.stringify(checked.value),
      requiresPremiumInvoice: isPremiumHisabiqInvoiceDesign(checked.value),
    };
  }

  if (configKey === DASHBOARD_LAYOUT_V1_KEY) {
    const checked = normalizeHisabiqDashboardLayoutV1(value);
    if (!checked.ok) return { ok: false, message: checked.message };
    return {
      ok: true,
      normalized: checked.value,
      serialized: JSON.stringify(checked.value),
      requiresPremiumInvoice: false,
    };
  }

  if (configKey === TABLE_PREFERENCES_V1_KEY) {
    const checked = normalizeTablePreferencesV1(value);
    if (!checked.ok) return { ok: false, message: checked.message };
    return {
      ok: true,
      normalized: checked.value,
      serialized: checked.serialized,
      requiresPremiumInvoice: false,
    };
  }

  if (configKey === 'Shop Name') {
    const clean = cleanText(value, 1, 120);
    if (!clean) return { ok: false, message: 'Shop Name must be 1–120 plain characters.' };
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }
  if (configKey === 'Shop Address') {
    const clean = cleanMultilineText(value, 0, 300);
    if (clean === null) return { ok: false, message: 'Shop Address must be at most 300 characters.' };
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }
  if (configKey === 'Shop Phone') {
    const clean = cleanText(value, 0, 40);
    if (clean === null) return { ok: false, message: 'Shop Phone must be at most 40 plain characters.' };
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }
  if (configKey === 'Receipt Footer') {
    const clean = cleanMultilineText(value, 0, 500);
    if (clean === null) return { ok: false, message: 'Receipt Footer must be at most 500 characters.' };
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }
  if (configKey === 'Invoice Footer') {
    const clean = cleanMultilineText(value, 0, 2000);
    if (clean === null) return { ok: false, message: 'Invoice Footer must be at most 2000 characters.' };
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }
  if (configKey === 'Language') {
    if (typeof value !== 'string' || !ALLOWED_LANGUAGES.has(value.trim())) {
      return { ok: false, message: 'Language must be en, bn, mixed, English, Bangla, or English + বাংলা.' };
    }
    const clean = value.trim();
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }
  if (configKey === 'Theme') {
    if (typeof value !== 'string' || !ALLOWED_THEMES.has(value.trim().toLowerCase())) {
      return { ok: false, message: 'Theme must be light, dark, or system.' };
    }
    const clean = value.trim().toLowerCase();
    return { ok: true, normalized: clean, serialized: clean, requiresPremiumInvoice: false };
  }

  return { ok: false, message: 'Unsupported configuration key.' };
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function resolveAdminTotpSecret(
  db: D1DatabaseLike,
  env: Partial<OwnerWorkerEnv> | Record<string, unknown> | null | undefined,
): Promise<string | null> {
  try {
    const record = await readBrowserAdminFactorRecord({
      CONTROL_DB: db,
      PLATFORM_FACTOR_ENCRYPTION_KEY:
        typeof env?.PLATFORM_FACTOR_ENCRYPTION_KEY === 'string'
          ? env.PLATFORM_FACTOR_ENCRYPTION_KEY
          : undefined,
    });
    if (record?.secret && HEX_TOTP_SECRET_RE.test(record.secret)) {
      return record.secret.toLowerCase();
    }
  } catch {
    // Fall back to PLATFORM_TOTP_SECRET when browser factor table is not enrolled.
  }
  const envSecret = env?.PLATFORM_TOTP_SECRET;
  if (typeof envSecret === 'string' && HEX_TOTP_SECRET_RE.test(envSecret.trim())) {
    return envSecret.trim().toLowerCase();
  }
  return null;
}

/** Control D1 helper: parameter literally named `db` for M03 Run 2 await audit. */
async function verifyActiveSupportSessionInControlDb(
  db: D1DatabaseLike,
  {
    shopId,
    sessionId,
    adminSubject,
    adminSessionHash,
    nowMs,
  }: {
    readonly shopId: string;
    readonly sessionId: string;
    readonly adminSubject: string;
    readonly adminSessionHash: string;
    readonly nowMs: number;
  },
): Promise<ActiveSessionCheckResult> {
  const session = await db
    .prepare(`
      SELECT session_id, shop_id, request_id, access_mode, owner_visible,
             actor_subject, admin_session_hash, expires_at_ms, ended_at_ms
      FROM saas_support_sessions
      WHERE session_id = ?
      LIMIT 1
    `)
    .bind(sessionId)
    .first<SupportSessionDbRow>();

  if (!session) {
    return {
      ok: false,
      status: 'forbidden',
      code: 'SUPPORT_SESSION_REQUIRED',
      message: 'An active support session is required before assisted config edits.',
    };
  }
  if (
    session.admin_session_hash !== adminSessionHash ||
    session.actor_subject !== adminSubject
  ) {
    return {
      ok: false,
      status: 'forbidden',
      code: 'SUPPORT_SESSION_FORBIDDEN',
      message: 'Support session does not belong to the active Super Admin session.',
    };
  }
  if (session.shop_id !== shopId) {
    return {
      ok: false,
      status: 'forbidden',
      code: 'SUPPORT_SESSION_SHOP_MISMATCH',
      message: 'Support session does not match the target shop.',
    };
  }
  if (session.ended_at_ms !== null || Number(session.expires_at_ms) <= nowMs) {
    return {
      ok: false,
      status: 'conflict',
      code: 'SUPPORT_SESSION_INACTIVE',
      message: 'Support session has ended or expired.',
    };
  }

  if (session.access_mode === 'OWNER_APPROVED') {
    const accessRow = await db
      .prepare('SELECT enabled FROM platform_shop_owner_access WHERE shop_id = ? LIMIT 1')
      .bind(shopId)
      .first<{ readonly enabled?: number }>();
    if (accessRow && Number(accessRow.enabled) === 0) {
      return {
        ok: false,
        status: 'conflict',
        code: 'SHOP_SECURITY_FROZEN',
        message: 'Shop is security-frozen; Super Admin TOTP override session is required.',
      };
    }
    if (!session.request_id) {
      return {
        ok: false,
        status: 'conflict',
        code: 'SUPPORT_REQUEST_REVOKED',
        message: 'Owner support approval request is missing or revoked.',
      };
    }
    const reqRow = await db
      .prepare(`
        SELECT status, revoked_at_ms
        FROM saas_support_access_requests
        WHERE request_id = ? AND shop_id = ?
        LIMIT 1
      `)
      .bind(session.request_id, shopId)
      .first<{ readonly status?: string; readonly revoked_at_ms?: number | null }>();
    if (!reqRow || reqRow.status === 'REVOKED' || reqRow.revoked_at_ms != null) {
      return {
        ok: false,
        status: 'conflict',
        code: 'SUPPORT_REQUEST_REVOKED',
        message: 'Owner revoked support access; assisted config edit is no longer permitted.',
      };
    }
  }

  const billing = await db
    .prepare('SELECT owner_account_id FROM saas_shop_billing_state WHERE shop_id = ? LIMIT 1')
    .bind(shopId)
    .first<{ readonly owner_account_id?: string | null }>();

  return {
    ok: true,
    session,
    ownerAccountId: billing?.owner_account_id ?? null,
  };
}

/** Control D1 helper: claim a TOTP attempt bounded to max 5 attempts / 60s. */
async function claimSupportTotpAttempt(
  db: D1DatabaseLike,
  adminSessionHash: string,
  nowMs: number,
  adminFromSql: string = CURRENT_PLATFORM_ADMIN_FROM,
): Promise<boolean> {
  const attemptId = crypto.randomUUID();
  const row = await db
    .prepare(`
      INSERT INTO saas_support_totp_attempts(attempt_id, admin_session_hash, attempted_at_ms)
      SELECT ?, ?, ? ${adminFromSql}
        AND (
          SELECT COUNT(*) FROM saas_support_totp_attempts
          WHERE admin_session_hash = ? AND attempted_at_ms > ? - 60000
        ) < 5
      RETURNING attempt_id
    `)
    .bind(attemptId, adminSessionHash, nowMs, adminSessionHash, adminSessionHash, nowMs)
    .first<{ readonly attempt_id?: string }>();
  return Boolean(row?.attempt_id);
}

/** Control D1 helper: atomically enforce TOTP step anti-replay + active session + immutable audit log. */
async function commitSupportConfigAudit(
  db: D1DatabaseLike,
  {
    auditId,
    ownerAccountId,
    shopId,
    session,
    adminSessionHash,
    matchedStep,
    currentStep,
    detailsJson,
    nowMs,
    adminFromSql = CURRENT_PLATFORM_ADMIN_FROM,
  }: {
    readonly auditId: string;
    readonly ownerAccountId: string | null;
    readonly shopId: string;
    readonly session: SupportSessionDbRow;
    readonly adminSessionHash: string;
    readonly matchedStep: number;
    readonly currentStep: number;
    readonly detailsJson: string;
    readonly nowMs: number;
    readonly adminFromSql?: string;
  },
): Promise<{ readonly ok: true; readonly auditId: string } | { readonly ok: false; readonly replayed: boolean }> {
  const isOwnerApproved = session.access_mode === 'OWNER_APPROVED';
  const ownerApprovedGuards = isOwnerApproved
    ? `AND NOT EXISTS(
         SELECT 1 FROM platform_shop_owner_access oa
         WHERE oa.shop_id = ? AND oa.enabled = 0
       )
       AND EXISTS(
         SELECT 1 FROM saas_support_access_requests r
         WHERE r.request_id = ? AND r.shop_id = ?
           AND r.status <> 'REVOKED' AND r.revoked_at_ms IS NULL
       )`
    : '';

  const binds: unknown[] = [
    auditId,
    ownerAccountId,
    shopId,
    session.session_id,
    detailsJson,
    nowMs,
    adminSessionHash,
    matchedStep,
    currentStep - 1,
    currentStep,
    matchedStep,
    matchedStep,
    matchedStep,
    session.session_id,
    shopId,
    adminSessionHash,
    nowMs,
  ];
  if (isOwnerApproved) {
    binds.push(shopId, session.request_id, shopId);
  }

  try {
    const inserted = await db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SUPPORT_CONFIG_EDIT', 'SUPPORT_CONFIG', ?, ?, ?
        ${adminFromSql}
          AND ? BETWEEN ? AND ?
          AND NOT EXISTS(
            SELECT 1 FROM platform_admin_sessions p_sess
            WHERE p_sess.singleton = 1 AND p_sess.otp_step >= ?
          )
          AND NOT EXISTS(
            SELECT 1 FROM saas_support_sessions ss
            WHERE ss.actor_subject = f.subject AND ss.totp_otp_step >= ?
          )
          AND NOT EXISTS(
            SELECT 1 FROM saas_audit_log al
            WHERE al.actor_type = 'ADMIN'
              AND al.actor_id = f.subject
              AND al.action IN (
                'SUPPORT_CONFIG_EDIT',
                'TEAM_STAFF_INVITE',
                'TEAM_ROLE_UPDATE',
                'TEAM_STATUS_UPDATE',
                'TEAM_TOTP_RESET',
                'TEAM_STAFF_ENROLL'
              )
              AND CAST(json_extract(al.details_json, '$.totpOtpStep') AS INTEGER) >= ?
          )
          AND EXISTS(
            SELECT 1 FROM saas_support_sessions s
            WHERE s.session_id = ? AND s.shop_id = ?
              AND s.admin_session_hash = ? AND s.ended_at_ms IS NULL AND s.expires_at_ms > ?
          )
          ${ownerApprovedGuards}
        RETURNING id
      `)
      .bind(...binds)
      .first<{ readonly id?: string }>();

    if (!inserted?.id) {
      return { ok: false, replayed: true };
    }
    return { ok: true, auditId: inserted.id };
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      return { ok: false, replayed: true };
    }
    throw err;
  }
}

/** Control D1 helper: append best-effort compensating failure audit row when Shop D1 write fails. */
async function appendSupportConfigFailureAudit(
  db: D1DatabaseLike,
  {
    ownerAccountId,
    shopId,
    sessionId,
    adminSessionHash,
    originalAuditId,
    configKey,
    accessMode,
    ownerVisible,
    failureReason,
    nowMs,
    adminFromSql = CURRENT_PLATFORM_ADMIN_FROM,
  }: {
    readonly ownerAccountId: string | null;
    readonly shopId: string;
    readonly sessionId: string;
    readonly adminSessionHash: string;
    readonly originalAuditId: string;
    readonly configKey: string;
    readonly accessMode: string;
    readonly ownerVisible: boolean;
    readonly failureReason: string;
    readonly nowMs: number;
    readonly adminFromSql?: string;
  },
): Promise<string | null> {
  const failureAuditId = crypto.randomUUID();
  const detailsJson = JSON.stringify({
    originalAuditId,
    configKey,
    sessionId,
    accessMode,
    ownerVisible,
    failureReason,
  });
  try {
    const row = await db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'SUPPORT_CONFIG_EDIT_FAILED', 'SUPPORT_CONFIG', ?, ?, ?
        ${adminFromSql}
        RETURNING id
      `)
      .bind(failureAuditId, ownerAccountId, shopId, sessionId, detailsJson, nowMs, adminSessionHash)
      .first<{ readonly id?: string }>();
    return row?.id ?? null;
  } catch {
    return null;
  }
}

/** Shop D1 helper: parameter literally named `db` for M03 Run 2 await audit. Reads ONLY allowlisted keys. */
async function readAllowedShopSettings(
  db: D1DatabaseLike,
  keys: readonly string[],
): Promise<Record<string, string>> {
  const placeholders = keys.map(() => '?').join(', ');
  const res = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
    .bind(...keys)
    .all<SettingRow>();
  const map: Record<string, string> = Object.create(null);
  for (const row of res?.results ?? []) {
    if (
      row &&
      typeof row.key === 'string' &&
      typeof row.value === 'string' &&
      ALLOWED_KEY_SET.has(row.key)
    ) {
      map[row.key] = row.value;
    }
  }
  return map;
}

/** Shop D1 helper: reads a single allowlisted setting value before updating. */
async function readSingleAllowedShopSetting(
  db: D1DatabaseLike,
  configKey: string,
): Promise<string | null> {
  if (!ALLOWED_KEY_SET.has(configKey)) return null;
  const row = await db
    .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
    .bind(configKey)
    .first<{ readonly value?: string }>();
  return typeof row?.value === 'string' ? row.value : null;
}

/**
 * Shop D1 helper: single-row guarded UPSERT anchored directly to physical `shop_identity`.
 * ZERO SQL DELETE statements anywhere in this file.
 */
async function upsertAllowedShopSettingWithIdentityGuard(
  db: D1DatabaseLike,
  expected: {
    readonly shopId: string;
    readonly databaseId: string;
    readonly databaseMarker: string;
  },
  configKey: string,
  serializedValue: string,
): Promise<boolean> {
  if (!ALLOWED_KEY_SET.has(configKey)) return false;
  const row = await db
    .prepare(`
      INSERT INTO settings(key, value)
      SELECT ?, ?
      WHERE EXISTS(
        SELECT 1 FROM shop_identity
        WHERE singleton = 1 AND shop_id = ? AND database_id = ? AND database_marker = ?
      )
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
      WHERE EXISTS(
        SELECT 1 FROM shop_identity
        WHERE singleton = 1 AND shop_id = ? AND database_id = ? AND database_marker = ?
      )
      RETURNING key
    `)
    .bind(
      configKey,
      serializedValue,
      expected.shopId,
      expected.databaseId,
      expected.databaseMarker,
      expected.shopId,
      expected.databaseId,
      expected.databaseMarker,
    )
    .first<{ readonly key?: string }>();
  return row?.key === configKey;
}

function summarizeAfterValue(configKey: string, serializedValue: string): string {
  const preview = serializedValue.length > 160
    ? `${serializedValue.slice(0, 157)}...`
    : serializedValue;
  return `${configKey} (${serializedValue.length} chars): ${preview}`;
}

/** 1. Read ONLY allowlisted non-financial Shop D1 config entries under an active support session. */
export async function readSupportSafeConfig(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    sessionId,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const controlDb = env?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  if (!isUuid(shopId) || !isUuid(sessionId)) {
    return { status: 'invalid', message: 'Valid shopId and sessionId are required.' };
  }

  const sessionCheck = await verifyActiveSupportSessionInControlDb(controlDb, {
    shopId,
    sessionId,
    adminSubject: admin.subject,
    adminSessionHash: admin.sessionHash,
    nowMs: ts,
  });
  if (!sessionCheck.ok) {
    return {
      status: sessionCheck.status,
      code: sessionCheck.code,
      message: sessionCheck.message,
    };
  }

  const scope = await resolveVerifiedSupportShopScope(env, shopId);
  if (!scope) {
    return {
      status: 'forbidden',
      code: 'SHOP_SCOPE_VERIFICATION_FAILED',
      message: 'Verified physical shop database scope could not be confirmed.',
    };
  }

  const rawMap = await readAllowedShopSettings(scope.shopDb, SUPPORT_CONFIG_ALLOWED_KEYS);
  const ent = await readShopEntitlementsFromControlDb(controlDb, shopId, { nowMs: ts });

  const configs: Record<string, unknown> = {
    [BUSINESS_PROFILE_V1_KEY]: rawMap[BUSINESS_PROFILE_V1_KEY]
      ? safeJsonParse<unknown>(rawMap[BUSINESS_PROFILE_V1_KEY], null)
      : null,
    [INVOICE_PROFILE_KEY]: rawMap[INVOICE_PROFILE_KEY]
      ? safeJsonParse<unknown>(rawMap[INVOICE_PROFILE_KEY], null)
      : null,
    [INVOICE_DESIGN_V2_KEY]: rawMap[INVOICE_DESIGN_V2_KEY]
      ? safeJsonParse<unknown>(rawMap[INVOICE_DESIGN_V2_KEY], null)
      : null,
    [DASHBOARD_LAYOUT_V1_KEY]: rawMap[DASHBOARD_LAYOUT_V1_KEY]
      ? safeJsonParse<unknown>(rawMap[DASHBOARD_LAYOUT_V1_KEY], null)
      : null,
    [TABLE_PREFERENCES_V1_KEY]: rawMap[TABLE_PREFERENCES_V1_KEY]
      ? safeJsonParse<unknown>(rawMap[TABLE_PREFERENCES_V1_KEY], null)
      : null,
  };
  for (const scalarKey of SUPPORT_SAFE_DISPLAY_SCALAR_KEYS) {
    configs[scalarKey] = rawMap[scalarKey] ?? '';
  }

  return {
    status: 'ok',
    shopId,
    sessionId,
    accessMode: sessionCheck.session.access_mode,
    ownerVisible: Number(sessionCheck.session.owner_visible) === 1,
    premiumInvoiceUnlocked: ent.tableReady ? Boolean(ent.premiumInvoiceUnlocked) : false,
    allowedKeys: [...SUPPORT_CONFIG_ALLOWED_KEYS],
    allowedTableIds: [...ALLOWED_TABLE_VIEW_IDS],
    configs,
  };
}

/** 2. Update a single allowlisted non-financial Shop D1 config entry with live Super Admin TOTP + audit. */
export async function updateSupportSafeConfig(
  env: Partial<OwnerWorkerEnv> | null | undefined,
  sessionToken: unknown,
  {
    shopId,
    sessionId,
    configKey,
    value,
    reason,
    totpCode = '',
    operationId = null,
    action = undefined,
    operation = undefined,
    domain = undefined,
    table = undefined,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const controlDb = env?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function') {
    return { status: 'unavailable' };
  }
  const admin = await requirePlatformSaasAdmin(controlDb, sessionToken);
  if (!admin) return { status: 'denied' };

  // Hard non-financial & zero-delete wall BEFORE touching TOTP throttle or Shop D1
  const classified = classifySupportConfigTarget({
    configKey,
    action,
    operation,
    domain,
    table,
  });
  if (!classified.allowed) {
    return {
      status: 'forbidden',
      code: classified.code ?? 'SUPPORT_FINANCIAL_OR_DELETE_FORBIDDEN',
      message: classified.message ?? SUPPORT_FINANCIAL_OR_DELETE_ERROR_MESSAGE,
    };
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanKey = (configKey as string).trim();
  const cleanReason = cleanText(reason, 8, 250);
  if (!isUuid(shopId) || !isUuid(sessionId) || !cleanReason) {
    return {
      status: 'invalid',
      message: 'Valid shopId, sessionId, and reason (8–250 chars) are required.',
    };
  }

  let cleanOperationId: string | null = null;
  if (operationId !== null && operationId !== undefined && operationId !== '') {
    if (typeof operationId !== 'string' || !OPERATION_ID_RE.test(operationId.trim())) {
      return { status: 'invalid', message: 'Invalid operationId format.' };
    }
    cleanOperationId = operationId.trim();
  }

  const sessionCheck = await verifyActiveSupportSessionInControlDb(controlDb, {
    shopId,
    sessionId,
    adminSubject: admin.subject,
    adminSessionHash: admin.sessionHash,
    nowMs: ts,
  });
  if (!sessionCheck.ok) {
    return {
      status: sessionCheck.status,
      code: sessionCheck.code,
      message: sessionCheck.message,
    };
  }

  const validated = validateAndNormalizeConfigValue(cleanKey, value);
  if (!validated.ok) {
    return { status: 'invalid', message: validated.message };
  }

  const scope = await resolveVerifiedSupportShopScope(env, shopId);
  if (!scope) {
    return {
      status: 'forbidden',
      code: 'SHOP_SCOPE_VERIFICATION_FAILED',
      message: 'Verified physical shop database scope could not be confirmed.',
    };
  }

  if (validated.requiresPremiumInvoice) {
    const ent = await readShopEntitlementsFromControlDb(controlDb, shopId, { nowMs: ts });
    if (!ent.tableReady || !ent.premiumInvoiceUnlocked) {
      return {
        status: 'forbidden',
        code: 'PREMIUM_INVOICE_ENTITLEMENT_REQUIRED',
        message: 'Premium invoice designs, custom colors, and Business Pad require an active invoices.premium grant for this shop.',
      };
    }
  }

  // TOTP throttling (max 5 attempts / 60s -> 429)
  const claimed = await claimSupportTotpAttempt(controlDb, admin.sessionHash, ts, admin.fromSql);
  if (!claimed) {
    const stillAdmin = await requirePlatformSaasAdmin(controlDb, sessionToken);
    if (!stillAdmin) return { status: 'denied' };
    return {
      status: 'rate-limited',
      code: 'TOTP_RATE_LIMITED',
      message: 'Too many TOTP verification attempts. Try again in a minute.',
    };
  }

  if (typeof totpCode !== 'string' || !TOTP_CODE_RE.test(totpCode.trim())) {
    return {
      status: 'totp-denied',
      code: 'TOTP_CODE_REQUIRED',
      message: 'Valid 6-digit Super Admin TOTP verification code is required.',
    };
  }

  const secret = await resolveAdminTotpSecret(
    controlDb,
    env && typeof env === 'object' ? (env as Record<string, unknown>) : null,
  );
  if (!secret) {
    return {
      status: 'totp-denied',
      code: 'TOTP_FACTOR_UNAVAILABLE',
      message: 'Super Admin TOTP factor is unavailable.',
    };
  }

  const currentStep = Math.floor(ts / 30_000);
  const matchedStep = await matchingStep(secret, totpCode.trim(), currentStep);
  if (matchedStep === null) {
    return {
      status: 'totp-denied',
      code: 'TOTP_CODE_INVALID',
      message: 'Invalid Super Admin TOTP verification code.',
    };
  }

  // Read current Shop D1 value (read-only) to compute immutable beforeHash for audit log
  const beforeRaw = await readSingleAllowedShopSetting(scope.shopDb, cleanKey);
  const beforeHash = await sha256Hex(beforeRaw ?? '');
  const afterSummary = summarizeAfterValue(cleanKey, validated.serialized);
  const ownerVisible = Number(sessionCheck.session.owner_visible) === 1;
  const auditId = await deriveAdminTotpStepAuditUuid(admin.subject, matchedStep);

  const auditDetailsJson = JSON.stringify({
    configKey: cleanKey,
    sessionId,
    accessMode: sessionCheck.session.access_mode,
    ownerVisible,
    reason: cleanReason,
    totpOtpStep: matchedStep,
    beforeHash,
    afterSummary,
    ...(cleanOperationId ? { operationId: cleanOperationId } : {}),
  });

  // Atomically commit immutable audit row + enforce monotonic & PK TOTP step anti-replay BEFORE writing Shop D1
  const auditCommit = await commitSupportConfigAudit(controlDb, {
    auditId,
    ownerAccountId: sessionCheck.ownerAccountId,
    shopId,
    session: sessionCheck.session,
    adminSessionHash: admin.sessionHash,
    matchedStep,
    currentStep,
    detailsJson: auditDetailsJson,
    nowMs: ts,
    adminFromSql: admin.fromSql,
  });

  if (!auditCommit.ok) {
    const stillAdmin = await requirePlatformSaasAdmin(controlDb, sessionToken);
    if (!stillAdmin) return { status: 'denied' };
    const recheck = await verifyActiveSupportSessionInControlDb(controlDb, {
      shopId,
      sessionId,
      adminSubject: admin.subject,
      adminSessionHash: admin.sessionHash,
      nowMs: ts,
    });
    if (!recheck.ok) {
      return { status: recheck.status, code: recheck.code, message: recheck.message };
    }
    return {
      status: 'totp-denied',
      code: 'TOTP_CODE_REPLAYED',
      message: 'This TOTP code has already been used. Wait for the next 30-second code.',
    };
  }

  // Upsert ONLY the single validated allowlisted setting row anchored to physical shop_identity
  let saved = false;
  try {
    saved = await upsertAllowedShopSettingWithIdentityGuard(
      scope.shopDb,
      {
        shopId: scope.shopId,
        databaseId: scope.databaseId,
        databaseMarker: scope.databaseMarker,
      },
      cleanKey,
      validated.serialized,
    );
  } catch {
    await appendSupportConfigFailureAudit(controlDb, {
      ownerAccountId: sessionCheck.ownerAccountId,
      shopId,
      sessionId,
      adminSessionHash: admin.sessionHash,
      originalAuditId: auditCommit.auditId,
      configKey: cleanKey,
      accessMode: sessionCheck.session.access_mode,
      ownerVisible,
      failureReason: 'SHOP_D1_WRITE_ERROR',
      nowMs: ts,
      adminFromSql: admin.fromSql,
    });
    return {
      status: 'unavailable',
      code: 'SHOP_CONFIG_WRITE_FAILED',
      message: 'Shop configuration write failed; failure has been recorded in platform audit.',
      originalAuditId: auditCommit.auditId,
    };
  }

  if (!saved) {
    await appendSupportConfigFailureAudit(controlDb, {
      ownerAccountId: sessionCheck.ownerAccountId,
      shopId,
      sessionId,
      adminSessionHash: admin.sessionHash,
      originalAuditId: auditCommit.auditId,
      configKey: cleanKey,
      accessMode: sessionCheck.session.access_mode,
      ownerVisible,
      failureReason: 'SHOP_IDENTITY_MISMATCH',
      nowMs: ts,
      adminFromSql: admin.fromSql,
    });
    return {
      status: 'forbidden',
      code: 'SHOP_SCOPE_VERIFICATION_FAILED',
      message: 'Physical shop_identity verification failed during config write.',
    };
  }

  return {
    status: 'updated',
    shopId,
    sessionId,
    configKey: cleanKey,
    value: validated.normalized,
    auditId: auditCommit.auditId,
    accessMode: sessionCheck.session.access_mode,
    ownerVisible,
  };
}
