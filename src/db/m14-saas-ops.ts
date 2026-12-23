/**
 * M14-W6: Control D1 Secondary SaaS Operations Adapter (Issue #1181).
 *
 * Modules backed by Control D1 migration `0020_control_saas_ops.sql`:
 * 1. Support Tickets (`saas_support_tickets`, immutable `saas_support_ticket_messages`)
 * 2. Platform Announcements (`saas_announcements`)
 * 3. Concierge & Onboarding Services (`saas_service_requests`)
 * 4. Tenant Data Requests (`saas_data_requests` — export/backup tracking, zero auto-delete)
 * 5. Bilingual Knowledge Base (`saas_kb_articles`)
 * 6. SMS Sender ID Approvals (`saas_sms_sender_requests`)
 *
 * Security & D1 invariants:
 * - Every D1 variable is literally named `db` and every D1 terminal is directly awaited (M03 Run 2).
 * - Admin mutations gate SQL writes on `CURRENT_PLATFORM_ADMIN_FROM` and append immutable `saas_audit_log` rows (`OPS_*`).
 * - Owner mutations/reads derive `ownerAccountId` strictly from authenticated `shopId` -> `saas_shop_billing_state`.
 * - Ticket internal notes (`is_internal = 1`) are NEVER returned to Owners.
 * - Announcements & KB for Owners strictly return `status = 'PUBLISHED'` only (plus audience/window filter).
 * - Zero SQL `DELETE`/`DROP`/`TRUNCATE` anywhere in this module.
 */
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1QueryResultLike,
} from '../types/worker-env.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from '../auth/platform-superadmin-session.ts';
import { requirePlatformSaasAdmin } from './m14-saas-commerce.ts';
import { resolveShopBillingContext } from './m14-tenant-portal.ts';
import {
  cleanText,
  isUniqueConstraintError,
  isUuid,
  parseSafeLimit,
  parseTimestampMs,
} from './m14-saas-validation.ts';

const TICKET_CATEGORIES: ReadonlySet<string> = new Set([
  'GENERAL',
  'BILLING_OR_SETUP',
  'TECHNICAL',
  'FEATURE_REQUEST',
  'DATA_OR_BACKUP',
]);
const TICKET_PRIORITIES: ReadonlySet<string> = new Set(['LOW', 'NORMAL', 'HIGH', 'URGENT']);
const TICKET_STATUSES: ReadonlySet<string> = new Set([
  'OPEN',
  'IN_PROGRESS',
  'WAITING_OWNER',
  'RESOLVED',
  'CLOSED',
]);
const ANNOUNCEMENT_AUDIENCES: ReadonlySet<string> = new Set(['ALL', 'TRIAL', 'ACTIVE', 'EXPIRED']);
const ANNOUNCEMENT_SEVERITIES: ReadonlySet<string> = new Set(['INFO', 'WARNING', 'CRITICAL']);
const PUBLISH_STATUSES: ReadonlySet<string> = new Set(['DRAFT', 'PUBLISHED', 'ARCHIVED']);
const SERVICE_TYPES: ReadonlySet<string> = new Set([
  'ONBOARDING',
  'DATA_MIGRATION',
  'CUSTOM_INVOICE',
  'TRAINING',
  'OTHER',
]);
const SERVICE_STATUSES: ReadonlySet<string> = new Set([
  'OPEN',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
]);
const DATA_REQUEST_TYPES: ReadonlySet<string> = new Set([
  'FULL_EXPORT',
  'BACKUP_COPY',
  'RETENTION_REVIEW',
  'ACCOUNT_CLOSURE_INQUIRY',
]);
const DATA_REQUEST_STATUSES: ReadonlySet<string> = new Set([
  'REQUESTED',
  'IN_PROGRESS',
  'FULFILLED',
  'REJECTED',
]);
const KB_CATEGORIES: ReadonlySet<string> = new Set([
  'GENERAL',
  'BILLING',
  'POS_SALES',
  'INVENTORY',
  'BACKUP_SECURITY',
  'SMS',
]);
const SENDER_STATUSES: ReadonlySet<string> = new Set(['PENDING', 'APPROVED', 'REJECTED']);
const SENDER_DECISIONS: ReadonlySet<string> = new Set(['APPROVED', 'REJECTED']);

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,94}[a-z0-9])$/;
const SENDER_ID_RE = /^[A-Za-z0-9]{3,11}$/;
const MULTILINE_SAFE_RE = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u;

