/**
 * M15-W1: Demo + Trial Auto-Collect CRM Pipeline, Append-Only Activity Log,
 * Bilingual Outreach Templates & Per-Admin In-App Notifications (Issue #1195).
 *
 * Security & architecture invariants:
 * - Strict erasable TypeScript; every D1 handle in this module is literally named `db`
 *   and every terminal call is directly awaited (M03 Run 2 gate compliant).
 * - Zero SQL DELETE statements; `saas_crm_activities` is strictly append-only.
 * - Zero email alerts: notifications are strictly in-app per-admin (`saas_admin_notifications`
 *   + `saas_admin_notification_reads`).
 * - Safe backward-compatible degradation on pre-0022 Control D1 or unbound `DEMO_DB`.
 */
import type {
  D1DatabaseLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { requirePlatformSaasAdmin } from './m14-saas-commerce.ts';
import {
  DAY_MS,
  DHAKA_OFFSET_MS,
  cleanText,
  isPlainObject,
  isUniqueConstraintError,
  isUuid,
  parseSafeLimit,
  parseTimestampMs,
  safeJsonParse,
} from './m14-saas-validation.ts';

export type CrmLeadSource = 'DEMO' | 'TRIAL' | 'MANUAL';
export type CrmLeadStage =
  | 'NEW_LEAD'
  | 'CONTACTED'
  | 'DEMO_ACTIVE'
  | 'TRIAL_ACTIVE'
  | 'FOLLOW_UP'
  | 'NEGOTIATING'
  | 'CONVERTED_PAID'
  | 'LOST';
export type CrmActivityChannel =
  | 'CALL'
  | 'WHATSAPP'
  | 'SMS'
  | 'NOTE'
  | 'STAGE_CHANGE'
  | 'SYSTEM_EVENT';
export type CrmActivityOutcome =
  | 'ANSWERED'
  | 'NO_ANSWER'
  | 'BUSY'
  | 'CALLBACK'
  | 'INTERESTED'
  | 'NOT_INTERESTED'
  | 'SENT'
  | 'NONE';

export interface CrmOutreachTemplate {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly titleBn: string;
  readonly channel: 'WHATSAPP' | 'SMS' | 'BOTH';
  readonly bodyBn: string;
  readonly bodyEn: string;
}

export interface CrmLeadItem {
  readonly leadId: string;
  readonly source: CrmLeadSource;
  readonly sourcesSeen: readonly string[];
  readonly stage: CrmLeadStage;
  readonly shopName: string;
  readonly ownerName: string;
  readonly gmail: string | null;
  readonly mobileKey: string | null;
  readonly whatsappNumber: string;
  readonly businessCategory: string;
  readonly district: string;
  readonly targetPlan: string;
  readonly demoVerifiedAtMs: number | null;
  readonly demoLastVisitMs: number | null;
  readonly demoVisitCount: number;
  readonly signupId: string | null;
  readonly signupStatus: string | null;
  readonly trialDays: number | null;
  readonly shopId: string | null;
  readonly shopLifecycleState: string | null;
  readonly nextFollowupAtMs: number | null;
  readonly lastContactedAtMs: number | null;
  readonly lastContactChannel: string | null;
  readonly activityCount: number;
  readonly notesSummary: string;
  readonly assignedAdminId: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface CrmActivityItem {
  readonly activityId: string;
  readonly leadId: string;
  readonly channel: CrmActivityChannel;
  readonly outcome: CrmActivityOutcome;
  readonly messagePreview: string;
  readonly note: string;
  readonly nextFollowupAtMs: number | null;
  readonly actorId: string;
  readonly actorName: string;
  readonly createdAtMs: number;
}

export interface AdminNotificationItem {
  readonly notificationId: string;
  readonly kind: 'NEW_DEMO_LEAD' | 'NEW_TRIAL_SIGNUP' | 'FOLLOWUP_DUE';
  readonly title: string;
  readonly titleBn: string;
  readonly body: string;
  readonly shopName: string;
  readonly mobileKey: string | null;
  readonly gmail: string | null;
  readonly leadId: string | null;
  readonly shopId: string | null;
  readonly signupId: string | null;
  readonly createdAtMs: number;
  readonly readAtMs: number | null;
}

interface DemoAccessLeadRow {
  readonly canonical_gmail: string;
  readonly gmail: string;
  readonly mobile_key: string;
  readonly locked_category: string;
  readonly shop_name: string;
  readonly owner_name: string;
  readonly verified_at_ms: number;
  readonly last_visit_ms: number;
  readonly visit_count: number;
}

interface SignupSyncRow {
  readonly signup_id: string;
  readonly gmail: string;
  readonly mobile_key: string;
  readonly business_name: string;
  readonly business_category: string;
  readonly status: string;
  readonly shop_id: string | null;
  readonly created_at_ms: number;
  readonly trial_days?: number | null;
}

interface RawCrmLeadRow {
  readonly lead_id: string;
  readonly source: CrmLeadSource;
  readonly sources_seen_json: string;
  readonly stage: CrmLeadStage;
  readonly shop_name: string;
  readonly owner_name: string;
  readonly gmail: string | null;
  readonly canonical_gmail: string | null;
  readonly mobile_key: string | null;
  readonly whatsapp_number: string;
  readonly business_category: string;
  readonly district: string;
  readonly target_plan: string;
  readonly demo_verified_at_ms: number | null;
  readonly demo_last_visit_ms: number | null;
  readonly demo_visit_count: number;
  readonly signup_id: string | null;
  readonly signup_status?: string | null;
  readonly trial_days?: number | null;
  readonly shop_id: string | null;
  readonly shop_lifecycle_state?: string | null;
  readonly next_followup_at_ms: number | null;
  readonly last_contacted_at_ms: number | null;
  readonly last_contact_channel: string | null;
  readonly activity_count?: number;
  readonly notes_summary: string;
  readonly assigned_admin_id: string | null;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface RawActivityRow {
  readonly activity_id: string;
  readonly lead_id: string;
  readonly channel: CrmActivityChannel;
  readonly outcome: CrmActivityOutcome;
  readonly message_preview: string;
  readonly note: string;
  readonly next_followup_at_ms: number | null;
  readonly actor_id: string;
  readonly actor_name: string;
  readonly created_at_ms: number;
}

interface RawNotificationRow {
  readonly notification_id: string;
  readonly kind: 'NEW_DEMO_LEAD' | 'NEW_TRIAL_SIGNUP' | 'FOLLOWUP_DUE';
  readonly title: string;
  readonly title_bn: string;
  readonly body: string;
  readonly shop_name: string;
  readonly mobile_key: string | null;
  readonly gmail: string | null;
  readonly lead_id: string | null;
  readonly shop_id: string | null;
  readonly signup_id: string | null;
  readonly created_at_ms: number;
  readonly read_at_ms: number | null;
}

const VALID_STAGES: ReadonlySet<string> = new Set([
  'NEW_LEAD',
  'CONTACTED',
  'DEMO_ACTIVE',
  'TRIAL_ACTIVE',
  'FOLLOW_UP',
  'NEGOTIATING',
  'CONVERTED_PAID',
  'LOST',
]);
const VALID_SOURCES: ReadonlySet<string> = new Set(['DEMO', 'TRIAL', 'MANUAL']);
const VALID_CREATE_CHANNELS: ReadonlySet<string> = new Set(['CALL', 'WHATSAPP', 'SMS', 'NOTE']);
const VALID_OUTCOMES: ReadonlySet<string> = new Set([
  'ANSWERED',
  'NO_ANSWER',
  'BUSY',
  'CALLBACK',
  'INTERESTED',
  'NOT_INTERESTED',
  'SENT',
  'NONE',
]);
const VALID_TEMPLATE_CHANNELS: ReadonlySet<string> = new Set(['WHATSAPP', 'SMS', 'BOTH']);
const EMAIL_RE = /^[a-z0-9][a-z0-9.+_-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export const DEFAULT_CRM_TEMPLATES: readonly CrmOutreachTemplate[] = Object.freeze([
  {
    id: 'tpl-demo-welcome',
    key: 'demo_welcome',
    title: 'Demo Welcome',
    titleBn: 'ডেমো স্বাগতম',
    channel: 'BOTH',
    bodyBn:
      'আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর জন্য HisabIQ ডেমো দেখার জন্য ধন্যবাদ! কোনো সাহায্য বা ফ্রি ট্রায়াল চালু করতে চাইলে রিপ্লাই করুন।',
    bodyEn:
      'Assalamu Alaikum {{ownerName}}, thank you for trying the HisabIQ demo for {{shopName}}! Reply here if you would like a quick walkthrough or free trial setup.',
  },
  {
    id: 'tpl-trial-onboarding',
    key: 'trial_onboarding',
    title: 'Trial Onboarding',
    titleBn: 'ট্রায়াল চালু ও গাইড',
    channel: 'WHATSAPP',
    bodyBn:
      'আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর HisabIQ ফ্রি ট্রায়াল চালু হয়েছে। প্রোডাক্ট বা স্টক সেটআপে সাহায্য লাগলে জানাবেন।',
    bodyEn:
      'Assalamu Alaikum {{ownerName}}, your HisabIQ trial for {{shopName}} is live. Let us know if you need help setting up products, stock, or invoices.',
  },
  {
    id: 'tpl-trial-expiring',
    key: 'trial_expiring',
    title: 'Trial Expiring Soon',
    titleBn: 'ট্রায়াল শেষ হচ্ছে',
    channel: 'BOTH',
    bodyBn:
      'আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর HisabIQ ট্রায়াল শিগগিরই শেষ হবে। নিরবচ্ছিন্ন হিসাব চালিয়ে যেতে পছন্দের প্ল্যান বেছে নিন।',
    bodyEn:
      'Assalamu Alaikum {{ownerName}}, your HisabIQ trial for {{shopName}} is ending soon. Pick a plan anytime to keep your POS and ledger running smoothly.',
  },
  {
    id: 'tpl-followup-checkin',
    key: 'followup_checkin',
    title: 'Follow-Up Check-In',
    titleBn: 'ফলো-আপ খোঁজখবর',
    channel: 'WHATSAPP',
    bodyBn:
      'আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর হিসাব-নিকাশে HisabIQ কেমন চলছে? কোনো প্রশ্ন থাকলে এখানে মেসেজ বা কল করতে পারেন।',
    bodyEn:
      'Assalamu Alaikum {{ownerName}}, checking in on how HisabIQ is working for {{shopName}}. Feel free to message or call us with any questions.',
  },
]);

export function normalizeBdMobileNumber(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const latin = raw
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .trim()
    .replace(/[\s\-()]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(latin)) return latin.replace(/^\+?880/, '0');
  if (/^1[3-9]\d{8}$/.test(latin)) return `0${latin}`;
  return /^01[3-9]\d{8}$/.test(latin) ? latin : null;
}

export function normalizeLeadEmail(raw: unknown): { readonly gmail: string; readonly canonicalGmail: string } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 5 || trimmed.length > 128 || !EMAIL_RE.test(trimmed)) return null;
  const atIdx = trimmed.indexOf('@');
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    const cleanLocal = local.split('+')[0].replaceAll('.', '');
    if (!cleanLocal) return null;
    return { gmail: trimmed, canonicalGmail: `${cleanLocal}@gmail.com` };
  }
  return { gmail: trimmed, canonicalGmail: trimmed };
}

function dhakaDayBoundsMs(nowMs: number): { readonly dayKey: string; readonly startMs: number; readonly endMs: number } {
  const shifted = new Date(nowMs + DHAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate();
  const startMs = Date.UTC(y, m, d) - DHAKA_OFFSET_MS;
  const endMs = startMs + DAY_MS - 1;
  const dayKey = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { dayKey, startMs, endMs };
}

function mapLeadRow(row: RawCrmLeadRow): CrmLeadItem {
  const parsedSources = safeJsonParse<string[]>(row.sources_seen_json, [row.source]);
  const sourcesSeen = Array.isArray(parsedSources) && parsedSources.length > 0
    ? parsedSources.filter((s): s is string => typeof s === 'string')
    : [row.source];
  return {
    leadId: row.lead_id,
    source: row.source,
    sourcesSeen,
    stage: row.stage,
    shopName: row.shop_name,
    ownerName: row.owner_name || '',
    gmail: row.gmail ?? null,
    mobileKey: row.mobile_key ?? null,
    whatsappNumber: row.whatsapp_number || row.mobile_key || '',
    businessCategory: row.business_category || '',
    district: row.district || '',
    targetPlan: row.target_plan || '',
    demoVerifiedAtMs: row.demo_verified_at_ms != null ? Number(row.demo_verified_at_ms) : null,
    demoLastVisitMs: row.demo_last_visit_ms != null ? Number(row.demo_last_visit_ms) : null,
    demoVisitCount: Number(row.demo_visit_count ?? 0),
    signupId: row.signup_id ?? null,
    signupStatus: row.signup_status ?? null,
    trialDays: row.trial_days != null ? Number(row.trial_days) : null,
    shopId: row.shop_id ?? null,
    shopLifecycleState: row.shop_lifecycle_state ?? null,
    nextFollowupAtMs: row.next_followup_at_ms != null ? Number(row.next_followup_at_ms) : null,
    lastContactedAtMs: row.last_contacted_at_ms != null ? Number(row.last_contacted_at_ms) : null,
    lastContactChannel: row.last_contact_channel ?? null,
    activityCount: Number(row.activity_count ?? 0),
    notesSummary: row.notes_summary || '',
    assignedAdminId: row.assigned_admin_id ?? null,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapActivityRow(row: RawActivityRow): CrmActivityItem {
  return {
    activityId: row.activity_id,
    leadId: row.lead_id,
    channel: row.channel,
    outcome: row.outcome,
    messagePreview: row.message_preview || '',
    note: row.note || '',
    nextFollowupAtMs: row.next_followup_at_ms != null ? Number(row.next_followup_at_ms) : null,
    actorId: row.actor_id,
    actorName: row.actor_name || '',
    createdAtMs: Number(row.created_at_ms),
  };
}

function mapNotificationRow(row: RawNotificationRow): AdminNotificationItem {
  return {
    notificationId: row.notification_id,
    kind: row.kind,
    title: row.title,
    titleBn: row.title_bn || '',
    body: row.body || '',
    shopName: row.shop_name || '',
    mobileKey: row.mobile_key ?? null,
    gmail: row.gmail ?? null,
    leadId: row.lead_id ?? null,
    shopId: row.shop_id ?? null,
    signupId: row.signup_id ?? null,
    createdAtMs: Number(row.created_at_ms),
    readAtMs: row.read_at_ms != null ? Number(row.read_at_ms) : null,
  };
}

export async function hasCrmTables(db: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (typeof db?.prepare !== 'function') return false;
  try {
    const row = await db
      .prepare(`
        SELECT COUNT(*) AS n FROM sqlite_master
        WHERE type = 'table'
          AND name IN ('saas_crm_leads', 'saas_crm_activities', 'saas_admin_notifications', 'saas_admin_notification_reads')
      `)
      .first<{ readonly n?: number }>();
    return Number(row?.n ?? 0) === 4;
  } catch {
    return false;
  }
}

async function readDemoAccessLeads(
  db: D1DatabaseLike | null | undefined,
): Promise<{ readonly connected: boolean; readonly rows: readonly DemoAccessLeadRow[] }> {
  if (typeof db?.prepare !== 'function') {
    return { connected: false, rows: [] };
  }
  try {
    const res = await db
      .prepare(`
        SELECT
          canonical_gmail, gmail, mobile_key, locked_category, shop_name, owner_name,
          verified_at_ms, last_visit_ms, visit_count
        FROM demo_access_leads
        ORDER BY last_visit_ms DESC
        LIMIT 500
      `)
      .all<DemoAccessLeadRow>();
    return { connected: true, rows: res?.results || [] };
  } catch {
    return { connected: true, rows: [] };
  }
}

async function fetchCrmLeadById(db: D1DatabaseLike, leadId: string): Promise<CrmLeadItem | null> {
  const hasFunnel = Boolean(
    await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'platform_signup_funnel_metadata' LIMIT 1")
      .first()
      .catch(() => null),
  );
  const row = await db
    .prepare(`
      SELECT
        l.*,
        sr.status AS signup_status,
        ${hasFunnel ? 'fm.trial_days' : 'NULL'} AS trial_days,
        CASE WHEN l.shop_id IS NOT NULL THEN COALESCE(lc.state, 'ACTIVE') ELSE NULL END AS shop_lifecycle_state,
        (SELECT COUNT(*) FROM saas_crm_activities a WHERE a.lead_id = l.lead_id) AS activity_count
      FROM saas_crm_leads l
      LEFT JOIN platform_signup_requests sr ON sr.signup_id = l.signup_id
      ${hasFunnel ? 'LEFT JOIN platform_signup_funnel_metadata fm ON fm.signup_id = l.signup_id' : ''}
      LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = l.shop_id
      WHERE l.lead_id = ?
      LIMIT 1
    `)
    .bind(leadId)
    .first<RawCrmLeadRow>();
  return row ? mapLeadRow(row) : null;
}

async function insertNotificationIfNew(
  db: D1DatabaseLike,
  {
    dedupeKey,
    kind,
    title,
    titleBn,
    body,
    shopName,
    mobileKey,
    gmail,
    leadId,
    shopId,
    signupId,
    createdAtMs,
  }: {
    readonly dedupeKey: string;
    readonly kind: 'NEW_DEMO_LEAD' | 'NEW_TRIAL_SIGNUP' | 'FOLLOWUP_DUE';
    readonly title: string;
    readonly titleBn: string;
    readonly body: string;
    readonly shopName: string;
    readonly mobileKey: string | null;
    readonly gmail: string | null;
    readonly leadId: string | null;
    readonly shopId: string | null;
    readonly signupId: string | null;
    readonly createdAtMs: number;
  },
): Promise<void> {
  await db
    .prepare(`
      INSERT OR IGNORE INTO saas_admin_notifications(
        notification_id, dedupe_key, kind, title, title_bn, body, shop_name,
        mobile_key, gmail, lead_id, shop_id, signup_id, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .bind(
      crypto.randomUUID(),
      dedupeKey.slice(0, 180),
      kind,
      title.slice(0, 160),
      titleBn.slice(0, 160),
      body.slice(0, 500),
      shopName.slice(0, 120),
      mobileKey,
      gmail,
      leadId,
      shopId,
      signupId,
      createdAtMs,
    )
    .run();
}

/**
 * Auto-converts any CRM lead matching a paid owner account / shop to `CONVERTED_PAID`.
 * Called from `verifySaasPayment` on payment approval and during CRM sync.
 */
export async function autoConvertCrmLeadForPaidOwner(
  db: D1DatabaseLike | null | undefined,
  {
    ownerAccountId,
    shopId = null,
    nowMs = Date.now(),
  }: {
    readonly ownerAccountId?: string | null;
    readonly shopId?: string | null;
    readonly nowMs?: number;
  } = {},
): Promise<number> {
  if (!(await hasCrmTables(db)) || !db) return 0;
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  let emailCanonical: string | null = null;
  if (ownerAccountId) {
    const oa = await db
      .prepare('SELECT primary_email FROM saas_owner_accounts WHERE owner_account_id = ? LIMIT 1')
      .bind(ownerAccountId)
      .first<{ readonly primary_email?: string }>();
    const norm = normalizeLeadEmail(oa?.primary_email);
    emailCanonical = norm?.canonicalGmail ?? null;
  }
  if (!shopId && !emailCanonical) return 0;

  const candidates = await db
    .prepare(`
      SELECT lead_id, stage
      FROM saas_crm_leads
      WHERE stage <> 'CONVERTED_PAID'
        AND (
          (? IS NOT NULL AND shop_id = ?)
          OR (? IS NOT NULL AND canonical_gmail = ?)
          OR (? IS NOT NULL AND shop_id IN (SELECT shop_id FROM saas_shop_billing_state WHERE owner_account_id = ?))
        )
    `)
    .bind(shopId, shopId, emailCanonical, emailCanonical, ownerAccountId ?? null, ownerAccountId ?? null)
    .all<{ readonly lead_id: string; readonly stage: string }>();

  let converted = 0;
  for (const row of candidates?.results || []) {
    await db
      .prepare("UPDATE saas_crm_leads SET stage = 'CONVERTED_PAID', updated_at_ms = ? WHERE lead_id = ? AND stage <> 'CONVERTED_PAID'")
      .bind(ts, row.lead_id)
      .run();
    await db
      .prepare(`
        INSERT INTO saas_crm_activities(
          activity_id, lead_id, channel, outcome, message_preview, note,
          next_followup_at_ms, actor_id, actor_name, created_at_ms
        ) VALUES (?, ?, 'SYSTEM_EVENT', 'NONE', '', ?, NULL, 'system', 'HisabIQ Billing', ?)
      `)
      .bind(crypto.randomUUID(), row.lead_id, `Auto-converted from ${row.stage} to CONVERTED_PAID on approved payment`, ts)
      .run();
    converted += 1;
  }
  return converted;
}

/**
 * Syncs Demo (`DEMO_DB.demo_access_leads`) + Trial (`CONTROL_DB.platform_signup_requests`)
 * leads, auto-merging by canonical Gmail or 11-digit BD mobile, auto-converting paid accounts,
 * and creating deduped in-app admin notifications (zero email alerts).
 */
export async function syncCrmLeadsFromSources(
  db: D1DatabaseLike | null | undefined,
  demoDb: D1DatabaseLike | null | undefined,
  { nowMs = Date.now() }: { readonly nowMs?: number } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  if (!(await hasCrmTables(db))) {
    return {
      status: 'ok',
      demoDbConnected: typeof demoDb?.prepare === 'function',
      syncedDemoCount: 0,
      syncedTrialCount: 0,
      createdLeads: 0,
      mergedLeads: 0,
      convertedLeads: 0,
      syncedAtMs: parseTimestampMs(nowMs) ?? Date.now(),
    };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const demoRead = await readDemoAccessLeads(demoDb);
  let createdLeads = 0;
  let mergedLeads = 0;
  let convertedLeads = 0;

  // 1. Sync Demo leads from DEMO_DB
  for (const row of demoRead.rows) {
    const emailNorm = normalizeLeadEmail(row.gmail || row.canonical_gmail);
    const mobileKey = normalizeBdMobileNumber(row.mobile_key);
    const canonicalGmail = emailNorm?.canonicalGmail ?? null;
    const gmail = emailNorm?.gmail ?? null;
    if (!canonicalGmail && !mobileKey) continue;

    const existing = await db
      .prepare(`
        SELECT * FROM saas_crm_leads
        WHERE (? IS NOT NULL AND canonical_gmail = ?)
           OR (? IS NOT NULL AND mobile_key = ?)
        LIMIT 1
      `)
      .bind(canonicalGmail, canonicalGmail, mobileKey, mobileKey)
      .first<RawCrmLeadRow>();

    if (!existing) {
      const leadId = crypto.randomUUID();
      const shopName = cleanText(row.shop_name, 1, 120) || 'Demo Visitor';
      const ownerName = cleanText(row.owner_name, 0, 120) || '';
      await db
        .prepare(`
          INSERT INTO saas_crm_leads(
            lead_id, source, sources_seen_json, stage, shop_name, owner_name,
            gmail, canonical_gmail, mobile_key, whatsapp_number, business_category,
            district, target_plan, demo_verified_at_ms, demo_last_visit_ms, demo_visit_count,
            signup_id, shop_id, next_followup_at_ms, last_contacted_at_ms, last_contact_channel,
            notes_summary, assigned_admin_id, created_at_ms, updated_at_ms
          ) VALUES (?, 'DEMO', '["DEMO"]', 'DEMO_ACTIVE', ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, NULL, NULL, NULL, NULL, NULL, '', NULL, ?, ?)
        `)
        .bind(
          leadId,
          shopName,
          ownerName,
          gmail,
          canonicalGmail,
          mobileKey,
          mobileKey || '',
          row.locked_category || '',
          Number(row.verified_at_ms) || ts,
          Number(row.last_visit_ms) || ts,
          Math.max(1, Number(row.visit_count) || 1),
          Number(row.verified_at_ms) || ts,
          ts,
        )
        .run();
      createdLeads += 1;

      await insertNotificationIfNew(db, {
        dedupeKey: `demo:${canonicalGmail || mobileKey}`,
        kind: 'NEW_DEMO_LEAD',
        title: `New Demo Lead: ${shopName}`,
        titleBn: `নতুন ডেমো লিড: ${shopName}`,
        body: `${ownerName || shopName} verified interactive demo (${row.locked_category || 'general'}).`,
        shopName,
        mobileKey,
        gmail,
        leadId,
        shopId: null,
        signupId: null,
        createdAtMs: Number(row.verified_at_ms) || ts,
      });
    } else {
      const prevSources = safeJsonParse<string[]>(existing.sources_seen_json, [existing.source]);
      const nextSources = Array.isArray(prevSources) ? [...new Set(prevSources)] : [existing.source];
      const wasNewSource = !nextSources.includes('DEMO');
      if (wasNewSource) {
        nextSources.push('DEMO');
        mergedLeads += 1;
      }
      const nextOwnerName = existing.owner_name || cleanText(row.owner_name, 0, 120) || '';
      const nextCategory = existing.business_category || row.locked_category || '';
      const nextVisitCount = Math.max(Number(existing.demo_visit_count ?? 0), Number(row.visit_count ?? 1));
      const nextLastVisit = Math.max(Number(existing.demo_last_visit_ms ?? 0), Number(row.last_visit_ms ?? ts));
      const nextVerified = existing.demo_verified_at_ms ?? (Number(row.verified_at_ms) || ts);

      await db
        .prepare(`
          UPDATE saas_crm_leads
          SET sources_seen_json = ?,
              owner_name = ?,
              business_category = ?,
              demo_verified_at_ms = ?,
              demo_last_visit_ms = ?,
              demo_visit_count = ?,
              updated_at_ms = ?
          WHERE lead_id = ?
        `)
        .bind(
          JSON.stringify(nextSources),
          nextOwnerName,
          nextCategory,
          nextVerified,
          nextLastVisit,
          nextVisitCount,
          ts,
          existing.lead_id,
        )
        .run();

      await insertNotificationIfNew(db, {
        dedupeKey: `demo:${canonicalGmail || mobileKey}`,
        kind: 'NEW_DEMO_LEAD',
        title: `New Demo Lead: ${existing.shop_name}`,
        titleBn: `নতুন ডেমো লিড: ${existing.shop_name}`,
        body: `${nextOwnerName || existing.shop_name} verified interactive demo (${nextCategory || 'general'}).`,
        shopName: existing.shop_name,
        mobileKey: existing.mobile_key ?? mobileKey,
        gmail: existing.gmail ?? gmail,
        leadId: existing.lead_id,
        shopId: existing.shop_id,
        signupId: existing.signup_id,
        createdAtMs: Number(row.verified_at_ms) || ts,
      });
    }
  }

  // 2. Sync Trial signups from CONTROL_DB.platform_signup_requests
  const hasFunnel = Boolean(
    await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'platform_signup_funnel_metadata' LIMIT 1")
      .first()
      .catch(() => null),
  );
  const signupsRes = await db
    .prepare(`
      SELECT
        r.signup_id, r.gmail, r.mobile_key, r.business_name, r.business_category,
        r.status, r.shop_id, r.created_at_ms
        ${hasFunnel ? ', fm.trial_days' : ''}
      FROM platform_signup_requests r
      ${hasFunnel ? 'LEFT JOIN platform_signup_funnel_metadata fm ON fm.signup_id = r.signup_id' : ''}
      ORDER BY r.created_at_ms DESC
      LIMIT 500
    `)
    .all<SignupSyncRow>();
  const signupRows = signupsRes?.results || [];

  for (const s of signupRows) {
    const emailNorm = normalizeLeadEmail(s.gmail);
    const mobileKey = normalizeBdMobileNumber(s.mobile_key);
    const canonicalGmail = emailNorm?.canonicalGmail ?? null;
    const gmail = emailNorm?.gmail ?? null;
    if (!canonicalGmail && !mobileKey) continue;

    const existing = await db
      .prepare(`
        SELECT * FROM saas_crm_leads
        WHERE signup_id = ?
           OR (? IS NOT NULL AND shop_id = ?)
           OR (? IS NOT NULL AND canonical_gmail = ?)
           OR (? IS NOT NULL AND mobile_key = ?)
        LIMIT 1
      `)
      .bind(s.signup_id, s.shop_id, s.shop_id, canonicalGmail, canonicalGmail, mobileKey, mobileKey)
      .first<RawCrmLeadRow>();

    const desiredStage: CrmLeadStage = s.status === 'APPROVED' ? 'TRIAL_ACTIVE' : 'NEW_LEAD';

    if (!existing) {
      const leadId = crypto.randomUUID();
      const shopName = cleanText(s.business_name, 1, 120) || 'Trial Signup';
      await db
        .prepare(`
          INSERT INTO saas_crm_leads(
            lead_id, source, sources_seen_json, stage, shop_name, owner_name,
            gmail, canonical_gmail, mobile_key, whatsapp_number, business_category,
            district, target_plan, demo_verified_at_ms, demo_last_visit_ms, demo_visit_count,
            signup_id, shop_id, next_followup_at_ms, last_contacted_at_ms, last_contact_channel,
            notes_summary, assigned_admin_id, created_at_ms, updated_at_ms
          ) VALUES (?, 'TRIAL', '["TRIAL"]', ?, ?, '', ?, ?, ?, ?, ?, '', '', NULL, NULL, 0, ?, ?, NULL, NULL, NULL, '', NULL, ?, ?)
        `)
        .bind(
          leadId,
          desiredStage,
          shopName,
          gmail,
          canonicalGmail,
          mobileKey,
          mobileKey || '',
          s.business_category || '',
          s.signup_id,
          s.shop_id,
          Number(s.created_at_ms) || ts,
          ts,
        )
        .run();
      createdLeads += 1;

      await insertNotificationIfNew(db, {
        dedupeKey: `trial:${s.signup_id}`,
        kind: 'NEW_TRIAL_SIGNUP',
        title: `New Trial Signup: ${shopName}`,
        titleBn: `নতুন ট্রায়াল সাইনআপ: ${shopName}`,
        body: `${shopName} (${s.business_category}) submitted trial registration (${s.status}).`,
        shopName,
        mobileKey,
        gmail,
        leadId,
        shopId: s.shop_id,
        signupId: s.signup_id,
        createdAtMs: Number(s.created_at_ms) || ts,
      });
    } else {
      const prevSources = safeJsonParse<string[]>(existing.sources_seen_json, [existing.source]);
      const nextSources = Array.isArray(prevSources) ? [...new Set(prevSources)] : [existing.source];
      const wasNewSource = !nextSources.includes('TRIAL');
      if (wasNewSource) {
        nextSources.push('TRIAL');
        mergedLeads += 1;
      }
      const promotable = ['NEW_LEAD', 'CONTACTED', 'DEMO_ACTIVE'].includes(existing.stage);
      const nextStage: CrmLeadStage =
        promotable && s.status === 'APPROVED' ? 'TRIAL_ACTIVE' : existing.stage;
      const nextSignupId = existing.signup_id || s.signup_id;
      const nextShopId = existing.shop_id || s.shop_id;
      const nextCategory = existing.business_category || s.business_category || '';

      await db
        .prepare(`
          UPDATE saas_crm_leads
          SET sources_seen_json = ?,
              stage = ?,
              business_category = ?,
              signup_id = ?,
              shop_id = ?,
              updated_at_ms = ?
          WHERE lead_id = ?
        `)
        .bind(
          JSON.stringify(nextSources),
          nextStage,
          nextCategory,
          nextSignupId,
          nextShopId,
          ts,
          existing.lead_id,
        )
        .run();

      if (wasNewSource) {
        await db
          .prepare(`
            INSERT INTO saas_crm_activities(
              activity_id, lead_id, channel, outcome, message_preview, note,
              next_followup_at_ms, actor_id, actor_name, created_at_ms
            ) VALUES (?, ?, 'SYSTEM_EVENT', 'NONE', '', ?, NULL, 'system', 'HisabIQ CRM Sync', ?)
          `)
          .bind(
            crypto.randomUUID(),
            existing.lead_id,
            `Auto-merged Trial signup (${s.business_name}) into existing ${existing.source} lead`,
            ts,
          )
          .run();
      }

      await insertNotificationIfNew(db, {
        dedupeKey: `trial:${s.signup_id}`,
        kind: 'NEW_TRIAL_SIGNUP',
        title: `New Trial Signup: ${s.business_name}`,
        titleBn: `নতুন ট্রায়াল সাইনআপ: ${s.business_name}`,
        body: `${s.business_name} (${s.business_category}) submitted trial registration (${s.status}).`,
        shopName: s.business_name,
        mobileKey: existing.mobile_key ?? mobileKey,
        gmail: existing.gmail ?? gmail,
        leadId: existing.lead_id,
        shopId: nextShopId,
        signupId: s.signup_id,
        createdAtMs: Number(s.created_at_ms) || ts,
      });
    }
  }

  // 3. Auto-convert leads linked to paid subscriptions or approved payments
  const paidOwnersRes = await db
    .prepare(`
      SELECT DISTINCT oa.owner_account_id
      FROM saas_owner_accounts oa
      LEFT JOIN saas_subscriptions s ON s.owner_account_id = oa.owner_account_id
      LEFT JOIN saas_plans p ON p.code = s.plan_code
      WHERE (s.status = 'ACTIVE' AND s.plan_code <> 'FREE' AND COALESCE(p.price_minor, 0) > 0)
         OR EXISTS(SELECT 1 FROM saas_payments pay WHERE pay.owner_account_id = oa.owner_account_id AND pay.status = 'APPROVED')
    `)
    .all<{ readonly owner_account_id: string }>();
  for (const row of paidOwnersRes?.results || []) {
    convertedLeads += await autoConvertCrmLeadForPaidOwner(db, {
      ownerAccountId: row.owner_account_id,
      nowMs: ts,
    });
  }

  // 4. Create deduped daily FOLLOWUP_DUE notifications for due/overdue leads
  const { dayKey, endMs } = dhakaDayBoundsMs(ts);
  const dueRes = await db
    .prepare(`
      SELECT lead_id, shop_name, owner_name, mobile_key, gmail, shop_id, signup_id, next_followup_at_ms
      FROM saas_crm_leads
      WHERE next_followup_at_ms IS NOT NULL
        AND next_followup_at_ms <= ?
        AND stage NOT IN ('CONVERTED_PAID', 'LOST')
      ORDER BY next_followup_at_ms ASC
      LIMIT 100
    `)
    .bind(endMs)
    .all<{
      readonly lead_id: string;
      readonly shop_name: string;
      readonly owner_name: string;
      readonly mobile_key: string | null;
      readonly gmail: string | null;
      readonly shop_id: string | null;
      readonly signup_id: string | null;
      readonly next_followup_at_ms: number;
    }>();
  for (const due of dueRes?.results || []) {
    await insertNotificationIfNew(db, {
      dedupeKey: `followup:${due.lead_id}:${dayKey}`,
      kind: 'FOLLOWUP_DUE',
      title: `Follow-up Due: ${due.shop_name}`,
      titleBn: `ফলো-আপ বাকি: ${due.shop_name}`,
      body: `Scheduled follow-up due for ${due.owner_name || due.shop_name}.`,
      shopName: due.shop_name,
      mobileKey: due.mobile_key,
      gmail: due.gmail,
      leadId: due.lead_id,
      shopId: due.shop_id,
      signupId: due.signup_id,
      createdAtMs: ts,
    });
  }

  return {
    status: 'ok',
    demoDbConnected: demoRead.connected,
    syncedDemoCount: demoRead.rows.length,
    syncedTrialCount: signupRows.length,
    createdLeads,
    mergedLeads,
    convertedLeads,
    syncedAtMs: ts,
  };
}

export async function listCrmLeads(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    search = '',
    stage = 'ALL',
    source = 'ALL',
    followupFilter = 'ALL',
    limit = 100,
    skipAutoSync = false,
    demoDb = null,
    nowMs = Date.now(),
  }: {
    readonly search?: unknown;
    readonly stage?: unknown;
    readonly source?: unknown;
    readonly followupFilter?: unknown;
    readonly limit?: unknown;
    readonly skipAutoSync?: unknown;
    readonly demoDb?: D1DatabaseLike | null;
    readonly nowMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const demoDbConnected = typeof demoDb?.prepare === 'function';
  if (!(await hasCrmTables(db))) {
    return {
      status: 'ok',
      demoDbConnected,
      counts: {
        total: 0,
        newLead: 0,
        contacted: 0,
        demoActive: 0,
        trialActive: 0,
        followUp: 0,
        negotiating: 0,
        convertedPaid: 0,
        lost: 0,
        dueFollowups: 0,
      },
      leads: [],
    };
  }

  if (skipAutoSync !== true) {
    await syncCrmLeadsFromSources(db, demoDb, { nowMs: ts }).catch(() => {});
  }

  const { startMs, endMs } = dhakaDayBoundsMs(ts);
  const countRows = await db
    .prepare(`
      SELECT stage, COUNT(*) AS n
      FROM saas_crm_leads
      GROUP BY stage
    `)
    .all<{ readonly stage: string; readonly n: number }>();
  const byStage = new Map<string, number>();
  let total = 0;
  for (const r of countRows?.results || []) {
    const n = Number(r.n ?? 0);
    byStage.set(r.stage, n);
    total += n;
  }
  const dueRow = await db
    .prepare(`
      SELECT COUNT(*) AS n
      FROM saas_crm_leads
      WHERE next_followup_at_ms IS NOT NULL
        AND next_followup_at_ms <= ?
        AND stage NOT IN ('CONVERTED_PAID', 'LOST')
    `)
    .bind(endMs)
    .first<{ readonly n?: number }>();

  const clauses: string[] = [];
  const binds: unknown[] = [];

  if (typeof search === 'string' && search.trim()) {
    const escaped = search.trim().toLowerCase().slice(0, 100).replace(/[\\\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    clauses.push(
      "(LOWER(l.shop_name) LIKE ? ESCAPE '\\' OR LOWER(l.owner_name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(l.gmail, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(l.mobile_key, '')) LIKE ? ESCAPE '\\' OR LOWER(l.district) LIKE ? ESCAPE '\\')",
    );
    binds.push(like, like, like, like, like);
  }
  if (typeof stage === 'string' && VALID_STAGES.has(stage.trim().toUpperCase())) {
    clauses.push('l.stage = ?');
    binds.push(stage.trim().toUpperCase());
  }
  if (typeof source === 'string' && VALID_SOURCES.has(source.trim().toUpperCase())) {
    const src = source.trim().toUpperCase();
    clauses.push("(l.source = ? OR l.sources_seen_json LIKE ?)");
    binds.push(src, `%"${src}"%`);
  }
  const ff = typeof followupFilter === 'string' ? followupFilter.trim().toUpperCase() : 'ALL';
  if (ff === 'OVERDUE') {
    clauses.push("l.next_followup_at_ms IS NOT NULL AND l.next_followup_at_ms < ? AND l.stage NOT IN ('CONVERTED_PAID', 'LOST')");
    binds.push(startMs);
  } else if (ff === 'DUE_TODAY') {
    clauses.push("l.next_followup_at_ms IS NOT NULL AND l.next_followup_at_ms BETWEEN ? AND ? AND l.stage NOT IN ('CONVERTED_PAID', 'LOST')");
    binds.push(startMs, endMs);
  } else if (ff === 'UPCOMING') {
    clauses.push("l.next_followup_at_ms IS NOT NULL AND l.next_followup_at_ms > ?");
    binds.push(endMs);
  } else if (ff === 'NONE') {
    clauses.push('l.next_followup_at_ms IS NULL');
  }

  const safeLimit = parseSafeLimit(limit, 100, 200);
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const hasFunnel = Boolean(
    await db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'platform_signup_funnel_metadata' LIMIT 1")
      .first()
      .catch(() => null),
  );

  const leadsRes = await db
    .prepare(`
      SELECT
        l.*,
        sr.status AS signup_status,
        ${hasFunnel ? 'fm.trial_days' : 'NULL'} AS trial_days,
        CASE WHEN l.shop_id IS NOT NULL THEN COALESCE(lc.state, 'ACTIVE') ELSE NULL END AS shop_lifecycle_state,
        (SELECT COUNT(*) FROM saas_crm_activities a WHERE a.lead_id = l.lead_id) AS activity_count
      FROM saas_crm_leads l
      LEFT JOIN platform_signup_requests sr ON sr.signup_id = l.signup_id
      ${hasFunnel ? 'LEFT JOIN platform_signup_funnel_metadata fm ON fm.signup_id = l.signup_id' : ''}
      LEFT JOIN saas_shop_lifecycle lc ON lc.shop_id = l.shop_id
      ${whereSql}
      ORDER BY l.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<RawCrmLeadRow>();

  return {
    status: 'ok',
    demoDbConnected,
    counts: {
      total,
      newLead: byStage.get('NEW_LEAD') ?? 0,
      contacted: byStage.get('CONTACTED') ?? 0,
      demoActive: byStage.get('DEMO_ACTIVE') ?? 0,
      trialActive: byStage.get('TRIAL_ACTIVE') ?? 0,
      followUp: byStage.get('FOLLOW_UP') ?? 0,
      negotiating: byStage.get('NEGOTIATING') ?? 0,
      convertedPaid: byStage.get('CONVERTED_PAID') ?? 0,
      lost: byStage.get('LOST') ?? 0,
      dueFollowups: Number(dueRow?.n ?? 0),
    },
    leads: (leadsRes?.results || []).map(mapLeadRow),
  };
}

export async function readCrmTemplatesInternal(db: D1DatabaseLike): Promise<readonly CrmOutreachTemplate[]> {
  try {
    const row = await db
      .prepare("SELECT value_json FROM saas_platform_settings WHERE key = 'crm_outreach_templates' LIMIT 1")
      .first<{ readonly value_json?: string }>();
    if (!row?.value_json) return DEFAULT_CRM_TEMPLATES;
    const parsed = safeJsonParse<unknown>(row.value_json, null);
    if (!Array.isArray(parsed)) return DEFAULT_CRM_TEMPLATES;
    const clean = parsed.filter(
      (item): item is CrmOutreachTemplate =>
        isPlainObject(item) &&
        typeof item.id === 'string' &&
        typeof item.key === 'string' &&
        typeof item.title === 'string' &&
        typeof item.bodyBn === 'string' &&
        typeof item.bodyEn === 'string',
    );
    return clean.length > 0 ? clean : DEFAULT_CRM_TEMPLATES;
  } catch {
    return DEFAULT_CRM_TEMPLATES;
  }
}

export async function getCrmLeadDetail(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { leadId }: { readonly leadId?: unknown } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };
  if (!isUuid(leadId)) {
    return { status: 'invalid', code: 'INVALID_LEAD_ID', error: 'Valid leadId (UUID) is required.' };
  }
  const lead = await fetchCrmLeadById(db, leadId);
  if (!lead) {
    return { status: 'not-found', code: 'CRM_LEAD_NOT_FOUND', error: 'CRM lead not found.' };
  }
  const actRes = await db
    .prepare(`
      SELECT * FROM saas_crm_activities
      WHERE lead_id = ?
      ORDER BY created_at_ms DESC, rowid DESC
      LIMIT 100
    `)
    .bind(leadId)
    .all<RawActivityRow>();
  const templates = await readCrmTemplatesInternal(db);

  return {
    status: 'ok',
    lead,
    activities: (actRes?.results || []).map(mapActivityRow),
    templates,
  };
}

export async function createCrmLead(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    shopName,
    ownerName = '',
    mobile,
    whatsappNumber = '',
    gmail = '',
    businessCategory = '',
    district = '',
    targetPlan = '',
    stage = 'NEW_LEAD',
    nextFollowupAtMs = null,
    notesSummary = '',
    actorSubject,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };

  const cleanShopName = cleanText(shopName, 2, 120);
  const cleanOwnerName = cleanText(ownerName ?? '', 0, 120);
  const mobileKey = normalizeBdMobileNumber(mobile);
  const emailNorm = gmail ? normalizeLeadEmail(gmail) : null;
  if (gmail && typeof gmail === 'string' && gmail.trim() && !emailNorm) {
    return { status: 'invalid', code: 'INVALID_GMAIL', error: 'Invalid email address.' };
  }
  if (!cleanShopName || cleanOwnerName === null || (!mobileKey && !emailNorm)) {
    return {
      status: 'invalid',
      code: 'INVALID_CRM_LEAD_INPUT',
      error: 'Valid shopName and Bangladeshi mobile (01XXXXXXXXX) or email are required.',
    };
  }
  const cleanWhatsapp =
    typeof whatsappNumber === 'string' && whatsappNumber.trim()
      ? (normalizeBdMobileNumber(whatsappNumber) ?? cleanText(whatsappNumber, 0, 24) ?? '')
      : (mobileKey ?? '');
  const cleanCategory = cleanText(businessCategory ?? '', 0, 64) ?? '';
  const cleanDistrict = cleanText(district ?? '', 0, 80) ?? '';
  const cleanPlan = cleanText(targetPlan ?? '', 0, 32) ?? '';
  const cleanNotes = cleanText(notesSummary ?? '', 0, 2000) ?? '';
  const normalizedStage =
    typeof stage === 'string' && VALID_STAGES.has(stage.trim().toUpperCase())
      ? (stage.trim().toUpperCase() as CrmLeadStage)
      : 'NEW_LEAD';
  const followupMs =
    nextFollowupAtMs === null || nextFollowupAtMs === undefined || nextFollowupAtMs === ''
      ? null
      : parseTimestampMs(Number(nextFollowupAtMs));
  if (nextFollowupAtMs !== null && nextFollowupAtMs !== undefined && nextFollowupAtMs !== '' && followupMs === null) {
    return { status: 'invalid', code: 'INVALID_FOLLOWUP_TIME', error: 'Invalid nextFollowupAtMs timestamp.' };
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const duplicate = await db
    .prepare(`
      SELECT lead_id FROM saas_crm_leads
      WHERE (? IS NOT NULL AND canonical_gmail = ?)
         OR (? IS NOT NULL AND mobile_key = ?)
      LIMIT 1
    `)
    .bind(emailNorm?.canonicalGmail ?? null, emailNorm?.canonicalGmail ?? null, mobileKey, mobileKey)
    .first<{ readonly lead_id: string }>();
  if (duplicate) {
    return {
      status: 'conflict',
      code: 'CRM_LEAD_DUPLICATE',
      error: 'A CRM lead with this mobile or Gmail already exists.',
      existingLeadId: duplicate.lead_id,
    };
  }

  const leadId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const actor = typeof actorSubject === 'string' && actorSubject.trim() ? actorSubject.trim() : admin.subject;
  const h = admin.sessionHash;

  try {
    const batchRes = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CRM_LEAD_CREATED', 'CRM_LEAD', ?, ?, ? ${admin.fromSql}
          RETURNING id
        `)
        .bind(auditId, leadId, JSON.stringify({ shopName: cleanShopName, mobileKey, gmail: emailNorm?.gmail ?? null }), ts, h),
      db
        .prepare(`
          INSERT INTO saas_crm_leads(
            lead_id, source, sources_seen_json, stage, shop_name, owner_name,
            gmail, canonical_gmail, mobile_key, whatsapp_number, business_category,
            district, target_plan, demo_verified_at_ms, demo_last_visit_ms, demo_visit_count,
            signup_id, shop_id, next_followup_at_ms, last_contacted_at_ms, last_contact_channel,
            notes_summary, assigned_admin_id, created_at_ms, updated_at_ms
          )
          SELECT ?, 'MANUAL', '["MANUAL"]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, NULL, ?, NULL, NULL, ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          leadId,
          normalizedStage,
          cleanShopName,
          cleanOwnerName,
          emailNorm?.gmail ?? null,
          emailNorm?.canonicalGmail ?? null,
          mobileKey,
          cleanWhatsapp,
          cleanCategory,
          cleanDistrict,
          cleanPlan,
          followupMs,
          cleanNotes,
          actor,
          ts,
          ts,
          auditId,
        ),
    ]);
    if (batchRes[0]?.results?.length !== 1) {
      return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session expired.' };
    }
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      const dup = await db
        .prepare(`
          SELECT lead_id FROM saas_crm_leads
          WHERE (? IS NOT NULL AND canonical_gmail = ?) OR (? IS NOT NULL AND mobile_key = ?)
          LIMIT 1
        `)
        .bind(emailNorm?.canonicalGmail ?? null, emailNorm?.canonicalGmail ?? null, mobileKey, mobileKey)
        .first<{ readonly lead_id: string }>();
      return {
        status: 'conflict',
        code: 'CRM_LEAD_DUPLICATE',
        error: 'A CRM lead with this mobile or Gmail already exists.',
        existingLeadId: dup?.lead_id ?? null,
      };
    }
    throw err;
  }

  const lead = await fetchCrmLeadById(db, leadId);
  return { status: 'ok', lead };
}

