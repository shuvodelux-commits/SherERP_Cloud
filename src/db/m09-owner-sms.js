/**
 * M09 Owner SMS Alerts, Templates & Outbox Log Shop D1 Adapter.
 *
 * - Persists non-secret SMS preferences & Bangla/English templates in `settings`
 *   under key `HisabIQ SMS Config v1` (never stores gateway API keys in D1).
 * - Persists per-shop SMS outbox & delivery logs in `owner_sms_logs` (migration
 *   `0037_owner_sms_logs.sql`), with lazy table ensure for zero-downtime operation
 *   on existing shops prior to manual migration apply.
 * - Enforces SQL-time `shop_identity` + (`shop_owner_write_grant` or active
 *   Staff session) write authority via `resolveOwnerOrStaffAuthContext`.
 */
import { resolveOwnerOrStaffAuthContext } from './m03-owner-sql-auth.js';
import { nextOwnerRecordId } from './m03-owner-record-id.js';

export const SMS_CONFIG_V1_KEY = 'HisabIQ SMS Config v1';

export const SMS_ALERT_TYPE_IDS = Object.freeze([
  'customer_due',
  'customer_overdue',
  'borrower_due',
  'lender_repayment',
  'supplier_payment',
  'payment_received',
]);

export const SMS_PROVIDER_IDS = Object.freeze([
  'none',
  'ssl_wireless',
  'bulksmsbd',
  'greenweb',
  'alpha_sms',
  'custom_http',
]);

export const SMS_DELIVERY_STATUSES = Object.freeze([
  'queued_provider_pending',
  'sent_via_gateway',
  'sent_via_phone',
  'copied',
  'failed',
]);

const VALID_ALERT_TYPES = new Set(SMS_ALERT_TYPE_IDS);
const VALID_PROVIDERS = new Set(SMS_PROVIDER_IDS);
const VALID_STATUSES = new Set(SMS_DELIVERY_STATUSES);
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

function cleanText(value, maxLen) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  return cleaned.length <= maxLen ? cleaned : cleaned.slice(0, maxLen);
}

function toLatinDigits(raw) {
  return raw.replace(/[০-৯]/g, d => String(BN_DIGITS.indexOf(d)));
}

