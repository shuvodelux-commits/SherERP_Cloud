/**
 * M09 Owner SMS Alerts, Templates & Outbox Log Shop D1 Adapter (M13-DB2 TypeScript).
 *
 * - Persists non-secret SMS preferences & Bangla/English templates in `settings`
 *   under key `HisabIQ SMS Config v1` (never stores gateway API keys in D1).
 * - Persists per-shop SMS outbox & delivery logs in `owner_sms_logs` (migration
 *   `0037_owner_sms_logs.sql`), with lazy table ensure for zero-downtime operation
 *   on existing shops prior to manual migration apply.
 * - Enforces SQL-time `shop_identity` + (`shop_owner_write_grant` or active
 *   Staff session) write authority via `resolveOwnerOrStaffAuthContext`.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import {
  resolveOwnerOrStaffAuthContext,
  type BatchCapableShopD1Database,
  type OwnerOrStaffWriteScopeLike,
} from './m03-owner-sql-auth.ts';
import { nextOwnerRecordId } from './m03-owner-record-id.ts';

export const SMS_CONFIG_V1_KEY = 'HisabIQ SMS Config v1' as const;

export const SMS_ALERT_TYPE_IDS = Object.freeze([
  'customer_due',
  'customer_overdue',
  'borrower_due',
  'lender_repayment',
  'supplier_payment',
  'payment_received',
] as const);

export type SmsAlertTypeId = (typeof SMS_ALERT_TYPE_IDS)[number];

export const SMS_PROVIDER_IDS = Object.freeze([
  'none',
  'ssl_wireless',
  'bulksmsbd',
  'greenweb',
  'alpha_sms',
  'custom_http',
] as const);

export type SmsProviderId = (typeof SMS_PROVIDER_IDS)[number];

export const SMS_DELIVERY_STATUSES = Object.freeze([
  'queued_provider_pending',
  'sent_via_gateway',
  'sent_via_phone',
  'copied',
  'failed',
] as const);

export type SmsDeliveryStatus = (typeof SMS_DELIVERY_STATUSES)[number];

export interface SmsTemplatePair {
  readonly en: string;
  readonly bn: string;
}

export type OwnerSmsTemplates = Record<SmsAlertTypeId, SmsTemplatePair>;

export interface OwnerSmsAutoReminders {
  readonly customerDue: boolean;
  readonly customerOverdue: boolean;
  readonly borrowerDue: boolean;
  readonly lenderDue: boolean;
  readonly supplierPayment: boolean;
  readonly paymentReceived: boolean;
}

export interface OwnerSmsConfigV1 {
  readonly providerId: SmsProviderId;
  readonly senderId: string;
  readonly defaultLanguage: 'bn' | 'en';
  readonly overdueDays: number;
  readonly autoReminders: OwnerSmsAutoReminders;
  readonly templates: OwnerSmsTemplates;
}

export type NormalizeOwnerSmsConfigResult =
  | { readonly ok: true; readonly value: OwnerSmsConfigV1 }
  | { readonly ok: false; readonly message: string };

export interface OwnerSmsSegmentCount {
  readonly chars: number;
  readonly encoding: 'GSM-7' | 'UCS-2';
  readonly perSegment: number;
  readonly segments: number;
}

export type ValidateOwnerSmsRequestFieldsResult =
  | { readonly ok: false; readonly message: string }
  | {
      readonly ok: true;
      readonly partyId: string;
      readonly partyName: string;
      readonly rawPhone: string;
      readonly message: string;
      readonly operationId: string | null;
    };

export interface OwnerSmsLogEntry {
  readonly id: string;
  readonly createdAt: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly role: string;
  readonly phone: string | null;
  readonly alertType: string;
  readonly language: 'bn' | 'en';
  readonly message: string;
  readonly segments: number;
  readonly encoding: 'GSM-7' | 'UCS-2';
  readonly status: string;
  readonly providerId: string;
  readonly providerMessageId?: string;
  readonly error?: string;
  readonly actorId?: string;
}

export interface SaveOwnerSmsSettingsResult {
  readonly status: 'saved' | 'invalid' | 'denied';
  readonly message?: string;
  readonly config?: OwnerSmsConfigV1;
}

export interface RecordOwnerSmsLogOptions {
  readonly token?: unknown;
  readonly ownerSubject?: unknown;
  readonly isStaff?: boolean;
  readonly payload?: unknown;
  readonly nowMs?: number;
}

export interface RecordOwnerSmsLogResult {
  readonly status: 'created' | 'replayed' | 'invalid' | 'denied';
  readonly message?: string;
  readonly entry?: OwnerSmsLogEntry;
}

export interface ClearOwnerSmsLogsResult {
  readonly status: 'cleared' | 'denied';
  readonly cleared?: number;
}

interface TableExistsRow {
  readonly ok?: number;
}

interface AllowedGateRow {
  readonly allowed?: number;
}

interface SettingValueRow {
  readonly value?: unknown;
}

interface SmsLogDbRow {
  readonly log_id: string;
  readonly party_id?: string | null;
  readonly party_name: string;
  readonly party_role: string;
  readonly phone?: string | null;
  readonly alert_type: string;
  readonly language: string;
  readonly message_text: string;
  readonly segments?: number | null;
  readonly encoding: string;
  readonly delivery_status: string;
  readonly provider_id?: string | null;
  readonly provider_message_id?: string | null;
  readonly error_text?: string | null;
  readonly actor_id?: string | null;
  readonly created_at_ms?: number | null;
}

interface BatchRunResultLike extends D1QueryResultLike {
  readonly meta?: { readonly changes?: number };
}

const VALID_ALERT_TYPES = new Set<string>(SMS_ALERT_TYPE_IDS);
const VALID_PROVIDERS = new Set<string>(SMS_PROVIDER_IDS);
const VALID_STATUSES = new Set<string>(SMS_DELIVERY_STATUSES);
const VALID_ROLES = new Set([
  'Customer',
  'Borrower',
  'Lender',
  'Supplier',
  'Vendor',
  'Owner',
  'Payee',
]);
const OP_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SENDER_RE = /^[A-Za-z0-9 ._-]{0,20}$/;
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const GSM7_RE = /^[\r\n\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà]*$/;

const ENSURE_SMS_LOGS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS owner_sms_logs (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  log_id TEXT NOT NULL UNIQUE CHECK(length(log_id) BETWEEN 8 AND 48),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  party_id TEXT NOT NULL DEFAULT '' CHECK(length(party_id) <= 64),
  party_name TEXT NOT NULL CHECK(length(trim(party_name)) BETWEEN 1 AND 180),
  party_role TEXT NOT NULL DEFAULT 'Customer'
    CHECK(party_role IN ('Customer','Borrower','Lender','Supplier','Vendor','Owner','Payee')),
  phone TEXT NOT NULL DEFAULT '' CHECK(length(phone) <= 24),
  alert_type TEXT NOT NULL DEFAULT 'customer_due'
    CHECK(alert_type IN (
      'customer_due','customer_overdue','borrower_due',
      'lender_repayment','supplier_payment','payment_received'
    )),
  language TEXT NOT NULL DEFAULT 'bn' CHECK(language IN ('bn','en')),
  message_text TEXT NOT NULL CHECK(length(trim(message_text)) BETWEEN 1 AND 800),
  segments INTEGER NOT NULL DEFAULT 1 CHECK(segments BETWEEN 1 AND 20),
  encoding TEXT NOT NULL DEFAULT 'UCS-2' CHECK(encoding IN ('GSM-7','UCS-2')),
  delivery_status TEXT NOT NULL DEFAULT 'queued_provider_pending'
    CHECK(delivery_status IN (
      'queued_provider_pending','sent_via_gateway','sent_via_phone','copied','failed'
    )),
  provider_id TEXT NOT NULL DEFAULT 'none' CHECK(length(provider_id) <= 32),
  provider_message_id TEXT NOT NULL DEFAULT '' CHECK(length(provider_message_id) <= 128),
  error_text TEXT NOT NULL DEFAULT '' CHECK(length(error_text) <= 240),
  actor_id TEXT NOT NULL DEFAULT '' CHECK(length(actor_id) <= 128),
  is_cleared INTEGER NOT NULL DEFAULT 0 CHECK(is_cleared IN (0, 1)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT`;

const ENSURE_SMS_LOGS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_owner_sms_logs_active_time
  ON owner_sms_logs(is_cleared, created_at_ms DESC, sequence DESC)`;

function cleanText(value: unknown, maxLen: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  return cleaned.length <= maxLen ? cleaned : cleaned.slice(0, maxLen);
}

function toLatinDigits(raw: string): string {
  return raw.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

export function normalizeOwnerSmsPhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const cleaned = toLatinDigits(raw).trim().replace(/[\s\-()]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(cleaned)) {
    return cleaned.startsWith('+') ? cleaned : `+${cleaned}`;
  }
  if (/^01[3-9]\d{8}$/.test(cleaned)) {
    return `+88${cleaned}`;
  }
  if (/^1[3-9]\d{8}$/.test(cleaned)) {
    return `+880${cleaned}`;
  }
  return null;
}

export function countOwnerSmsSegments(message: unknown): OwnerSmsSegmentCount {
  const text = typeof message === 'string' ? message : '';
  const chars = text.length;
  const isGsm = GSM7_RE.test(text);
  const encoding: 'GSM-7' | 'UCS-2' = isGsm ? 'GSM-7' : 'UCS-2';
  if (chars === 0) {
    return { chars: 0, encoding, perSegment: isGsm ? 160 : 70, segments: 0 };
  }
  const singleLimit = isGsm ? 160 : 70;
  const multiLimit = isGsm ? 153 : 67;
  if (chars <= singleLimit) {
    return { chars, encoding, perSegment: singleLimit, segments: 1 };
  }
  return {
    chars,
    encoding,
    perSegment: multiLimit,
    segments: Math.min(20, Math.ceil(chars / multiLimit)),
  };
}

export function defaultOwnerSmsTemplates(): OwnerSmsTemplates {
  return {
    customer_due: {
      en: 'Dear {{party}}, your current due at {{shop}} is BDT {{amount}} as of {{date}}. Please pay at your convenience. Call: {{phone}}',
      bn: 'প্রিয় {{party}}, {{date}} পর্যন্ত {{shop}}-এ আপনার বকেয়া {{amount}} টাকা। সুবিধামতো পরিশোধ করার অনুরোধ রইল। যোগাযোগ: {{phone}}',
    },
    customer_overdue: {
      en: 'Reminder from {{shop}}: Dear {{party}}, your overdue balance of BDT {{amount}} is pending. Kindly clear it soon. Contact: {{phone}}',
      bn: '{{shop}} থেকে স্মরণিকা: প্রিয় {{party}}, আপনার {{amount}} টাকা বকেয়া মেয়াদোত্তীর্ণ হয়েছে। অনুগ্রহ করে দ্রুত পরিশোধ করুন। ফোন: {{phone}}',
    },
    borrower_due: {
      en: 'Dear {{party}}, gentle reminder regarding your loan balance of BDT {{amount}} with {{shop}} as of {{date}}. Contact: {{phone}}',
      bn: 'প্রিয় {{party}}, {{date}} পর্যন্ত {{shop}}-এর কাছে আপনার ঋণের স্থিতি {{amount}} টাকা। সময়মতো পরিশোধের অনুরোধ রইল। ফোন: {{phone}}',
    },
    lender_repayment: {
      en: 'Dear {{party}}, update from {{shop}}: current lender balance is BDT {{amount}} as of {{date}}. Contact {{phone}} for settlement details.',
      bn: 'সম্মানিত {{party}}, {{shop}} থেকে আপডেট: {{date}} পর্যন্ত আপনার পাওনা ঋণ {{amount}} টাকা। বিস্তারিত জানতে যোগাযোগ: {{phone}}',
    },
    supplier_payment: {
      en: 'Dear {{party}}, {{shop}} records a supplier payable balance of BDT {{amount}} as of {{date}}. Contact: {{phone}}',
      bn: 'সম্মানিত {{party}}, {{date}} পর্যন্ত {{shop}}-এর হিসাবে আপনার পাওনা {{amount}} টাকা। যোগাযোগ: {{phone}}',
    },
    payment_received: {
      en: 'Thank you {{party}}! {{shop}} received your payment of BDT {{amount}} on {{date}}. Contact: {{phone}}',
      bn: 'ধন্যবাদ {{party}}! {{date}} তারিখে {{shop}}-এ আপনার {{amount}} টাকা জমা হয়েছে। যোগাযোগ: {{phone}}',
    },
  };
}

export function defaultOwnerSmsConfig(): OwnerSmsConfigV1 {
  return {
    providerId: 'none',
    senderId: '',
    defaultLanguage: 'bn',
    overdueDays: 15,
    autoReminders: {
      customerDue: true,
      customerOverdue: true,
      borrowerDue: true,
      lenderDue: false,
      supplierPayment: false,
      paymentReceived: true,
    },
    templates: defaultOwnerSmsTemplates(),
  };
}

export function normalizeOwnerSmsConfigV1(input: unknown): NormalizeOwnerSmsConfigResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Valid SMS configuration object is required.' };
  }
  const rec = input as Record<string, unknown>;
  const base = defaultOwnerSmsConfig();

  const providerId =
    rec.providerId !== undefined ? String(rec.providerId).trim().toLowerCase() : base.providerId;
  if (!VALID_PROVIDERS.has(providerId)) {
    return { ok: false, message: `Unsupported SMS provider: ${providerId || 'empty'}.` };
  }

  const senderId = rec.senderId !== undefined ? cleanText(rec.senderId, 20) : '';
  if (senderId === null || !SENDER_RE.test(senderId)) {
    return { ok: false, message: 'Sender ID must be 0–20 alphanumeric characters.' };
  }

  const defaultLanguage =
    rec.defaultLanguage !== undefined
      ? String(rec.defaultLanguage).trim().toLowerCase()
      : base.defaultLanguage;
  if (defaultLanguage !== 'bn' && defaultLanguage !== 'en') {
    return { ok: false, message: 'Default language must be bn or en.' };
  }

  const overdueDays =
    rec.overdueDays !== undefined ? Number(rec.overdueDays) : base.overdueDays;
  if (!Number.isInteger(overdueDays) || overdueDays < 1 || overdueDays > 365) {
    return { ok: false, message: 'Overdue days must be a whole number between 1 and 365.' };
  }

  const rawAuto =
    rec.autoReminders && typeof rec.autoReminders === 'object' && !Array.isArray(rec.autoReminders)
      ? (rec.autoReminders as Record<string, unknown>)
      : {};
  const autoReminders: OwnerSmsAutoReminders = {
    customerDue:
      typeof rawAuto.customerDue === 'boolean' ? rawAuto.customerDue : base.autoReminders.customerDue,
    customerOverdue:
      typeof rawAuto.customerOverdue === 'boolean'
        ? rawAuto.customerOverdue
        : base.autoReminders.customerOverdue,
    borrowerDue:
      typeof rawAuto.borrowerDue === 'boolean' ? rawAuto.borrowerDue : base.autoReminders.borrowerDue,
    lenderDue:
      typeof rawAuto.lenderDue === 'boolean' ? rawAuto.lenderDue : base.autoReminders.lenderDue,
    supplierPayment:
      typeof rawAuto.supplierPayment === 'boolean'
        ? rawAuto.supplierPayment
        : base.autoReminders.supplierPayment,
    paymentReceived:
      typeof rawAuto.paymentReceived === 'boolean'
        ? rawAuto.paymentReceived
        : base.autoReminders.paymentReceived,
  };

  const templates = defaultOwnerSmsTemplates();
  if (rec.templates !== undefined) {
    if (!rec.templates || typeof rec.templates !== 'object' || Array.isArray(rec.templates)) {
      return { ok: false, message: 'SMS templates must be an object keyed by alert type.' };
    }
    const rawTemplates = rec.templates as Record<string, unknown>;
    for (const id of SMS_ALERT_TYPE_IDS) {
      const pair = rawTemplates[id];
      if (pair !== undefined) {
        if (!pair || typeof pair !== 'object' || Array.isArray(pair)) {
          return { ok: false, message: `Invalid template pair for ${id}.` };
        }
        const pairRec = pair as Record<string, unknown>;
        const en = pairRec.en !== undefined ? cleanText(pairRec.en, 600) : templates[id].en;
        const bn = pairRec.bn !== undefined ? cleanText(pairRec.bn, 600) : templates[id].bn;
        if (!en || !bn) {
          return {
            ok: false,
            message: `Templates for ${id} must be non-empty strings (max 600 chars).`,
          };
        }
        templates[id] = { en, bn };
      }
    }
  }

  return {
    ok: true,
    value: {
      providerId: providerId as SmsProviderId,
      senderId,
      defaultLanguage,
      overdueDays,
      autoReminders,
      templates,
    },
  };
}

function formatActorId(ownerSubject: unknown, isStaff: boolean): string {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  try {
    const row = await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
      .bind(name)
      .first<TableExistsRow>();
    return row?.ok === 1;
  } catch {
    return false;
  }
}

async function ensureSmsLogsTable(db: BatchCapableShopD1Database): Promise<boolean> {
  if (await hasTable(db, 'owner_sms_logs')) return true;
  try {
    const res = await db.batch<D1QueryResultLike>([
      db.prepare(ENSURE_SMS_LOGS_TABLE_SQL),
      db.prepare(ENSURE_SMS_LOGS_INDEX_SQL),
    ]);
    return Array.isArray(res) && res.every((r) => r?.success === true);
  } catch {
    return false;
  }
}

function mapLogRow(r: SmsLogDbRow): OwnerSmsLogEntry {
  return {
    id: r.log_id,
    createdAt: new Date(Number(r.created_at_ms || 0)).toISOString(),
    partyId: r.party_id || '',
    partyName: r.party_name,
    role: r.party_role,
    phone: r.phone || null,
    alertType: r.alert_type,
    language: r.language === 'en' ? 'en' : 'bn',
    message: r.message_text,
    segments: Number(r.segments || 1),
    encoding: r.encoding === 'GSM-7' ? 'GSM-7' : 'UCS-2',
    status: r.delivery_status,
    providerId: r.provider_id || 'none',
    providerMessageId: r.provider_message_id || undefined,
    error: r.error_text || undefined,
    actorId: r.actor_id || undefined,
  };
}

/** Validates SMS payload fields before any paid external SMS gateway call. */
export function validateOwnerSmsRequestFields(
  payload: unknown,
): ValidateOwnerSmsRequestFieldsResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, message: 'Valid SMS payload is required.' };
  }
  const rec = payload as Record<string, unknown>;
  const partyId = cleanText(rec.partyId ?? '', 64);
  const partyName = cleanText(rec.partyName ?? '', 180);
  const rawPhone = cleanText(rec.phone ?? '', 24);
  const message = cleanText(rec.message ?? '', 800);
  const rawOpId = cleanText(rec.operationId ?? '', 64);
  const operationId = rawOpId && OP_RE.test(rawOpId) ? rawOpId : null;
  if (!partyName || !message || partyId === null || rawPhone === null) {
    return { ok: false, message: 'Party name and message text are required.' };
  }
  return { ok: true, partyId, partyName, rawPhone, message, operationId };
}

