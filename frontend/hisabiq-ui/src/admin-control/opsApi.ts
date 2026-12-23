/**
 * M14-W6: Admin Control Center Secondary Ops HTTP Client (`/api/platform/saas/ops/*`).
 * Zero URL query parameters; same-origin HttpOnly Super Admin cookie; no-store cache.
 */
import type { AdminFetchOptions, AdminReply } from './adminApi';

export interface OpsTicketItem {
  readonly ticketId: string;
  readonly ticketNumber: string;
  readonly ownerAccountId: string;
  readonly shopId: string;
  readonly businessName: string;
  readonly ownerEmail: string;
  readonly subject: string;
  readonly category: string;
  readonly priority: string;
  readonly status: string;
  readonly createdByActor: string;
  readonly assignedAdmin: string;
  readonly lastMessageAtMs: number;
  readonly resolvedAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OpsTicketMessageItem {
  readonly messageId: string;
  readonly ticketId: string;
  readonly authorType: 'OWNER' | 'ADMIN' | 'SYSTEM' | string;
  readonly authorId: string;
  readonly body: string;
  readonly isInternal: boolean;
  readonly createdAtMs: number;
}

export interface OpsAnnouncementItem {
  readonly announcementId: string;
  readonly title: string;
  readonly titleBn: string;
  readonly body: string;
  readonly bodyBn: string;
  readonly audience: 'ALL' | 'TRIAL' | 'ACTIVE' | 'EXPIRED' | string;
  readonly severity: 'INFO' | 'WARNING' | 'CRITICAL' | string;
  readonly status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED' | string;
  readonly startsAtMs: number | null;
  readonly endsAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OpsServiceItem {
  readonly serviceId: string;
  readonly serviceNumber: string;
  readonly ownerAccountId: string;
  readonly shopId: string;
  readonly businessName: string;
  readonly ownerEmail: string;
  readonly serviceType: string;
  readonly title: string;
  readonly details: string;
  readonly status: string;
  readonly resolutionNote: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OpsDataRequestItem {
  readonly requestId: string;
  readonly requestNumber: string;
  readonly ownerAccountId: string;
  readonly shopId: string;
  readonly businessName: string;
  readonly ownerEmail: string;
  readonly requestType: string;
  readonly reason: string;
  readonly status: string;
  readonly resolutionNote: string;
  readonly handledBySubject: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OpsKbArticleItem {
  readonly articleId: string;
  readonly slug: string;
  readonly title: string;
  readonly titleBn: string;
  readonly category: string;
  readonly body: string;
  readonly bodyBn: string;
  readonly status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED' | string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OpsSmsSenderItem {
  readonly requestId: string;
  readonly ownerAccountId: string;
  readonly shopId: string;
  readonly businessName: string;
  readonly ownerEmail: string;
  readonly senderId: string;
  readonly sampleMessage: string;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED' | string;
  readonly decisionNote: string;
  readonly decidedAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

async function opsPost<T>(
  path: string,
  body: Record<string, unknown> = {},
  { fetchImpl = globalThis.fetch }: AdminFetchOptions = {},
): Promise<AdminReply<T>> {
  const res = await fetchImpl(path, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const errMsg =
    parsed && typeof parsed.error === 'string'
      ? parsed.error
      : parsed && typeof parsed.message === 'string'
        ? parsed.message
        : undefined;
  return {
    ok: res.ok,
    status: res.status,
    data: res.ok ? (parsed as T) : null,
    error: res.ok ? undefined : errMsg || `Request failed (HTTP ${res.status})`,
    code: parsed && typeof parsed.code === 'string' ? parsed.code : undefined,
  };
}

export function fetchOpsTickets(
  filter: { status?: string; shopId?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; tickets: OpsTicketItem[] }>(
    '/api/platform/saas/ops/tickets/list',
    filter,
    opts,
  );
}

export function fetchOpsTicketDetail(ticketId: string, opts?: AdminFetchOptions) {
  return opsPost<{ status: string; ticket: OpsTicketItem; messages: OpsTicketMessageItem[] }>(
    '/api/platform/saas/ops/tickets/detail',
    { ticketId },
    opts,
  );
}

export function replyOpsTicket(
  payload: { ticketId: string; body: string; isInternal?: boolean; status?: string },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; message: OpsTicketMessageItem; ticket: OpsTicketItem }>(
    '/api/platform/saas/ops/tickets/reply',
    payload,
    opts,
  );
}

export function updateOpsTicketStatus(
  payload: { ticketId: string; status: string; priority?: string },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; ticket: OpsTicketItem }>(
    '/api/platform/saas/ops/tickets/status',
    payload,
    opts,
  );
}

export function fetchOpsAnnouncements(
  filter: { status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; announcements: OpsAnnouncementItem[] }>(
    '/api/platform/saas/ops/announcements/list',
    filter,
    opts,
  );
}

export function upsertOpsAnnouncement(
  payload: {
    announcementId?: string;
    title: string;
    titleBn?: string;
    body: string;
    bodyBn?: string;
    audience: string;
    severity: string;
    status: string;
  },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; announcement: OpsAnnouncementItem }>(
    '/api/platform/saas/ops/announcements/upsert',
    payload,
    opts,
  );
}

export function fetchOpsServices(
  filter: { status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; services: OpsServiceItem[] }>(
    '/api/platform/saas/ops/services/list',
    filter,
    opts,
  );
}

export function updateOpsService(
  payload: { serviceId: string; status: string; resolutionNote?: string },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; service: OpsServiceItem }>(
    '/api/platform/saas/ops/services/update',
    payload,
    opts,
  );
}

export function fetchOpsDataRequests(
  filter: { status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; requests: OpsDataRequestItem[] }>(
    '/api/platform/saas/ops/data-requests/list',
    filter,
    opts,
  );
}

export function updateOpsDataRequest(
  payload: { requestId: string; status: string; resolutionNote?: string },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; request: OpsDataRequestItem }>(
    '/api/platform/saas/ops/data-requests/update',
    payload,
    opts,
  );
}

export function fetchOpsKbArticles(
  filter: { status?: string; category?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; articles: OpsKbArticleItem[] }>(
    '/api/platform/saas/ops/kb/list',
    filter,
    opts,
  );
}

export function upsertOpsKbArticle(
  payload: {
    articleId?: string;
    slug: string;
    title: string;
    titleBn?: string;
    category: string;
    body: string;
    bodyBn?: string;
    status: string;
  },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; article: OpsKbArticleItem }>(
    '/api/platform/saas/ops/kb/upsert',
    payload,
    opts,
  );
}

export function fetchOpsSmsSenders(
  filter: { status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; senderRequests: OpsSmsSenderItem[] }>(
    '/api/platform/saas/ops/sms-senders/list',
    filter,
    opts,
  );
}

export function decideOpsSmsSender(
  payload: { requestId: string; decision: 'APPROVED' | 'REJECTED'; note?: string },
  opts?: AdminFetchOptions,
) {
  return opsPost<{ status: string; senderRequest: OpsSmsSenderItem }>(
    '/api/platform/saas/ops/sms-senders/decide',
    payload,
    opts,
  );
}