export function normalizeOwnerSmsPhone(raw) {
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

export function countOwnerSmsSegments(message) {
  const text = typeof message === 'string' ? message : '';
  const chars = text.length;
  const isGsm = GSM7_RE.test(text);
  const encoding = isGsm ? 'GSM-7' : 'UCS-2';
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

export function defaultOwnerSmsTemplates() {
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

export function defaultOwnerSmsConfig() {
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

export function normalizeOwnerSmsConfigV1(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'Valid SMS configuration object is required.' };
  }
  const base = defaultOwnerSmsConfig();

  const providerId = input.providerId !== undefined
    ? String(input.providerId).trim().toLowerCase()
    : base.providerId;
  if (!VALID_PROVIDERS.has(providerId)) {
    return { ok: false, message: `Unsupported SMS provider: ${providerId || 'empty'}.` };
  }

  const senderId = input.senderId !== undefined ? cleanText(input.senderId, 20) : '';
  if (senderId === null || !SENDER_RE.test(senderId)) {
    return { ok: false, message: 'Sender ID must be 0–20 alphanumeric characters.' };
  }

  const defaultLanguage = input.defaultLanguage !== undefined
    ? String(input.defaultLanguage).trim().toLowerCase()
    : base.defaultLanguage;
  if (defaultLanguage !== 'bn' && defaultLanguage !== 'en') {
    return { ok: false, message: 'Default language must be bn or en.' };
  }

  const overdueDays = input.overdueDays !== undefined
    ? Number(input.overdueDays)
    : base.overdueDays;
  if (!Number.isInteger(overdueDays) || overdueDays < 1 || overdueDays > 365) {
    return { ok: false, message: 'Overdue days must be a whole number between 1 and 365.' };
  }

  const rawAuto = input.autoReminders && typeof input.autoReminders === 'object' && !Array.isArray(input.autoReminders)
    ? input.autoReminders
    : {};
  const autoReminders = {
    customerDue: typeof rawAuto.customerDue === 'boolean' ? rawAuto.customerDue : base.autoReminders.customerDue,
    customerOverdue: typeof rawAuto.customerOverdue === 'boolean' ? rawAuto.customerOverdue : base.autoReminders.customerOverdue,
    borrowerDue: typeof rawAuto.borrowerDue === 'boolean' ? rawAuto.borrowerDue : base.autoReminders.borrowerDue,
    lenderDue: typeof rawAuto.lenderDue === 'boolean' ? rawAuto.lenderDue : base.autoReminders.lenderDue,
    supplierPayment: typeof rawAuto.supplierPayment === 'boolean' ? rawAuto.supplierPayment : base.autoReminders.supplierPayment,
    paymentReceived: typeof rawAuto.paymentReceived === 'boolean' ? rawAuto.paymentReceived : base.autoReminders.paymentReceived,
  };

  const templates = defaultOwnerSmsTemplates();
  if (input.templates !== undefined) {
    if (!input.templates || typeof input.templates !== 'object' || Array.isArray(input.templates)) {
      return { ok: false, message: 'SMS templates must be an object keyed by alert type.' };
    }
    for (const id of SMS_ALERT_TYPE_IDS) {
      const pair = input.templates[id];
      if (pair !== undefined) {
        if (!pair || typeof pair !== 'object' || Array.isArray(pair)) {
          return { ok: false, message: `Invalid template pair for ${id}.` };
        }
        const en = pair.en !== undefined ? cleanText(pair.en, 600) : templates[id].en;
        const bn = pair.bn !== undefined ? cleanText(pair.bn, 600) : templates[id].bn;
        if (!en || !bn) {
          return { ok: false, message: `Templates for ${id} must be non-empty strings (max 600 chars).` };
        }
        templates[id] = { en, bn };
      }
    }
  }

  return {
    ok: true,
    value: {
      providerId,
      senderId,
      defaultLanguage,
      overdueDays,
      autoReminders,
      templates,
    },
  };
}

function formatActorId(ownerSubject, isStaff) {
  const s = String(ownerSubject || (isStaff ? 'staff' : 'owner'));
  if (s.startsWith('staff:') || s.startsWith('google:')) return s;
  return (isStaff ? 'staff:' : 'google:') + s;
}

async function hasTable(db, name) {
  try {
    const row = await db.prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    ).bind(name).first();
    return row?.ok === 1;
  } catch {
    return false;
  }
}

async function ensureSmsLogsTable(db) {
  if (await hasTable(db, 'owner_sms_logs')) return true;
  try {
    const res = await db.batch([
      db.prepare(ENSURE_SMS_LOGS_TABLE_SQL),
      db.prepare(ENSURE_SMS_LOGS_INDEX_SQL),
    ]);
    return Array.isArray(res) && res.every(r => r?.success === true);
  } catch {
    return false;
  }
}

function mapLogRow(r) {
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
export function validateOwnerSmsRequestFields(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, message: 'Valid SMS payload is required.' };
  }
  const partyId = cleanText(payload.partyId ?? '', 64);
  const partyName = cleanText(payload.partyName ?? '', 180);
  const rawPhone = cleanText(payload.phone ?? '', 24);
  const message = cleanText(payload.message ?? '', 800);
  const rawOpId = cleanText(payload.operationId ?? '', 64);
  const operationId = rawOpId && OP_RE.test(rawOpId) ? rawOpId : null;
  if (!partyName || !message || partyId === null || rawPhone === null) {
    return { ok: false, message: 'Party name and message text are required.' };
  }
  return { ok: true, partyId, partyName, rawPhone, message, operationId };
}

/** Looks up an existing SMS log by canonical `operationId` to prevent duplicate paid gateway sends on retry. */
export async function findOwnerSmsLogByOperationId(db, operationId) {
  const cleanOp = cleanText(operationId ?? '', 64);
  if (!cleanOp || !OP_RE.test(cleanOp) || !db || typeof db.prepare !== 'function') return null;
  if (!await hasTable(db, 'owner_sms_logs')) return null;
  const existing = await db.prepare(`
    SELECT log_id, party_id, party_name, party_role, phone, alert_type, language,
           message_text, segments, encoding, delivery_status, provider_id,
           provider_message_id, error_text, actor_id, created_at_ms
    FROM owner_sms_logs
    WHERE operation_id = ? LIMIT 1
  `).bind(cleanOp).first().catch(() => null);
  return existing ? mapLogRow(existing) : null;
}

/** Verifies active SQL-time Owner or Staff write grant before external SMS dispatch. */
export async function verifyOwnerSmsWriteAccess(scope, token, isStaff = Boolean(scope?.isStaff)) {
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff);
  if (!auth) return false;
  try {
    const row = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return row?.allowed === 1;
  } catch {
    return false;
  }
}