/** Looks up an existing SMS log by canonical `operationId` to prevent duplicate paid gateway sends on retry. */
export async function findOwnerSmsLogByOperationId(
  db: D1DatabaseLike | null | undefined,
  operationId: unknown,
): Promise<OwnerSmsLogEntry | null> {
  const cleanOp = cleanText(operationId ?? '', 64);
  if (!cleanOp || !OP_RE.test(cleanOp) || !db || typeof db.prepare !== 'function') return null;
  if (!(await hasTable(db, 'owner_sms_logs'))) return null;
  const existing = await db
    .prepare(`
    SELECT log_id, party_id, party_name, party_role, phone, alert_type, language,
           message_text, segments, encoding, delivery_status, provider_id,
           provider_message_id, error_text, actor_id, created_at_ms
    FROM owner_sms_logs
    WHERE operation_id = ? LIMIT 1
  `)
    .bind(cleanOp)
    .first<SmsLogDbRow>()
    .catch(() => null);
  return existing ? mapLogRow(existing) : null;
}

/** Verifies active SQL-time Owner or Staff write grant before external SMS dispatch. */
export async function verifyOwnerSmsWriteAccess(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  token: unknown,
  isStaff: boolean = Boolean(scope?.isStaff),
): Promise<boolean> {
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return false;
  try {
    const row = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    return row?.allowed === 1;
  } catch {
    return false;
  }
}