function cleanMultiline(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  if (!MULTILINE_SAFE_RE.test(value)) return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

function generateOpsNumber(prefix: 'TKT' | 'SVC' | 'DREQ', nowMs: number): string {
  const shifted = new Date(nowMs + DHAKA_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}

async function hasOpsTables(db: D1DatabaseLike | null | undefined): Promise<boolean> {
  if (typeof db?.prepare !== 'function') return false;
  try {
    const row = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saas_sms_sender_requests' LIMIT 1")
      .first<{ readonly name?: string }>();
    return row?.name === 'saas_sms_sender_requests';
  } catch {
    return false;
  }
}

interface TicketRow {
  readonly ticket_id: string;
  readonly ticket_number: string;
  readonly owner_account_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly primary_email?: string | null;
  readonly subject: string;
  readonly category: string;
  readonly priority: string;
  readonly status: string;
  readonly created_by_actor: string;
  readonly assigned_admin: string;
  readonly last_message_at_ms: number;
  readonly resolved_at_ms: number | null;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface TicketMessageRow {
  readonly message_id: string;
  readonly ticket_id: string;
  readonly author_type: string;
  readonly author_id: string;
  readonly body: string;
  readonly is_internal: number;
  readonly created_at_ms: number;
}

interface AnnouncementRow {
  readonly announcement_id: string;
  readonly title: string;
  readonly title_bn: string;
  readonly body: string;
  readonly body_bn: string;
  readonly audience: string;
  readonly severity: string;
  readonly status: string;
  readonly starts_at_ms: number | null;
  readonly ends_at_ms: number | null;
  readonly created_by_subject: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface ServiceRow {
  readonly service_id: string;
  readonly service_number: string;
  readonly owner_account_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly primary_email?: string | null;
  readonly service_type: string;
  readonly title: string;
  readonly details: string;
  readonly status: string;
  readonly resolution_note: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface DataRequestRow {
  readonly request_id: string;
  readonly request_number: string;
  readonly owner_account_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly primary_email?: string | null;
  readonly request_type: string;
  readonly reason: string;
  readonly status: string;
  readonly resolution_note: string;
  readonly handled_by_subject: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface KbArticleRow {
  readonly article_id: string;
  readonly slug: string;
  readonly title: string;
  readonly title_bn: string;
  readonly category: string;
  readonly body: string;
  readonly body_bn: string;
  readonly status: string;
  readonly updated_by_subject: string;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

interface SmsSenderRow {
  readonly request_id: string;
  readonly owner_account_id: string;
  readonly shop_id: string;
  readonly display_name?: string | null;
  readonly primary_email?: string | null;
  readonly sender_id: string;
  readonly sample_message: string;
  readonly status: string;
  readonly decision_note: string;
  readonly decided_by_subject: string;
  readonly decided_at_ms: number | null;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
}

function mapTicket(r: TicketRow) {
  return {
    ticketId: r.ticket_id,
    ticketNumber: r.ticket_number,
    ownerAccountId: r.owner_account_id,
    shopId: r.shop_id,
    businessName: r.display_name || '',
    ownerEmail: r.primary_email || '',
    subject: r.subject,
    category: r.category,
    priority: r.priority,
    status: r.status,
    createdByActor: r.created_by_actor,
    assignedAdmin: r.assigned_admin || '',
    lastMessageAtMs: Number(r.last_message_at_ms),
    resolvedAtMs: r.resolved_at_ms != null ? Number(r.resolved_at_ms) : null,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapTicketMessage(r: TicketMessageRow, maskAdminId = false) {
  return {
    messageId: r.message_id,
    ticketId: r.ticket_id,
    authorType: r.author_type,
    authorId: maskAdminId && r.author_type === 'ADMIN' ? 'HisabIQ Support' : r.author_id,
    body: r.body,
    isInternal: Number(r.is_internal) === 1,
    createdAtMs: Number(r.created_at_ms),
  };
}

function mapAnnouncement(r: AnnouncementRow) {
  return {
    announcementId: r.announcement_id,
    title: r.title,
    titleBn: r.title_bn || '',
    body: r.body,
    bodyBn: r.body_bn || '',
    audience: r.audience,
    severity: r.severity,
    status: r.status,
    startsAtMs: r.starts_at_ms != null ? Number(r.starts_at_ms) : null,
    endsAtMs: r.ends_at_ms != null ? Number(r.ends_at_ms) : null,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapService(r: ServiceRow) {
  return {
    serviceId: r.service_id,
    serviceNumber: r.service_number,
    ownerAccountId: r.owner_account_id,
    shopId: r.shop_id,
    businessName: r.display_name || '',
    ownerEmail: r.primary_email || '',
    serviceType: r.service_type,
    title: r.title,
    details: r.details || '',
    status: r.status,
    resolutionNote: r.resolution_note || '',
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapDataRequest(r: DataRequestRow) {
  return {
    requestId: r.request_id,
    requestNumber: r.request_number,
    ownerAccountId: r.owner_account_id,
    shopId: r.shop_id,
    businessName: r.display_name || '',
    ownerEmail: r.primary_email || '',
    requestType: r.request_type,
    reason: r.reason,
    status: r.status,
    resolutionNote: r.resolution_note || '',
    handledBySubject: r.handled_by_subject || '',
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapKbArticle(r: KbArticleRow) {
  return {
    articleId: r.article_id,
    slug: r.slug,
    title: r.title,
    titleBn: r.title_bn || '',
    category: r.category,
    body: r.body,
    bodyBn: r.body_bn || '',
    status: r.status,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

function mapSmsSender(r: SmsSenderRow) {
  return {
    requestId: r.request_id,
    ownerAccountId: r.owner_account_id,
    shopId: r.shop_id,
    businessName: r.display_name || '',
    ownerEmail: r.primary_email || '',
    senderId: r.sender_id,
    sampleMessage: r.sample_message,
    status: r.status,
    decisionNote: r.decision_note || '',
    decidedAtMs: r.decided_at_ms != null ? Number(r.decided_at_ms) : null,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  };
}

/* ============================================================================
 * 1. SUPPORT TICKETS (Admin + Owner)
 * ========================================================================== */

export async function listAdminOpsTickets(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { status = null, shopId = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (typeof status === 'string' && status.trim()) {
    const norm = status.trim().toUpperCase();
    if (!TICKET_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid ticket status filter.' };
    clauses.push('t.status = ?');
    binds.push(norm);
  }
  if (shopId !== null && shopId !== undefined && shopId !== '') {
    if (!isUuid(shopId)) return { status: 'invalid', message: 'Invalid shopId filter.' };
    clauses.push('t.shop_id = ?');
    binds.push(shopId);
  }
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db!
    .prepare(`
      SELECT t.*, r.display_name, oa.primary_email
      FROM saas_support_tickets t
      LEFT JOIN platform_shop_reservations r ON r.shop_id = t.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = t.owner_account_id
      ${whereSql}
      ORDER BY t.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<TicketRow>();

  return { status: 'ok', tickets: (res?.results || []).map(mapTicket) };
}

export async function getAdminOpsTicketDetail(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { ticketId }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };
  if (!isUuid(ticketId)) return { status: 'invalid', message: 'Valid ticketId is required.' };

  const ticket = await db!
    .prepare(`
      SELECT t.*, r.display_name, oa.primary_email
      FROM saas_support_tickets t
      LEFT JOIN platform_shop_reservations r ON r.shop_id = t.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = t.owner_account_id
      WHERE t.ticket_id = ?
      LIMIT 1
    `)
    .bind(ticketId)
    .first<TicketRow>();
  if (!ticket) return { status: 'not-found', message: 'Support ticket not found.' };

  const msgs = await db!
    .prepare(`
      SELECT * FROM saas_support_ticket_messages
      WHERE ticket_id = ?
      ORDER BY created_at_ms ASC
      LIMIT 200
    `)
    .bind(ticketId)
    .all<TicketMessageRow>();

  return {
    status: 'ok',
    ticket: mapTicket(ticket),
    messages: (msgs?.results || []).map((m) => mapTicketMessage(m, false)),
  };
}

export async function replyAdminOpsTicket(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    ticketId,
    body,
    isInternal = false,
    status = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanBody = cleanMultiline(body, 1, 4000);
  if (!isUuid(ticketId) || !cleanBody) {
    return { status: 'invalid', message: 'Valid ticketId and message body (1–4000 chars) are required.' };
  }
  const internalFlag = isInternal === true ? 1 : 0;

  let nextStatus: string | null = null;
  if (status !== null && status !== undefined && status !== '') {
    const norm = typeof status === 'string' ? status.trim().toUpperCase() : '';
    if (!TICKET_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid ticket status.' };
    nextStatus = norm;
  }

  const existing = await db
    .prepare('SELECT * FROM saas_support_tickets WHERE ticket_id = ? LIMIT 1')
    .bind(ticketId)
    .first<TicketRow>();
  if (!existing) return { status: 'not-found', message: 'Support ticket not found.' };

  const effectiveStatus = nextStatus ?? existing.status;
  const resolvedAtMs =
    effectiveStatus === 'RESOLVED' || effectiveStatus === 'CLOSED'
      ? existing.resolved_at_ms ?? ts
      : null;
  const messageId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_support_ticket_messages(
          message_id, ticket_id, author_type, author_id, body, is_internal, created_at_ms
        )
        SELECT ?, ?, 'ADMIN', f.subject, ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING message_id
      `)
      .bind(messageId, ticketId, cleanBody, internalFlag, ts, h),
    db
      .prepare(`
        UPDATE saas_support_tickets
        SET status = ?, assigned_admin = ?, last_message_at_ms = ?, resolved_at_ms = ?, updated_at_ms = ?
        WHERE ticket_id = ?
          AND EXISTS(SELECT 1 FROM saas_support_ticket_messages WHERE message_id = ?)
      `)
      .bind(effectiveStatus, admin.subject, ts, resolvedAtMs, ts, ticketId, messageId),
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'OPS_TICKET_REPLY', 'SUPPORT_TICKET', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
          AND EXISTS(SELECT 1 FROM saas_support_ticket_messages WHERE message_id = ?)
      `)
      .bind(
        auditId,
        existing.owner_account_id,
        existing.shop_id,
        ticketId,
        JSON.stringify({ messageId, isInternal: internalFlag === 1, status: effectiveStatus }),
        ts,
        h,
        messageId,
      ),
  ]);

  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  const updated = await db
    .prepare(`
      SELECT t.*, r.display_name, oa.primary_email
      FROM saas_support_tickets t
      LEFT JOIN platform_shop_reservations r ON r.shop_id = t.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = t.owner_account_id
      WHERE t.ticket_id = ?
      LIMIT 1
    `)
    .bind(ticketId)
    .first<TicketRow>();

  return {
    status: 'created',
    message: {
      messageId,
      ticketId,
      authorType: 'ADMIN',
      authorId: admin.subject,
      body: cleanBody,
      isInternal: internalFlag === 1,
      createdAtMs: ts,
    },
    ticket: updated ? mapTicket(updated) : mapTicket({ ...existing, status: effectiveStatus, updated_at_ms: ts }),
  };
}

export async function updateAdminOpsTicketStatus(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { ticketId, status, priority = null, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  if (!isUuid(ticketId) || !TICKET_STATUSES.has(normStatus)) {
    return { status: 'invalid', message: 'Valid ticketId and status are required.' };
  }
  let normPriority: string | null = null;
  if (priority !== null && priority !== undefined && priority !== '') {
    const p = typeof priority === 'string' ? priority.trim().toUpperCase() : '';
    if (!TICKET_PRIORITIES.has(p)) return { status: 'invalid', message: 'Invalid ticket priority.' };
    normPriority = p;
  }

  const existing = await db
    .prepare('SELECT * FROM saas_support_tickets WHERE ticket_id = ? LIMIT 1')
    .bind(ticketId)
    .first<TicketRow>();
  if (!existing) return { status: 'not-found', message: 'Support ticket not found.' };

  const effectivePriority = normPriority ?? existing.priority;
  const resolvedAtMs =
    normStatus === 'RESOLVED' || normStatus === 'CLOSED'
      ? existing.resolved_at_ms ?? ts
      : null;
  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;

  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'OPS_TICKET_STATUS', 'SUPPORT_TICKET', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING id
      `)
      .bind(
        auditId,
        existing.owner_account_id,
        existing.shop_id,
        ticketId,
        JSON.stringify({ previousStatus: existing.status, status: normStatus, priority: effectivePriority }),
        ts,
        h,
      ),
    db
      .prepare(`
        UPDATE saas_support_tickets
        SET status = ?, priority = ?, assigned_admin = ?, resolved_at_ms = ?, updated_at_ms = ?
        WHERE ticket_id = ?
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(normStatus, effectivePriority, admin.subject, resolvedAtMs, ts, ticketId, auditId),
  ]);
  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  const updated = await db
    .prepare(`
      SELECT t.*, r.display_name, oa.primary_email
      FROM saas_support_tickets t
      LEFT JOIN platform_shop_reservations r ON r.shop_id = t.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = t.owner_account_id
      WHERE t.ticket_id = ?
      LIMIT 1
    `)
    .bind(ticketId)
    .first<TicketRow>();

  return { status: 'ok', ticket: updated ? mapTicket(updated) : mapTicket(existing) };
}

export async function listOwnerOpsTickets(
  db: D1DatabaseLike | null | undefined,
  { shopId, limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const billing = await resolveShopBillingContext(db, shopId, parseTimestampMs(nowMs) ?? Date.now());
  if (!billing.found || !billing.ownerAccountId) return { status: 'not-found', message: 'Owner account not found.' };

  const safeLimit = parseSafeLimit(limit, 50, 100);
  const res = await db!
    .prepare(`
      SELECT t.*, r.display_name, oa.primary_email
      FROM saas_support_tickets t
      LEFT JOIN platform_shop_reservations r ON r.shop_id = t.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = t.owner_account_id
      WHERE t.owner_account_id = ?
      ORDER BY t.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(billing.ownerAccountId, safeLimit)
    .all<TicketRow>();

  return { status: 'ok', tickets: (res?.results || []).map(mapTicket) };
}

export async function createOwnerOpsTicket(
  db: D1DatabaseLike | null | undefined,
  {
    shopId,
    actorId,
    subject,
    category = 'GENERAL',
    priority = 'NORMAL',
    message,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }

  const cleanSubject = cleanText(subject, 3, 160);
  const cleanMsg = cleanMultiline(message, 1, 4000);
  const normCat = typeof category === 'string' && category.trim() ? category.trim().toUpperCase() : 'GENERAL';
  const normPri = typeof priority === 'string' && priority.trim() ? priority.trim().toUpperCase() : 'NORMAL';
  if (!cleanSubject || !cleanMsg || !TICKET_CATEGORIES.has(normCat) || !TICKET_PRIORITIES.has(normPri)) {
    return { status: 'invalid', message: 'Valid subject (3–160 chars), category, priority, and message are required.' };
  }

  const ticketId = crypto.randomUUID();
  const ticketNumber = generateOpsNumber('TKT', ts);
  const messageId = crypto.randomUUID();
  const cleanActor = cleanText(actorId, 1, 128) ?? billing.ownerAccountId;

  await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_support_tickets(
          ticket_id, ticket_number, owner_account_id, shop_id, subject, category, priority, status,
          created_by_actor, assigned_admin, last_message_at_ms, resolved_at_ms, created_at_ms, updated_at_ms
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, '', ?, NULL, ?, ?)
      `)
      .bind(
        ticketId,
        ticketNumber,
        billing.ownerAccountId,
        billing.shopId,
        cleanSubject,
        normCat,
        normPri,
        cleanActor,
        ts,
        ts,
        ts,
      ),
    db
      .prepare(`
        INSERT INTO saas_support_ticket_messages(
          message_id, ticket_id, author_type, author_id, body, is_internal, created_at_ms
        )
        VALUES (?, ?, 'OWNER', ?, ?, 0, ?)
      `)
      .bind(messageId, ticketId, cleanActor, cleanMsg, ts),
  ]);

  return {
    status: 'created',
    ticket: {
      ticketId,
      ticketNumber,
      ownerAccountId: billing.ownerAccountId,
      shopId: billing.shopId,
      businessName: billing.shopDisplayName || '',
      ownerEmail: billing.primaryEmail || '',
      subject: cleanSubject,
      category: normCat,
      priority: normPri,
      status: 'OPEN',
      createdByActor: cleanActor,
      assignedAdmin: '',
      lastMessageAtMs: ts,
      resolvedAtMs: null,
      createdAtMs: ts,
      updatedAtMs: ts,
    },
    message: {
      messageId,
      ticketId,
      authorType: 'OWNER',
      authorId: cleanActor,
      body: cleanMsg,
      isInternal: false,
      createdAtMs: ts,
    },
  };
}

export async function getOwnerOpsTicketDetail(
  db: D1DatabaseLike | null | undefined,
  { shopId, ticketId, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  if (!isUuid(ticketId)) return { status: 'invalid', message: 'Valid ticketId is required.' };
  const billing = await resolveShopBillingContext(db, shopId, parseTimestampMs(nowMs) ?? Date.now());
  if (!billing.found || !billing.ownerAccountId) return { status: 'not-found', message: 'Owner account not found.' };

  const ticket = await db!
    .prepare(`
      SELECT t.*, r.display_name, oa.primary_email
      FROM saas_support_tickets t
      LEFT JOIN platform_shop_reservations r ON r.shop_id = t.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = t.owner_account_id
      WHERE t.ticket_id = ? AND t.owner_account_id = ?
      LIMIT 1
    `)
    .bind(ticketId, billing.ownerAccountId)
    .first<TicketRow>();
  if (!ticket) return { status: 'not-found', message: 'Ticket not found.' };

  // Strictly filter is_internal = 0 so internal admin notes NEVER leak to Owners
  const msgs = await db!
    .prepare(`
      SELECT * FROM saas_support_ticket_messages
      WHERE ticket_id = ? AND is_internal = 0
      ORDER BY created_at_ms ASC
      LIMIT 200
    `)
    .bind(ticketId)
    .all<TicketMessageRow>();

  return {
    status: 'ok',
    ticket: mapTicket(ticket),
    messages: (msgs?.results || []).map((m) => mapTicketMessage(m, true)),
  };
}

export async function replyOwnerOpsTicket(
  db: D1DatabaseLike | null | undefined,
  { shopId, actorId, ticketId, body, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanBody = cleanMultiline(body, 1, 4000);
  if (!isUuid(ticketId) || !cleanBody) {
    return { status: 'invalid', message: 'Valid ticketId and message body (1–4000 chars) are required.' };
  }
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.found || !billing.ownerAccountId) return { status: 'not-found', message: 'Owner account not found.' };

  const existing = await db
    .prepare('SELECT * FROM saas_support_tickets WHERE ticket_id = ? AND owner_account_id = ? LIMIT 1')
    .bind(ticketId, billing.ownerAccountId)
    .first<TicketRow>();
  if (!existing) return { status: 'not-found', message: 'Ticket not found.' };

  const nextStatus = existing.status === 'CLOSED' ? 'OPEN' : existing.status === 'WAITING_OWNER' ? 'IN_PROGRESS' : existing.status;
  const messageId = crypto.randomUUID();
  const cleanActor = cleanText(actorId, 1, 128) ?? billing.ownerAccountId;

  await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_support_ticket_messages(
          message_id, ticket_id, author_type, author_id, body, is_internal, created_at_ms
        )
        VALUES (?, ?, 'OWNER', ?, ?, 0, ?)
      `)
      .bind(messageId, ticketId, cleanActor, cleanBody, ts),
    db
      .prepare(`
        UPDATE saas_support_tickets
        SET status = ?, last_message_at_ms = ?, updated_at_ms = ?
        WHERE ticket_id = ? AND owner_account_id = ?
      `)
      .bind(nextStatus, ts, ts, ticketId, billing.ownerAccountId),
  ]);

  return {
    status: 'created',
    message: {
      messageId,
      ticketId,
      authorType: 'OWNER',
      authorId: cleanActor,
      body: cleanBody,
      isInternal: false,
      createdAtMs: ts,
    },
    ticket: mapTicket({ ...existing, status: nextStatus, last_message_at_ms: ts, updated_at_ms: ts }),
  };
}

/* ============================================================================
 * 2. ANNOUNCEMENTS (Admin + Owner)
 * ========================================================================== */

export async function listAdminOpsAnnouncements(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { status = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (typeof status === 'string' && status.trim()) {
    const norm = status.trim().toUpperCase();
    if (!PUBLISH_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid announcement status.' };
    clauses.push('status = ?');
    binds.push(norm);
  }
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db!
    .prepare(`SELECT * FROM saas_announcements ${whereSql} ORDER BY updated_at_ms DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<AnnouncementRow>();

  return { status: 'ok', announcements: (res?.results || []).map(mapAnnouncement) };
}

export async function upsertAdminOpsAnnouncement(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    announcementId = null,
    title,
    titleBn = '',
    body,
    bodyBn = '',
    audience = 'ALL',
    severity = 'INFO',
    status = 'DRAFT',
    startsAtMs = null,
    endsAtMs = null,
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const cleanTitle = cleanText(title, 3, 160);
  const cleanTitleBn = cleanText(titleBn, 0, 160);
  const cleanBody = cleanMultiline(body, 3, 4000);
  const cleanBodyBn = cleanMultiline(bodyBn, 0, 4000);
  const normAud = typeof audience === 'string' ? audience.trim().toUpperCase() : 'ALL';
  const normSev = typeof severity === 'string' ? severity.trim().toUpperCase() : 'INFO';
  const normStatus = typeof status === 'string' ? status.trim().toUpperCase() : 'DRAFT';
  if (
    !cleanTitle ||
    cleanTitleBn === null ||
    !cleanBody ||
    cleanBodyBn === null ||
    !ANNOUNCEMENT_AUDIENCES.has(normAud) ||
    !ANNOUNCEMENT_SEVERITIES.has(normSev) ||
    !PUBLISH_STATUSES.has(normStatus)
  ) {
    return { status: 'invalid', message: 'Valid title, body, audience, severity, and status are required.' };
  }

  let id: string;
  if (announcementId !== null && announcementId !== undefined && announcementId !== '') {
    if (!isUuid(announcementId)) return { status: 'invalid', message: 'Invalid announcementId.' };
    id = announcementId;
  } else {
    id = crypto.randomUUID();
  }
  const sMs = startsAtMs != null && startsAtMs !== '' ? parseTimestampMs(startsAtMs) : null;
  const eMs = endsAtMs != null && endsAtMs !== '' ? parseTimestampMs(endsAtMs) : null;
  if (sMs !== null && eMs !== null && eMs <= sMs) {
    return { status: 'invalid', message: 'endsAtMs must be after startsAtMs.' };
  }

  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'OPS_ANNOUNCEMENT_UPSERT', 'ANNOUNCEMENT', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING id
      `)
      .bind(auditId, id, JSON.stringify({ title: cleanTitle, audience: normAud, severity: normSev, status: normStatus }), ts, h),
    db
      .prepare(`
        INSERT INTO saas_announcements(
          announcement_id, title, title_bn, body, body_bn, audience, severity, status,
          starts_at_ms, ends_at_ms, created_by_subject, created_at_ms, updated_at_ms
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        ON CONFLICT(announcement_id) DO UPDATE SET
          title = excluded.title,
          title_bn = excluded.title_bn,
          body = excluded.body,
          body_bn = excluded.body_bn,
          audience = excluded.audience,
          severity = excluded.severity,
          status = excluded.status,
          starts_at_ms = excluded.starts_at_ms,
          ends_at_ms = excluded.ends_at_ms,
          updated_at_ms = excluded.updated_at_ms
      `)
      .bind(id, cleanTitle, cleanTitleBn, cleanBody, cleanBodyBn, normAud, normSev, normStatus, sMs, eMs, admin.subject, ts, ts, auditId),
  ]);
  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  const row = await db.prepare('SELECT * FROM saas_announcements WHERE announcement_id = ? LIMIT 1').bind(id).first<AnnouncementRow>();
  return { status: 'ok', announcement: row ? mapAnnouncement(row) : null };
}

export async function listOwnerOpsAnnouncements(
  db: D1DatabaseLike | null | undefined,
  { shopId, limit = 20, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.found) return { status: 'not-found', message: 'Owner account not found.' };

  const effective = String(billing.effectiveStatus || 'ACTIVE').toUpperCase();
  const matchedAudience =
    effective === 'TRIAL'
      ? 'TRIAL'
      : effective === 'EXPIRED' || effective === 'SUSPENDED' || effective === 'GRACE' || effective === 'PAST_DUE'
        ? 'EXPIRED'
        : 'ACTIVE';
  const safeLimit = parseSafeLimit(limit, 20, 50);
  const res = await db!
    .prepare(`
      SELECT * FROM saas_announcements
      WHERE status = 'PUBLISHED'
        AND audience IN ('ALL', ?)
        AND (starts_at_ms IS NULL OR starts_at_ms <= ?)
        AND (ends_at_ms IS NULL OR ends_at_ms >= ?)
      ORDER BY updated_at_ms DESC
      LIMIT ?
    `)
    .bind(matchedAudience, ts, ts, safeLimit)
    .all<AnnouncementRow>();

  return { status: 'ok', announcements: (res?.results || []).map(mapAnnouncement) };
}

/* ============================================================================
 * 3. SERVICES (Admin + Owner)
 * ========================================================================== */

export async function listAdminOpsServices(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { status = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (typeof status === 'string' && status.trim()) {
    const norm = status.trim().toUpperCase();
    if (!SERVICE_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid service status.' };
    clauses.push('s.status = ?');
    binds.push(norm);
  }
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db!
    .prepare(`
      SELECT s.*, r.display_name, oa.primary_email
      FROM saas_service_requests s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = s.owner_account_id
      ${whereSql}
      ORDER BY s.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<ServiceRow>();

  return { status: 'ok', services: (res?.results || []).map(mapService) };
}

export async function updateAdminOpsService(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { serviceId, status, resolutionNote = '', nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  const cleanNote = cleanMultiline(resolutionNote, 0, 1000);
  if (!isUuid(serviceId) || !SERVICE_STATUSES.has(normStatus) || cleanNote === null) {
    return { status: 'invalid', message: 'Valid serviceId, status, and resolutionNote are required.' };
  }

  const existing = await db.prepare('SELECT * FROM saas_service_requests WHERE service_id = ? LIMIT 1').bind(serviceId).first<ServiceRow>();
  if (!existing) return { status: 'not-found', message: 'Service request not found.' };

  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'OPS_SERVICE_UPDATE', 'SERVICE_REQUEST', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING id
      `)
      .bind(auditId, existing.owner_account_id, existing.shop_id, serviceId, JSON.stringify({ status: normStatus, resolutionNote: cleanNote }), ts, h),
    db
      .prepare(`
        UPDATE saas_service_requests
        SET status = ?, resolution_note = ?, updated_at_ms = ?
        WHERE service_id = ? AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(normStatus, cleanNote, ts, serviceId, auditId),
  ]);
  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  const updated = await db
    .prepare(`
      SELECT s.*, r.display_name, oa.primary_email
      FROM saas_service_requests s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = s.owner_account_id
      WHERE s.service_id = ?
      LIMIT 1
    `)
    .bind(serviceId)
    .first<ServiceRow>();

  return { status: 'ok', service: updated ? mapService(updated) : mapService(existing) };
}

export async function listOwnerOpsServices(
  db: D1DatabaseLike | null | undefined,
  { shopId, limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const billing = await resolveShopBillingContext(db, shopId, parseTimestampMs(nowMs) ?? Date.now());
  if (!billing.found || !billing.ownerAccountId) return { status: 'not-found', message: 'Owner account not found.' };

  const safeLimit = parseSafeLimit(limit, 50, 100);
  const res = await db!
    .prepare(`
      SELECT s.*, r.display_name, oa.primary_email
      FROM saas_service_requests s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = s.owner_account_id
      WHERE s.owner_account_id = ?
      ORDER BY s.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(billing.ownerAccountId, safeLimit)
    .all<ServiceRow>();

  return { status: 'ok', services: (res?.results || []).map(mapService) };
}

export async function createOwnerOpsService(
  db: D1DatabaseLike | null | undefined,
  { shopId, serviceType, title, details = '', nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }

  const normType = typeof serviceType === 'string' ? serviceType.trim().toUpperCase() : '';
  const cleanTitle = cleanText(title, 3, 160);
  const cleanDetails = cleanMultiline(details, 0, 2000);
  if (!SERVICE_TYPES.has(normType) || !cleanTitle || cleanDetails === null) {
    return { status: 'invalid', message: 'Valid serviceType, title (3–160 chars), and details are required.' };
  }

  const serviceId = crypto.randomUUID();
  const serviceNumber = generateOpsNumber('SVC', ts);
  await db!
    .prepare(`
      INSERT INTO saas_service_requests(
        service_id, service_number, owner_account_id, shop_id, service_type, title, details,
        status, resolution_note, created_at_ms, updated_at_ms
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', '', ?, ?)
    `)
    .bind(serviceId, serviceNumber, billing.ownerAccountId, billing.shopId, normType, cleanTitle, cleanDetails, ts, ts)
    .run();

  return {
    status: 'created',
    service: {
      serviceId,
      serviceNumber,
      ownerAccountId: billing.ownerAccountId,
      shopId: billing.shopId,
      businessName: billing.shopDisplayName || '',
      ownerEmail: billing.primaryEmail || '',
      serviceType: normType,
      title: cleanTitle,
      details: cleanDetails,
      status: 'OPEN',
      resolutionNote: '',
      createdAtMs: ts,
      updatedAtMs: ts,
    },
  };
}

/* ============================================================================
 * 4. DATA REQUESTS (Admin + Owner — tracking only, zero automated deletes)
 * ========================================================================== */

export async function listAdminOpsDataRequests(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { status = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (typeof status === 'string' && status.trim()) {
    const norm = status.trim().toUpperCase();
    if (!DATA_REQUEST_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid data request status.' };
    clauses.push('d.status = ?');
    binds.push(norm);
  }
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db!
    .prepare(`
      SELECT d.*, r.display_name, oa.primary_email
      FROM saas_data_requests d
      LEFT JOIN platform_shop_reservations r ON r.shop_id = d.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = d.owner_account_id
      ${whereSql}
      ORDER BY d.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<DataRequestRow>();

  return { status: 'ok', requests: (res?.results || []).map(mapDataRequest) };
}

export async function updateAdminOpsDataRequest(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { requestId, status, resolutionNote = '', nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normStatus = typeof status === 'string' ? status.trim().toUpperCase() : '';
  const cleanNote = cleanMultiline(resolutionNote, 0, 1000);
  if (!isUuid(requestId) || !DATA_REQUEST_STATUSES.has(normStatus) || cleanNote === null) {
    return { status: 'invalid', message: 'Valid requestId, status, and resolutionNote are required.' };
  }

  const existing = await db.prepare('SELECT * FROM saas_data_requests WHERE request_id = ? LIMIT 1').bind(requestId).first<DataRequestRow>();
  if (!existing) return { status: 'not-found', message: 'Data request not found.' };

  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const results = await db.batch<D1QueryResultLike>([
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'OPS_DATA_REQUEST_UPDATE', 'DATA_REQUEST', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        RETURNING id
      `)
      .bind(auditId, existing.owner_account_id, existing.shop_id, requestId, JSON.stringify({ status: normStatus, resolutionNote: cleanNote }), ts, h),
    db
      .prepare(`
        UPDATE saas_data_requests
        SET status = ?, resolution_note = ?, handled_by_subject = ?, updated_at_ms = ?
        WHERE request_id = ? AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
      `)
      .bind(normStatus, cleanNote, admin.subject, ts, requestId, auditId),
  ]);
  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  const updated = await db
    .prepare(`
      SELECT d.*, r.display_name, oa.primary_email
      FROM saas_data_requests d
      LEFT JOIN platform_shop_reservations r ON r.shop_id = d.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = d.owner_account_id
      WHERE d.request_id = ?
      LIMIT 1
    `)
    .bind(requestId)
    .first<DataRequestRow>();

  return { status: 'ok', request: updated ? mapDataRequest(updated) : mapDataRequest(existing) };
}

export async function listOwnerOpsDataRequests(
  db: D1DatabaseLike | null | undefined,
  { shopId, limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const billing = await resolveShopBillingContext(db, shopId, parseTimestampMs(nowMs) ?? Date.now());
  if (!billing.found || !billing.ownerAccountId) return { status: 'not-found', message: 'Owner account not found.' };

  const safeLimit = parseSafeLimit(limit, 50, 100);
  const res = await db!
    .prepare(`
      SELECT d.*, r.display_name, oa.primary_email
      FROM saas_data_requests d
      LEFT JOIN platform_shop_reservations r ON r.shop_id = d.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = d.owner_account_id
      WHERE d.owner_account_id = ?
      ORDER BY d.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(billing.ownerAccountId, safeLimit)
    .all<DataRequestRow>();

  return { status: 'ok', requests: (res?.results || []).map(mapDataRequest) };
}

export async function createOwnerOpsDataRequest(
  db: D1DatabaseLike | null | undefined,
  { shopId, requestType, reason, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }

  const normType = typeof requestType === 'string' ? requestType.trim().toUpperCase() : '';
  const cleanReason = cleanMultiline(reason, 3, 1000);
  if (!DATA_REQUEST_TYPES.has(normType) || !cleanReason) {
    return { status: 'invalid', message: 'Valid requestType and reason (3–1000 chars) are required.' };
  }

  const requestId = crypto.randomUUID();
  const requestNumber = generateOpsNumber('DREQ', ts);
  await db!
    .prepare(`
      INSERT INTO saas_data_requests(
        request_id, request_number, owner_account_id, shop_id, request_type, reason,
        status, resolution_note, handled_by_subject, created_at_ms, updated_at_ms
      )
      VALUES (?, ?, ?, ?, ?, ?, 'REQUESTED', '', '', ?, ?)
    `)
    .bind(requestId, requestNumber, billing.ownerAccountId, billing.shopId, normType, cleanReason, ts, ts)
    .run();

  return {
    status: 'created',
    request: {
      requestId,
      requestNumber,
      ownerAccountId: billing.ownerAccountId,
      shopId: billing.shopId,
      businessName: billing.shopDisplayName || '',
      ownerEmail: billing.primaryEmail || '',
      requestType: normType,
      reason: cleanReason,
      status: 'REQUESTED',
      resolutionNote: '',
      handledBySubject: '',
      createdAtMs: ts,
      updatedAtMs: ts,
    },
  };
}

/* ============================================================================
 * 5. KNOWLEDGE BASE (Admin + Owner)
 * ========================================================================== */

export async function listAdminOpsKbArticles(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { status = null, category = null, limit = 100 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (typeof status === 'string' && status.trim()) {
    const norm = status.trim().toUpperCase();
    if (!PUBLISH_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid KB status.' };
    clauses.push('status = ?');
    binds.push(norm);
  }
  if (typeof category === 'string' && category.trim()) {
    const norm = category.trim().toUpperCase();
    if (!KB_CATEGORIES.has(norm)) return { status: 'invalid', message: 'Invalid KB category.' };
    clauses.push('category = ?');
    binds.push(norm);
  }
  const safeLimit = parseSafeLimit(limit, 100, 200);
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db!
    .prepare(`SELECT * FROM saas_kb_articles ${whereSql} ORDER BY updated_at_ms DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<KbArticleRow>();

  return { status: 'ok', articles: (res?.results || []).map(mapKbArticle) };
}

export async function upsertAdminOpsKbArticle(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  {
    articleId = null,
    slug,
    title,
    titleBn = '',
    category = 'GENERAL',
    body,
    bodyBn = '',
    status = 'DRAFT',
    nowMs = Date.now(),
  }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normSlug = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  const cleanTitle = cleanText(title, 3, 180);
  const cleanTitleBn = cleanText(titleBn, 0, 180);
  const normCat = typeof category === 'string' ? category.trim().toUpperCase() : 'GENERAL';
  const cleanBody = cleanMultiline(body, 3, 12000);
  const cleanBodyBn = cleanMultiline(bodyBn, 0, 12000);
  const normStatus = typeof status === 'string' ? status.trim().toUpperCase() : 'DRAFT';

  if (
    !SLUG_RE.test(normSlug) ||
    !cleanTitle ||
    cleanTitleBn === null ||
    !KB_CATEGORIES.has(normCat) ||
    !cleanBody ||
    cleanBodyBn === null ||
    !PUBLISH_STATUSES.has(normStatus)
  ) {
    return { status: 'invalid', message: 'Valid slug (a-z0-9-), title, category, body, and status are required.' };
  }

  let id: string;
  if (articleId !== null && articleId !== undefined && articleId !== '') {
    if (!isUuid(articleId)) return { status: 'invalid', message: 'Invalid articleId.' };
    id = articleId;
  } else {
    const bySlug = await db.prepare('SELECT article_id FROM saas_kb_articles WHERE slug = ? LIMIT 1').bind(normSlug).first<{ readonly article_id?: string }>();
    id = bySlug?.article_id || crypto.randomUUID();
  }

  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  let results: readonly D1QueryResultLike[];
  try {
    results = await db.batch<D1QueryResultLike>([
      db
        .prepare(`
          INSERT INTO saas_audit_log(
            id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
          )
          SELECT ?, 'ADMIN', f.subject, NULL, NULL, 'OPS_KB_UPSERT', 'KB_ARTICLE', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
          RETURNING id
        `)
        .bind(auditId, id, JSON.stringify({ slug: normSlug, category: normCat, status: normStatus }), ts, h),
      db
        .prepare(`
          INSERT INTO saas_kb_articles(
            article_id, slug, title, title_bn, category, body, body_bn, status,
            updated_by_subject, created_at_ms, updated_at_ms
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
          ON CONFLICT(article_id) DO UPDATE SET
            slug = excluded.slug,
            title = excluded.title,
            title_bn = excluded.title_bn,
            category = excluded.category,
            body = excluded.body,
            body_bn = excluded.body_bn,
            status = excluded.status,
            updated_by_subject = excluded.updated_by_subject,
            updated_at_ms = excluded.updated_at_ms
        `)
        .bind(id, normSlug, cleanTitle, cleanTitleBn, normCat, cleanBody, cleanBodyBn, normStatus, admin.subject, ts, ts, auditId),
    ]);
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      return { status: 'conflict', message: `Article slug "${normSlug}" is already in use.` };
    }
    throw err;
  }
  if (results[0]?.results?.length !== 1) return { status: 'denied' };

  const row = await db.prepare('SELECT * FROM saas_kb_articles WHERE article_id = ? LIMIT 1').bind(id).first<KbArticleRow>();
  return { status: 'ok', article: row ? mapKbArticle(row) : null };
}

export async function listOwnerOpsKbArticles(
  db: D1DatabaseLike | null | undefined,
  { category = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };

  const clauses: string[] = ["status = 'PUBLISHED'"];
  const binds: unknown[] = [];
  if (typeof category === 'string' && category.trim()) {
    const norm = category.trim().toUpperCase();
    if (!KB_CATEGORIES.has(norm)) return { status: 'invalid', message: 'Invalid KB category.' };
    clauses.push('category = ?');
    binds.push(norm);
  }
  const safeLimit = parseSafeLimit(limit, 50, 100);
  const res = await db!
    .prepare(`SELECT * FROM saas_kb_articles WHERE ${clauses.join(' AND ')} ORDER BY updated_at_ms DESC LIMIT ?`)
    .bind(...binds, safeLimit)
    .all<KbArticleRow>();

  return { status: 'ok', articles: (res?.results || []).map(mapKbArticle) };
}

/* ============================================================================
 * 6. SMS SENDER ID APPROVALS (Admin + Owner)
 * ========================================================================== */

export async function listAdminOpsSmsSenders(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { status = null, limit = 50 }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (typeof status === 'string' && status.trim()) {
    const norm = status.trim().toUpperCase();
    if (!SENDER_STATUSES.has(norm)) return { status: 'invalid', message: 'Invalid SMS sender status.' };
    clauses.push('s.status = ?');
    binds.push(norm);
  }
  const safeLimit = parseSafeLimit(limit, 50, 200);
  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db!
    .prepare(`
      SELECT s.*, r.display_name, oa.primary_email
      FROM saas_sms_sender_requests s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = s.owner_account_id
      ${whereSql}
      ORDER BY s.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(...binds, safeLimit)
    .all<SmsSenderRow>();

  return { status: 'ok', senderRequests: (res?.results || []).map(mapSmsSender) };
}

export async function decideAdminOpsSmsSender(
  db: D1DatabaseLike | null | undefined,
  sessionToken: unknown,
  { requestId, decision, note = '', nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db)) || typeof db?.batch !== 'function') return { status: 'unavailable' };
  const admin = await requirePlatformSaasAdmin(db, sessionToken);
  if (!admin) return { status: 'denied' };

  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const normDecision = typeof decision === 'string' ? decision.trim().toUpperCase() : '';
  const cleanNote = cleanText(note, 0, 500);
  if (!isUuid(requestId) || !SENDER_DECISIONS.has(normDecision) || cleanNote === null) {
    return { status: 'invalid', message: 'Valid requestId and decision (APPROVED or REJECTED) are required.' };
  }

  const existing = await db.prepare('SELECT * FROM saas_sms_sender_requests WHERE request_id = ? LIMIT 1').bind(requestId).first<SmsSenderRow>();
  if (!existing) return { status: 'not-found', message: 'SMS Sender ID request not found.' };
  if (existing.status !== 'PENDING') {
    return { status: 'conflict', message: `SMS Sender ID request is already ${existing.status}.` };
  }

  const auditId = crypto.randomUUID();
  const h = admin.sessionHash;
  const stmts: D1PreparedStatementLike[] = [
    db
      .prepare(`
        INSERT INTO saas_audit_log(
          id, actor_type, actor_id, owner_account_id, shop_id, action, target_type, target_id, details_json, created_at_ms
        )
        SELECT ?, 'ADMIN', f.subject, ?, ?, 'OPS_SMS_SENDER_DECIDE', 'SMS_SENDER', ?, ?, ? ${CURRENT_PLATFORM_ADMIN_FROM}
          AND EXISTS(SELECT 1 FROM saas_sms_sender_requests WHERE request_id = ? AND status = 'PENDING')
        RETURNING id
      `)
      .bind(
        auditId,
        existing.owner_account_id,
        existing.shop_id,
        requestId,
        JSON.stringify({ senderId: existing.sender_id, decision: normDecision, note: cleanNote }),
        ts,
        h,
        requestId,
      ),
    db
      .prepare(`
        UPDATE saas_sms_sender_requests
        SET status = ?, decision_note = ?, decided_by_subject = ?, decided_at_ms = ?, updated_at_ms = ?
        WHERE request_id = ? AND status = 'PENDING'
          AND EXISTS(SELECT 1 FROM saas_audit_log WHERE id = ?)
        RETURNING request_id
      `)
      .bind(normDecision, cleanNote, admin.subject, ts, ts, requestId, auditId),
  ];

  const results = await db.batch<D1QueryResultLike>(stmts);
  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
    const stillAdmin = await requirePlatformSaasAdmin(db, sessionToken);
    if (!stillAdmin) return { status: 'denied' };
    return { status: 'conflict', message: 'SMS Sender ID request state changed concurrently.' };
  }

  const updated = await db
    .prepare(`
      SELECT s.*, r.display_name, oa.primary_email
      FROM saas_sms_sender_requests s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = s.owner_account_id
      WHERE s.request_id = ?
      LIMIT 1
    `)
    .bind(requestId)
    .first<SmsSenderRow>();

  return { status: 'ok', senderRequest: updated ? mapSmsSender(updated) : mapSmsSender(existing) };
}

export async function listOwnerOpsSmsSenders(
  db: D1DatabaseLike | null | undefined,
  { shopId, limit = 50, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const billing = await resolveShopBillingContext(db, shopId, parseTimestampMs(nowMs) ?? Date.now());
  if (!billing.found || !billing.ownerAccountId) return { status: 'not-found', message: 'Owner account not found.' };

  const safeLimit = parseSafeLimit(limit, 50, 100);
  const res = await db!
    .prepare(`
      SELECT s.*, r.display_name, oa.primary_email
      FROM saas_sms_sender_requests s
      LEFT JOIN platform_shop_reservations r ON r.shop_id = s.shop_id
      LEFT JOIN saas_owner_accounts oa ON oa.owner_account_id = s.owner_account_id
      WHERE s.owner_account_id = ?
      ORDER BY s.updated_at_ms DESC
      LIMIT ?
    `)
    .bind(billing.ownerAccountId, safeLimit)
    .all<SmsSenderRow>();

  return { status: 'ok', senderRequests: (res?.results || []).map(mapSmsSender) };
}

export async function requestOwnerOpsSmsSender(
  db: D1DatabaseLike | null | undefined,
  { shopId, senderId, sampleMessage, nowMs = Date.now() }: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  if (!(await hasOpsTables(db))) return { status: 'unavailable' };
  const ts = parseTimestampMs(nowMs) ?? Date.now();
  const billing = await resolveShopBillingContext(db, shopId, ts);
  if (!billing.found || !billing.ownerAccountId || !billing.shopId) {
    return { status: 'not-found', message: 'Owner account not found.' };
  }

  const rawSender = typeof senderId === 'string' ? senderId.trim() : '';
  const cleanSample = cleanMultiline(sampleMessage, 3, 500);
  if (!SENDER_ID_RE.test(rawSender) || !cleanSample) {
    return {
      status: 'invalid',
      message: 'Sender ID must be 3–11 alphanumeric characters (A-Z, 0-9) and sampleMessage is required.',
    };
  }

  const requestId = crypto.randomUUID();
  try {
    await db!
      .prepare(`
        INSERT INTO saas_sms_sender_requests(
          request_id, owner_account_id, shop_id, sender_id, sample_message,
          status, decision_note, decided_by_subject, decided_at_ms, created_at_ms, updated_at_ms
        )
        VALUES (?, ?, ?, ?, ?, 'PENDING', '', '', NULL, ?, ?)
      `)
      .bind(requestId, billing.ownerAccountId, billing.shopId, rawSender, cleanSample, ts, ts)
      .run();
  } catch (err: unknown) {
    if (isUniqueConstraintError(err)) {
      return {
        status: 'conflict',
        code: 'DUPLICATE_SMS_SENDER_ID',
        message: `Sender ID "${rawSender}" is already pending or approved for your account.`,
      };
    }
    throw err;
  }

  return {
    status: 'created',
    senderRequest: {
      requestId,
      ownerAccountId: billing.ownerAccountId,
      shopId: billing.shopId,
      businessName: billing.shopDisplayName || '',
      ownerEmail: billing.primaryEmail || '',
      senderId: rawSender,
      sampleMessage: cleanSample,
      status: 'PENDING',
      decisionNote: '',
      decidedAtMs: null,
      createdAtMs: ts,
      updatedAtMs: ts,
    },
  };
}