export async function readOwnerSmsSettings(db) {
  if (!db || typeof db.prepare !== 'function') return defaultOwnerSmsConfig();
  try {
    const row = await db.prepare('SELECT value FROM settings WHERE key = ? LIMIT 1')
      .bind(SMS_CONFIG_V1_KEY).first();
    if (!row || typeof row.value !== 'string' || !row.value.trim()) {
      return defaultOwnerSmsConfig();
    }
    const parsed = JSON.parse(row.value);
    const checked = normalizeOwnerSmsConfigV1(parsed);
    return checked.ok ? checked.value : defaultOwnerSmsConfig();
  } catch {
    return defaultOwnerSmsConfig();
  }
}

export async function saveOwnerSmsSettings(scope, { token, config } = {}) {
  const checked = normalizeOwnerSmsConfigV1(config);
  if (!checked.ok) return { status: 'invalid', message: checked.message };
  const auth = await resolveOwnerOrStaffAuthContext(scope, token);
  if (!auth) return { status: 'denied' };

  const results = await auth.db.batch([
    auth.db.prepare(
      `INSERT INTO settings(key, value)
       SELECT ?, ? WHERE ${auth.sql}
       ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE ${auth.sql}`,
    ).bind(SMS_CONFIG_V1_KEY, JSON.stringify(checked.value), ...auth.bindings, ...auth.bindings),
    auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings),
  ]);
  if (!Array.isArray(results) || results.some(r => r?.success !== true)) {
    throw new Error('SMS settings write unavailable');
  }
  if (results[1]?.results?.[0]?.allowed !== 1) return { status: 'denied' };
  return { status: 'saved', config: checked.value };
}

export async function readOwnerSmsLogs(db, { limit = 100, role = '', status = '' } = {}) {
  if (!db || typeof db.prepare !== 'function') return [];
  if (!await hasTable(db, 'owner_sms_logs')) return [];

  const cap = Math.max(1, Math.min(200, Number(limit) || 100));
  const conds = ['is_cleared = 0'];
  const binds = [];
  if (typeof role === 'string' && VALID_ROLES.has(role.trim())) {
    conds.push('party_role = ?');
    binds.push(role.trim());
  }
  if (typeof status === 'string' && VALID_STATUSES.has(status.trim())) {
    conds.push('delivery_status = ?');
    binds.push(status.trim());
  }
  binds.push(cap);

  const res = await db.prepare(`
    SELECT log_id, party_id, party_name, party_role, phone, alert_type, language,
           message_text, segments, encoding, delivery_status, provider_id,
           provider_message_id, error_text, actor_id, created_at_ms
    FROM owner_sms_logs
    WHERE ${conds.join(' AND ')}
    ORDER BY created_at_ms DESC, sequence DESC
    LIMIT ?
  `).bind(...binds).all();

  if (res?.success !== true || !Array.isArray(res.results)) {
    throw new Error('SMS logs read unavailable');
  }
  return res.results.map(mapLogRow);
}