export async function readOwnerSmsSettings(
  db: D1DatabaseLike | null | undefined,
): Promise<OwnerSmsConfigV1> {
  if (!db || typeof db.prepare !== 'function') return defaultOwnerSmsConfig();
  try {
    const row = await db
      .prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind(SMS_CONFIG_V1_KEY)
      .first<SettingValueRow>();
    if (!row || typeof row.value !== 'string' || !row.value.trim()) {
      return defaultOwnerSmsConfig();
    }
    const parsed: unknown = JSON.parse(row.value);
    const checked = normalizeOwnerSmsConfigV1(parsed);
    return checked.ok ? checked.value : defaultOwnerSmsConfig();
  } catch {
    return defaultOwnerSmsConfig();
  }
}

export async function saveOwnerSmsSettings(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  { token, config }: { readonly token?: unknown; readonly config?: unknown } = {},
): Promise<SaveOwnerSmsSettingsResult> {
  const checked = normalizeOwnerSmsConfigV1(config);
  if (!checked.ok) return { status: 'invalid', message: checked.message };
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };

  const results = await auth.db.batch<D1QueryResultLike>([
    auth.db
      .prepare(
        `INSERT INTO settings(key, value)
       SELECT ?, ? WHERE ${auth.sql}
       ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE ${auth.sql}`,
      )
      .bind(SMS_CONFIG_V1_KEY, JSON.stringify(checked.value), ...auth.bindings, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
    throw new Error('SMS settings write unavailable');
  }
  if ((results[1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  return { status: 'saved', config: checked.value };
}

export async function readOwnerSmsLogs(
  db: D1DatabaseLike | null | undefined,
  {
    limit = 100,
    role = '',
    status = '',
  }: { readonly limit?: number; readonly role?: string; readonly status?: string } = {},
): Promise<OwnerSmsLogEntry[]> {
  if (!db || typeof db.prepare !== 'function') return [];
  if (!(await hasTable(db, 'owner_sms_logs'))) return [];

  const cap = Math.max(1, Math.min(200, Number(limit) || 100));
  const conds: string[] = ['is_cleared = 0'];
  const binds: unknown[] = [];
  if (typeof role === 'string' && VALID_ROLES.has(role.trim())) {
    conds.push('party_role = ?');
    binds.push(role.trim());
  }
  if (typeof status === 'string' && VALID_STATUSES.has(status.trim())) {
    conds.push('delivery_status = ?');
    binds.push(status.trim());
  }
  binds.push(cap);

  const res = await db
    .prepare(`
    SELECT log_id, party_id, party_name, party_role, phone, alert_type, language,
           message_text, segments, encoding, delivery_status, provider_id,
           provider_message_id, error_text, actor_id, created_at_ms
    FROM owner_sms_logs
    WHERE ${conds.join(' AND ')}
    ORDER BY created_at_ms DESC, sequence DESC
    LIMIT ?
  `)
    .bind(...binds)
    .all<SmsLogDbRow>();

  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('SMS logs read unavailable');
  }
  return res.results.map(mapLogRow);
}

export async function recordOwnerSmsLog(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject = 'owner',
    isStaff = false,
    payload = {},
    nowMs = Date.now(),
  }: RecordOwnerSmsLogOptions = {},
): Promise<RecordOwnerSmsLogResult> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid SMS log payload is required.' };
  }
  const rec = payload as Record<string, unknown>;
  const partyId = cleanText(rec.partyId ?? '', 64);
  const partyName = cleanText(rec.partyName ?? '', 180);
  const rawRole = cleanText(rec.role ?? 'Customer', 32) || 'Customer';
  const role = VALID_ROLES.has(rawRole) ? rawRole : 'Customer';
  const rawPhone = cleanText(rec.phone ?? '', 24);
  const phone = normalizeOwnerSmsPhone(rawPhone) || rawPhone || '';
  const alertType =
    typeof rec.alertType === 'string' && VALID_ALERT_TYPES.has(rec.alertType)
      ? rec.alertType
      : 'customer_due';
  const language: 'bn' | 'en' = rec.language === 'en' ? 'en' : 'bn';
  const message = cleanText(rec.message ?? '', 800);
  const deliveryStatus =
    typeof rec.status === 'string' && VALID_STATUSES.has(rec.status) ? rec.status : null;
  const providerId =
    typeof rec.providerId === 'string' && VALID_PROVIDERS.has(rec.providerId)
      ? rec.providerId
      : 'none';
  const providerMessageId = cleanText(rec.providerMessageId ?? '', 128);
  const errorText = cleanText(rec.error ?? '', 240);
  const rawOpId = cleanText(rec.operationId ?? '', 64);
  const operationId = rawOpId && OP_RE.test(rawOpId) ? rawOpId : null;

  if (
    !partyName ||
    !message ||
    !deliveryStatus ||
    partyId === null ||
    rawPhone === null ||
    providerMessageId === null ||
    errorText === null
  ) {
    return {
      status: 'invalid',
      message: 'Party name, message text, and valid delivery status are required.',
    };
  }

  const auth = await resolveOwnerOrStaffAuthContext(
    scope,
    token,
    isStaff || Boolean(scope?.isStaff),
  );
  if (!auth) return { status: 'denied' };

  const tableReady = await ensureSmsLogsTable(auth.db);
  if (!tableReady) throw new Error('SMS logs storage unavailable');

  if (operationId) {
    const existing = await auth.db
      .prepare(`
      SELECT log_id, party_id, party_name, party_role, phone, alert_type, language,
             message_text, segments, encoding, delivery_status, provider_id,
             provider_message_id, error_text, actor_id, created_at_ms
      FROM owner_sms_logs
      WHERE operation_id = ? LIMIT 1
    `)
      .bind(operationId)
      .first<SmsLogDbRow>();
    if (existing) {
      const gate = await auth.db
        .prepare(`SELECT ${auth.sql} AS allowed`)
        .bind(...auth.bindings)
        .first<AllowedGateRow>();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return { status: 'replayed', entry: mapLogRow(existing) };
    }
  }

  const seg = countOwnerSmsSegments(message);
  const logId = nextOwnerRecordId('SMS-', nowMs);
  const actorId = formatActorId(ownerSubject, auth.isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      INSERT INTO owner_sms_logs(
        log_id, operation_id, party_id, party_name, party_role, phone, alert_type,
        language, message_text, segments, encoding, delivery_status, provider_id,
        provider_message_id, error_text, actor_id, is_cleared, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?
      WHERE ${auth.sql}
      RETURNING log_id
    `)
      .bind(
        logId,
        operationId,
        partyId,
        partyName,
        role,
        phone,
        alertType,
        language,
        message,
        Math.max(1, seg.segments),
        seg.encoding,
        deliveryStatus,
        providerId,
        providerMessageId,
        errorText,
        actorId,
        nowMs,
        ...auth.bindings,
      ),
  ];

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-SMS-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'sms_alerts', 'SMS_REMINDER', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_sms_logs WHERE log_id = ?)
      `)
        .bind(
          audId,
          logId,
          actorId,
          `SMS (${deliveryStatus}) to ${partyName} [${role}] · ${Math.max(1, seg.segments)} ${seg.encoding}`,
          JSON.stringify({
            logId,
            partyId,
            role,
            alertType,
            deliveryStatus,
            providerId,
            segments: Math.max(1, seg.segments),
          }),
          nowMs,
          ...auth.bindings,
          logId,
        ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results: readonly D1QueryResultLike[];
  try {
    results = await auth.db.batch<D1QueryResultLike>(stmts);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (operationId && /UNIQUE constraint failed.*operation_id/i.test(errMsg)) {
      const winner = await findOwnerSmsLogByOperationId(auth.db, operationId);
      if (winner) {
        const gate = await auth.db
          .prepare(`SELECT ${auth.sql} AS allowed`)
          .bind(...auth.bindings)
          .first<AllowedGateRow>();
        if (gate?.allowed !== 1) return { status: 'denied' };
        return { status: 'replayed', entry: winner };
      }
    }
    throw err;
  }
  if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
    throw new Error('SMS log write unavailable');
  }
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }

  return {
    status: 'created',
    entry: {
      id: logId,
      createdAt: new Date(nowMs).toISOString(),
      partyId,
      partyName,
      role,
      phone: phone || null,
      alertType,
      language,
      message,
      segments: Math.max(1, seg.segments),
      encoding: seg.encoding,
      status: deliveryStatus,
      providerId,
      ...(providerMessageId ? { providerMessageId } : {}),
      ...(errorText ? { error: errorText } : {}),
      actorId,
    },
  };
}