export async function updateCrmLead(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    leadId,
    shopName,
    ownerName,
    mobile,
    whatsappNumber,
    gmail,
    businessCategory,
    district,
    targetPlan,
    stage,
    nextFollowupAtMs,
    notesSummary,
    actorSubject,
    actorName = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };
  if (!isUuid(leadId)) {
    return { status: 'invalid', code: 'INVALID_LEAD_ID', error: 'Valid leadId (UUID) is required.' };
  }
  const existing = await db
    .prepare('SELECT * FROM saas_crm_leads WHERE lead_id = ? LIMIT 1')
    .bind(leadId)
    .first<RawCrmLeadRow>();
  if (!existing) {
    return { status: 'not-found', code: 'CRM_LEAD_NOT_FOUND', error: 'CRM lead not found.' };
  }

  const nextShopName = shopName !== undefined ? cleanText(shopName, 2, 120) : existing.shop_name;
  if (!nextShopName) return { status: 'invalid', code: 'INVALID_SHOP_NAME', error: 'shopName must be 2–120 chars.' };

  const nextOwnerName = ownerName !== undefined ? cleanText(ownerName, 0, 120) : existing.owner_name;
  if (nextOwnerName === null) return { status: 'invalid', code: 'INVALID_OWNER_NAME', error: 'Invalid ownerName.' };

  let nextMobileKey = existing.mobile_key;
  if (mobile !== undefined) {
    if (mobile === null || mobile === '') {
      nextMobileKey = null;
    } else {
      const m = normalizeBdMobileNumber(mobile);
      if (!m) return { status: 'invalid', code: 'INVALID_MOBILE', error: 'Invalid BD mobile number.' };
      nextMobileKey = m;
    }
  }

  let nextGmail = existing.gmail;
  let nextCanonicalGmail = existing.canonical_gmail;
  if (gmail !== undefined) {
    if (gmail === null || gmail === '') {
      nextGmail = null;
      nextCanonicalGmail = null;
    } else {
      const e = normalizeLeadEmail(gmail);
      if (!e) return { status: 'invalid', code: 'INVALID_GMAIL', error: 'Invalid email address.' };
      nextGmail = e.gmail;
      nextCanonicalGmail = e.canonicalGmail;
    }
  }

  let nextWhatsapp = existing.whatsapp_number;
  if (whatsappNumber !== undefined) {
    if (whatsappNumber === null || whatsappNumber === '') {
      nextWhatsapp = '';
    } else if (typeof whatsappNumber === 'string') {
      nextWhatsapp = normalizeBdMobileNumber(whatsappNumber) ?? cleanText(whatsappNumber, 0, 24) ?? '';
    }
  }

  const nextCategory =
    businessCategory !== undefined ? (cleanText(businessCategory, 0, 64) ?? '') : existing.business_category;
  const nextDistrict = district !== undefined ? (cleanText(district, 0, 80) ?? '') : existing.district;
  const nextPlan = targetPlan !== undefined ? (cleanText(targetPlan, 0, 32) ?? '') : existing.target_plan;
  const nextNotes = notesSummary !== undefined ? (cleanText(notesSummary, 0, 2000) ?? '') : existing.notes_summary;

  let nextStage: CrmLeadStage = existing.stage;
  if (stage !== undefined) {
    const candidate = typeof stage === 'string' ? stage.trim().toUpperCase() : '';
    if (!VALID_STAGES.has(candidate)) {
      return { status: 'invalid', code: 'INVALID_STAGE', error: 'Invalid CRM stage.' };
    }
    nextStage = candidate as CrmLeadStage;
  }

  let nextFollowup = existing.next_followup_at_ms;
  if (nextFollowupAtMs !== undefined) {
    if (nextFollowupAtMs === null || nextFollowupAtMs === '') {
      nextFollowup = null;
    } else {
      const parsedTs = parseTimestampMs(Number(nextFollowupAtMs));
      if (parsedTs === null) {
        return { status: 'invalid', code: 'INVALID_FOLLOWUP_TIME', error: 'Invalid nextFollowupAtMs.' };
      }
      nextFollowup = parsedTs;
    }
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const actor = typeof actorSubject === 'string' && actorSubject.trim() ? actorSubject.trim() : admin.subject;
  const cleanActorName = typeof actorName === 'string' ? actorName.slice(0, 120) : '';

  const stmts = [
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, NULL, ?, 'CRM_LEAD_UPDATED', 'CRM_LEAD', ?, ?, ? ${admin.fromSql}
        RETURNING id
      `)
      .bind(auditId, existing.shop_id, leadId, JSON.stringify({ previousStage: existing.stage, nextStage }), ts, h),
    db
      .prepare(`
        UPDATE saas_crm_leads
        SET shop_name = ?,
            owner_name = ?,
            gmail = ?,
            canonical_gmail = ?,
            mobile_key = ?,
            whatsapp_number = ?,
            business_category = ?,
            district = ?,
            target_plan = ?,
            stage = ?,
            next_followup_at_ms = ?,
            notes_summary = ?,
            updated_at_ms = ?
        WHERE lead_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(
        nextShopName,
        nextOwnerName,
        nextGmail,
        nextCanonicalGmail,
        nextMobileKey,
        nextWhatsapp,
        nextCategory,
        nextDistrict,
        nextPlan,
        nextStage,
        nextFollowup,
        nextNotes,
        ts,
        leadId,
        auditId,
      ),
  ];

  if (nextStage !== existing.stage) {
    stmts.push(
      db
        .prepare(`
          INSERT INTO saas_crm_activities(
            activity_id, lead_id, channel, outcome, message_preview, note,
            next_followup_at_ms, actor_id, actor_name, created_at_ms
          )
          SELECT ?, ?, 'STAGE_CHANGE', 'NONE', '', ?, ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        `)
        .bind(
          crypto.randomUUID(),
          leadId,
          `Stage changed from ${existing.stage} to ${nextStage}`,
          nextFollowup,
          actor,
          cleanActorName,
          ts,
          auditId,
        ),
    );
  }

  try {
    const res = await db.batch<D1QueryResultLike>(stmts);
    if (res[0]?.results?.length !== 1) {
      return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session expired.' };
    }
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return { status: 'conflict', code: 'CRM_LEAD_DUPLICATE', error: 'Another CRM lead already uses this Gmail or mobile.' };
    }
    throw err;
  }

  const lead = await fetchCrmLeadById(db, leadId);
  return { status: 'ok', lead };
}