export async function recordOwnerSmsLog(
  scope,
  { token, ownerSubject = 'owner', isStaff = false, payload = {}, nowMs = Date.now() } = {},
) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { status: 'invalid', message: 'Valid SMS log payload is required.' };
  }
  const partyId = cleanText(payload.partyId ?? '', 64);
  const partyName = cleanText(payload.partyName ?? '', 180);
  const rawRole = cleanText(payload.role ?? 'Customer', 32) || 'Customer';
  const role = VALID_ROLES.has(rawRole) ? rawRole : 'Customer';
  const rawPhone = cleanText(payload.phone ?? '', 24);
  const phone = normalizeOwnerSmsPhone(rawPhone) || rawPhone || '';
  const alertType = VALID_ALERT_TYPES.has(payload.alertType) ? payload.alertType : 'customer_due';
  const language = payload.language === 'en' ? 'en' : 'bn';
  const message = cleanText(payload.message ?? '', 800);
  const deliveryStatus = VALID_STATUSES.has(payload.status) ? payload.status : null;
  const providerId = VALID_PROVIDERS.has(payload.providerId) ? payload.providerId : 'none';
  const providerMessageId = cleanText(payload.providerMessageId ?? '', 128);
  const errorText = cleanText(payload.error ?? '', 240);
  const rawOpId = cleanText(payload.operationId ?? '', 64);
  const operationId = rawOpId && OP_RE.test(rawOpId) ? rawOpId : null;

  if (!partyName || !message || !deliveryStatus || partyId === null || rawPhone === null ||
      providerMessageId === null || errorText === null) {
    return { status: 'invalid', message: 'Party name, message text, and valid delivery status are required.' };
  }

  const auth = await resolveOwnerOrStaffAuthContext(scope, token, isStaff || Boolean(scope?.isStaff));
  if (!auth) return { status: 'denied' };

  const tableReady = await ensureSmsLogsTable(auth.db);
  if (!tableReady) throw new Error('SMS logs storage unavailable');

  if (operationId) {
    const existing = await auth.db.prepare(`
      SELECT log_id, party_id, party_name, party_role, phone, alert_type, language,
             message_text, segments, encoding, delivery_status, provider_id,
             provider_message_id, error_text, actor_id, created_at_ms
      FROM owner_sms_logs
      WHERE operation_id = ? LIMIT 1
    `).bind(operationId).first();
    if (existing) {
      const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
      if (gate?.allowed !== 1) return { status: 'denied' };
      return { status: 'replayed', entry: mapLogRow(existing) };
    }
  }

  const seg = countOwnerSmsSegments(message);
  const logId = nextOwnerRecordId('SMS-', nowMs);
  const actorId = formatActorId(ownerSubject, auth.isStaff);
  const hasAudit = await hasTable(auth.db, 'owner_audit_events');

  const stmts = [
    auth.db.prepare(`
      INSERT INTO owner_sms_logs(
        log_id, operation_id, party_id, party_name, party_role, phone, alert_type,
        language, message_text, segments, encoding, delivery_status, provider_id,
        provider_message_id, error_text, actor_id, is_cleared, created_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?
      WHERE ${auth.sql}
      RETURNING log_id
    `).bind(
      logId, operationId, partyId, partyName, role, phone, alertType,
      language, message, Math.max(1, seg.segments), seg.encoding, deliveryStatus,
      providerId, providerMessageId, errorText, actorId, nowMs,
      ...auth.bindings,
    ),
  ];

  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-SMS-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'sms_alerts', 'SMS_REMINDER', ?, ?, ?, ?, ?
        WHERE ${auth.sql} AND EXISTS(SELECT 1 FROM owner_sms_logs WHERE log_id = ?)
      `).bind(
        audId, logId, actorId,
        `SMS (${deliveryStatus}) to ${partyName} [${role}] · ${Math.max(1, seg.segments)} ${seg.encoding}`,
        JSON.stringify({ logId, partyId, role, alertType, deliveryStatus, providerId, segments: Math.max(1, seg.segments) }),
        nowMs, ...auth.bindings, logId,
      ),
    );
  }

  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));
  let results;
  try {
    results = await auth.db.batch(stmts);
  } catch (err) {
    if (operationId && /UNIQUE constraint failed.*operation_id/i.test(String(err?.message || ''))) {
      const winner = await findOwnerSmsLogByOperationId(auth.db, operationId);
      if (winner) {
        const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
        if (gate?.allowed !== 1) return { status: 'denied' };
        return { status: 'replayed', entry: winner };
      }
    }
    throw err;
  }
  if (!Array.isArray(results) || results.some(r => r?.success !== true)) {
    throw new Error('SMS log write unavailable');
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) {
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
  scope,
  { token, ownerSubject = 'owner', nowMs = Date.now() } = {},
) {
  // Strictly enforce Owner write grant (never Staff) for clearing SMS logs
  const auth = await resolveOwnerOrStaffAuthContext(scope, token, false);
  if (!auth) return { status: 'denied' };

  if (!await hasTable(auth.db, 'owner_sms_logs')) {
    const gate = await auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings).first();
    return gate?.allowed === 1 ? { status: 'cleared', cleared: 0 } : { status: 'denied' };
  }

  const hasAudit = await hasTable(auth.db, 'owner_audit_events');
  const actorId = formatActorId(ownerSubject, false);
  const stmts = [
    auth.db.prepare(`
      UPDATE owner_sms_logs
      SET is_cleared = 1
      WHERE is_cleared = 0 AND ${auth.sql}
    `).bind(...auth.bindings),
  ];
  if (hasAudit) {
    const audId = nextOwnerRecordId('AUD-SMC-', nowMs);
    stmts.push(
      auth.db.prepare(`
        INSERT INTO owner_audit_events(
          event_id, source_module, action, reference_id, actor_id, summary_text, payload_json, created_at_ms
        )
        SELECT ?, 'sms_alerts', 'CLEAR_SMS_OUTBOX', 'outbox', ?, 'Cleared SMS reminder outbox log', '{}', ?
        WHERE ${auth.sql}
      `).bind(audId, actorId, nowMs, ...auth.bindings),
    );
  }
  stmts.push(auth.db.prepare(`SELECT ${auth.sql} AS allowed`).bind(...auth.bindings));

  const results = await auth.db.batch(stmts);
  if (!Array.isArray(results) || results.some(r => r?.success !== true)) {
    throw new Error('SMS outbox clear unavailable');
  }
  if (results[results.length - 1]?.results?.[0]?.allowed !== 1) {
    return { status: 'denied' };
  }
  return { status: 'cleared', cleared: Number(results[0]?.meta?.changes || 0) };
}