/** Owner-only soft clear of active SMS outbox entries. */
export async function clearOwnerSmsLogs(
  scope: OwnerOrStaffWriteScopeLike | null | undefined,
  {
    token,
    ownerSubject = 'owner',
    nowMs = Date.now(),
  }: { readonly token?: unknown; readonly ownerSubject?: unknown; readonly nowMs?: number } = {},
): Promise<ClearOwnerSmsLogsResult> {
  // Strictly enforce Owner write grant (never Staff) for clearing SMS logs
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, false);
  if (!auth) return { status: 'denied' };

  if (!(await hasTable(auth.db, 'owner_sms_logs'))) {
    const gate = await auth.db
      .prepare(`SELECT ${auth.sql} AS allowed`)
      .bind(...auth.bindings)
      .first<AllowedGateRow>();
    return gate?.allowed === 1 ? { status: 'cleared', cleared: 0 } : { status: 'denied' };
  }

  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const actorId = formatActorId(ownerSubject, false);
  const stmts: D1PreparedStatementLike[] = [
    auth.db
      .prepare(`
      UPDATE owner_sms_logs
      SET is_cleared = 1
      WHERE is_cleared = 0 AND ${auth.sql}
    `)
      .bind(...auth.bindings),
  ];
  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-SMC-', nowMs);
    stmts.push(
      auth.db
        .prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'sms_alerts', 'CLEAR_SMS_OUTBOX', 'outbox', ?, 'Cleared SMS reminder outbox log', '{}', ?
        WHERE ${auth.sql}
      `)
        .bind(audId, actorId, nowMs, ...auth.bindings),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch<BatchRunResultLike>(stmts);
  if (!Array.isArray(results) || results.some((r) => r?.success !== true)) {
    throw new Error('SMS outbox clear unavailable');
  }
  if ((results[results.length - 1]?.results?.[0] as AllowedGateRow | undefined)?.allowed !== 1) {
    return { status: 'denied' };
  }
  return { status: 'cleared', cleared: Number(results[0]?.meta?.changes || 0) };
}