export async function createCrmActivity(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    leadId,
    channel,
    outcome = 'NONE',
    messagePreview = '',
    note = '',
    nextFollowupAtMs,
    newStage,
    actorId,
    actorName = '',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };
  if (!isUuid(leadId)) {
    return { status: 'invalid', code: 'INVALID_LEAD_ID', error: 'Valid leadId (UUID) is required.' };
  }
  const cleanChannel = typeof channel === 'string' ? channel.trim().toUpperCase() : '';
  const cleanOutcome = typeof outcome === 'string' ? outcome.trim().toUpperCase() : 'NONE';
  if (!VALID_CREATE_CHANNELS.has(cleanChannel) || !VALID_OUTCOMES.has(cleanOutcome)) {
    return { status: 'invalid', code: 'INVALID_ACTIVITY_INPUT', error: 'Valid channel (CALL|WHATSAPP|SMS|NOTE) and outcome are required.' };
  }
  const cleanPreview = cleanText(messagePreview ?? '', 0, 1000) ?? '';
  const cleanNote = cleanText(note ?? '', 0, 2000);
  if (cleanNote === null) {
    return { status: 'invalid', code: 'INVALID_NOTE', error: 'Invalid activity note.' };
  }
  const existing = await db
    .prepare('SELECT * FROM saas_crm_leads WHERE lead_id = ? LIMIT 1')
    .bind(leadId)
    .first<RawCrmLeadRow>();
  if (!existing) {
    return { status: 'not-found', code: 'CRM_LEAD_NOT_FOUND', error: 'CRM lead not found.' };
  }

  let targetStage: CrmLeadStage = existing.stage;
  if (newStage !== undefined && newStage !== null && newStage !== '') {
    const cand = typeof newStage === 'string' ? newStage.trim().toUpperCase() : '';
    if (!VALID_STAGES.has(cand)) {
      return { status: 'invalid', code: 'INVALID_STAGE', error: 'Invalid newStage.' };
    }
    targetStage = cand as CrmLeadStage;
  } else if (existing.stage === 'NEW_LEAD' && ['CALL', 'WHATSAPP', 'SMS'].includes(cleanChannel)) {
    targetStage = 'CONTACTED';
  }

  let targetFollowup = existing.next_followup_at_ms;
  let activityFollowup: number | null = null;
  if (nextFollowupAtMs !== undefined && nextFollowupAtMs !== null && nextFollowupAtMs !== '') {
    const parsedTs = parseTimestampMs(Number(nextFollowupAtMs));
    if (parsedTs === null) {
      return { status: 'invalid', code: 'INVALID_FOLLOWUP_TIME', error: 'Invalid nextFollowupAtMs.' };
    }
    targetFollowup = parsedTs;
    activityFollowup = parsedTs;
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const activityId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const resolvedActorId = typeof actorId === 'string' && actorId.trim() ? actorId.trim() : admin.subject;
  const resolvedActorName = typeof actorName === 'string' ? actorName.trim().slice(0, 120) : '';

  const res = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, NULL, ?, 'CRM_ACTIVITY_LOGGED', 'CRM_LEAD', ?, ?, ? ${admin.fromSql}
        RETURNING id
      `)
      .bind(auditId, existing.shop_id, leadId, JSON.stringify({ activityId, channel: cleanChannel, outcome: cleanOutcome }), ts, h),
    db
      .prepare(`
        INSERT INTO saas_crm_activities(
          activity_id, lead_id, channel, outcome, message_preview, note,
          next_followup_at_ms, actor_id, actor_name, created_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(
        activityId,
        leadId,
        cleanChannel,
        cleanOutcome,
        cleanPreview,
        cleanNote,
        activityFollowup,
        resolvedActorId,
        resolvedActorName,
        ts,
        auditId,
      ),
    db
      .prepare(`
        UPDATE saas_crm_leads
        SET stage = ?,
            next_followup_at_ms = ?,
            last_contacted_at_ms = ?,
            last_contact_channel = ?,
            updated_at_ms = ?
        WHERE lead_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(targetStage, targetFollowup, ts, cleanChannel, ts, leadId, auditId),
  ]);

  if (res[0]?.results?.length !== 1) {
    return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session expired.' };
  }

  const activityRow = await db
    .prepare('SELECT * FROM saas_crm_activities WHERE activity_id = ? LIMIT 1')
    .bind(activityId)
    .first<RawActivityRow>();
  const lead = await fetchCrmLeadById(db, leadId);
  return {
    status: 'ok',
    activity: activityRow ? mapActivityRow(activityRow) : null,
    lead,
  };
}

export async function getCrmOutreachTemplates(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };
  const templates = await readCrmTemplatesInternal(db);
  return { status: 'ok', templates };
}

export async function updateCrmOutreachTemplates(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { templates, nowMs = Date.now() }: { readonly templates?: unknown; readonly nowMs?: number } = {},
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function' || typeof db?.batch !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session required.' };

  if (!Array.isArray(templates) || templates.length === 0 || templates.length > 25) {
    return { status: 'invalid', code: 'INVALID_TEMPLATES', error: 'Provide 1 to 25 valid outreach templates.' };
  }

  const normalized: CrmOutreachTemplate[] = [];
  const seenIds = new Set<string>();
  for (const raw of templates) {
    if (!isPlainObject(raw)) {
      return { status: 'invalid', code: 'INVALID_TEMPLATES', error: 'Each template must be an object.' };
    }
    const id = cleanText(raw.id, 2, 64);
    const key = cleanText(raw.key, 2, 64);
    const title = cleanText(raw.title, 2, 100);
    const titleBn = cleanText(raw.titleBn ?? '', 0, 100);
    const channel = typeof raw.channel === 'string' ? raw.channel.trim().toUpperCase() : '';
    const bodyBn = cleanText(raw.bodyBn, 2, 1000);
    const bodyEn = cleanText(raw.bodyEn, 2, 1000);
    if (
      !id ||
      !key ||
      !title ||
      titleBn === null ||
      !VALID_TEMPLATE_CHANNELS.has(channel) ||
      !bodyBn ||
      !bodyEn ||
      seenIds.has(id)
    ) {
      return { status: 'invalid', code: 'INVALID_TEMPLATES', error: 'Invalid outreach template entry.' };
    }
    seenIds.add(id);
    normalized.push({
      id,
      key,
      title,
      titleBn,
      channel: channel as 'WHATSAPP' | 'SMS' | 'BOTH',
      bodyBn,
      bodyEn,
    });
  }

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const serialized = JSON.stringify(normalized);

  const res = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_platform_settings(key, value_json, updated_by_subject, updated_at_ms)
        SELECT 'crm_outreach_templates', ?, f.subject, ? ${admin.fromSql}
        ON CONFLICT(key) DO UPDATE SET
          value_json = excluded.value_json,
          updated_by_subject = excluded.updated_by_subject,
          updated_at_ms = excluded.updated_at_ms
        WHERE ${admin.existsSql}
      `)
      .bind(serialized, ts, h, h),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'CRM_TEMPLATES_UPDATED', 'SETTINGS', 'crm_outreach_templates', ?, ? ${admin.fromSql}
        RETURNING id
      `)
      .bind(auditId, JSON.stringify({ count: normalized.length }), ts, h),
  ]);
  if (res[1]?.results?.length !== 1) {
    return { status: 'denied', code: 'UNAUTHENTICATED', error: 'Control Center session expired.' };
  }
  return { status: 'ok', templates: normalized };
}

export async function listAdminNotifications(
  db: D1DatabaseLike | null | undefined,
  {
    adminSubject,
    unreadOnly = false,
    limit = 30,
    demoDb = null,
    skipAutoSync = false,
    nowMs = Date.now(),
  }: {
    readonly adminSubject: string;
    readonly unreadOnly?: unknown;
    readonly limit?: unknown;
    readonly demoDb?: D1DatabaseLike | null;
    readonly skipAutoSync?: boolean;
    readonly nowMs?: number;
  },
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  const demoDbConnected = typeof demoDb?.prepare === 'function';
  if (!(await hasCrmTables(db))) {
    return { status: 'ok', unreadCount: 0, demoDbConnected, notifications: [] };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  if (!skipAutoSync) {
    await syncCrmLeadsFromSources(db, demoDb, { nowMs: ts }).catch(() => {});
  }

  const safeLimit = parseSafeLimit(limit, 30, 100);
  const onlyUnread = unreadOnly === true;

  const unreadRow = await db
    .prepare(`
      SELECT COUNT(*) AS n
      FROM saas_admin_notifications n
      LEFT JOIN saas_admin_notification_reads r
        ON r.notification_id = n.notification_id AND r.admin_subject = ?
      WHERE r.read_at_ms IS NULL
    `)
    .bind(adminSubject)
    .first<{ readonly n?: number }>();

  const rowsRes = await db
    .prepare(`
      SELECT n.*, r.read_at_ms
      FROM saas_admin_notifications n
      LEFT JOIN saas_admin_notification_reads r
        ON r.notification_id = n.notification_id AND r.admin_subject = ?
      ${onlyUnread ? 'WHERE r.read_at_ms IS NULL' : ''}
      ORDER BY n.created_at_ms DESC, n.rowid DESC
      LIMIT ?
    `)
    .bind(adminSubject, safeLimit)
    .all<RawNotificationRow>();

  return {
    status: 'ok',
    unreadCount: Number(unreadRow?.n ?? 0),
    demoDbConnected,
    notifications: (rowsRes?.results || []).map(mapNotificationRow),
  };
}

export async function markAdminNotificationsRead(
  db: D1DatabaseLike | null | undefined,
  {
    adminSubject,
    notificationIds,
    markAll = false,
    nowMs = Date.now(),
  }: {
    readonly adminSubject: string;
    readonly notificationIds?: unknown;
    readonly markAll?: unknown;
    readonly nowMs?: number;
  },
): Promise<Record<string, unknown>> {
  if (typeof db?.prepare !== 'function') {
    return { status: 'unavailable', code: 'CONTROL_DB_UNAVAILABLE', error: 'Control database unavailable.' };
  }
  if (!(await hasCrmTables(db))) {
    return { status: 'ok', markedCount: 0, unreadCount: 0 };
  }
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  let markedCount = 0;

  if (markAll === true) {
    const res = await db
      .prepare(`
        INSERT OR IGNORE INTO saas_admin_notification_reads(notification_id, admin_subject, read_at_ms)
        SELECT n.notification_id, ?, ?
        FROM saas_admin_notifications n
        WHERE NOT EXISTS(
          SELECT 1 FROM saas_admin_notification_reads r
          WHERE r.notification_id = n.notification_id AND r.admin_subject = ?
        )
      `)
      .bind(adminSubject, ts, adminSubject)
      .run();
    markedCount = Number(res?.meta?.changes ?? 0);
  } else if (Array.isArray(notificationIds) && notificationIds.length > 0 && notificationIds.length <= 100) {
    for (const id of notificationIds) {
      if (!isUuid(id)) continue;
      const res = await db
        .prepare(`
          INSERT OR IGNORE INTO saas_admin_notification_reads(notification_id, admin_subject, read_at_ms)
          SELECT n.notification_id, ?, ?
          FROM saas_admin_notifications n
          WHERE n.notification_id = ?
        `)
        .bind(adminSubject, ts, id)
        .run();
      markedCount += Number(res?.meta?.changes ?? 0);
    }
  } else {
    return { status: 'invalid', code: 'INVALID_MARK_READ_INPUT', error: 'Provide notificationIds array or markAll: true.' };
  }

  const unreadRow = await db
    .prepare(`
      SELECT COUNT(*) AS n
      FROM saas_admin_notifications n
      LEFT JOIN saas_admin_notification_reads r
        ON r.notification_id = n.notification_id AND r.admin_subject = ?
      WHERE r.read_at_ms IS NULL
    `)
    .bind(adminSubject)
    .first<{ readonly n?: number }>();

  return {
    status: 'ok',
    markedCount,
    unreadCount: Number(unreadRow?.n ?? 0),
  };
}
