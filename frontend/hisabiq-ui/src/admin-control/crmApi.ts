/**
 * M15-W2: Typed HTTP Client for Shop Lifecycle (Soft Delete / Restore / Purge),
 * CRM Leads Pipeline, Immutable Activity Log, Bilingual Outreach Templates &
 * Per-Admin In-App Notifications (Issue #1196).
 *
 * Security & transport invariants:
 * - Same-origin Control Center cookie (`credentials: 'same-origin'`, `cache: 'no-store'`).
 * - ZERO URL query strings — every filtered read and mutation uses POST JSON (and GET /crm/templates unfiltered).
 * - Matches LOCKED M15 API Contract byte-for-byte.
 */
import type { AdminFetchOptions, ApiReply, PlatformAdminSession } from './adminApi';

export type ShopLifecycleState = 'ACTIVE' | 'SOFT_DELETED' | 'PURGED';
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

export interface ShopDeleteWarnings {
  readonly hasActivePaidSubscription: boolean;
  readonly hasPendingPayments: boolean;
  readonly pendingPaymentCount: number;
  readonly unpaidInvoiceCount: number;
  readonly isMultiShopOwner: boolean;
  readonly remainingActiveSiblingShops: number;
}

export interface ShopLifecycleInfo {
  readonly state: ShopLifecycleState;
  readonly deletedAtMs: number | null;
  readonly deletedBy: string | null;
  readonly deleteReason: string;
  readonly restoredAtMs: number | null;
  readonly purgedAtMs: number | null;
  readonly purgedBy: string | null;
  readonly purgeReason: string;
  readonly releasedBindingKey: string | null;
  readonly isPilotShop: boolean;
  readonly canSoftDelete: boolean;
  readonly canRestore: boolean;
  readonly canPurge: boolean;
}

export interface ShopContactInfo {
  readonly gmail: string;
  readonly mobileKey: string | null;
  readonly whatsappNumber: string | null;
  readonly ownerName: string;
  readonly district: string;
  readonly crmLeadId: string | null;
  readonly crmStage: string | null;
  readonly nextFollowupAtMs: number | null;
  readonly lastContactedAtMs: number | null;
  readonly lastContactChannel: string | null;
}

export interface SoftDeleteShopResponse {
  readonly status: string;
  readonly shopId: string;
  readonly lifecycleState: 'SOFT_DELETED';
  readonly deletedAtMs: number;
  readonly deleteReason: string;
  readonly accountSubscriptionCancelled: boolean;
  readonly remainingActiveSiblingShops: number;
  readonly warnings: ShopDeleteWarnings;
}

export interface RestoreShopResponse {
  readonly status: string;
  readonly shopId: string;
  readonly lifecycleState: 'ACTIVE';
  readonly restoredAtMs: number;
  readonly restoredAsPlanFrozen: boolean;
}

export interface PurgeShopResponse {
  readonly status: string;
  readonly shopId: string;
  readonly lifecycleState: 'PURGED';
  readonly purgedAtMs: number;
  readonly releasedBindingKey: string | null;
  readonly releasedDatabaseId: string | null;
  readonly droppedTablesCount: number;
}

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

export interface CrmLeadCounts {
  readonly total: number;
  readonly newLead: number;
  readonly contacted: number;
  readonly demoActive: number;
  readonly trialActive: number;
  readonly followUp: number;
  readonly negotiating: number;
  readonly convertedPaid: number;
  readonly lost: number;
  readonly dueFollowups: number;
}

export interface CrmSyncResponse {
  readonly status: string;
  readonly demoDbConnected: boolean;
  readonly syncedDemoCount: number;
  readonly syncedTrialCount: number;
  readonly createdLeads: number;
  readonly mergedLeads: number;
  readonly convertedLeads: number;
  readonly syncedAtMs: number;
}

export interface CrmLeadsListResponse {
  readonly status: string;
  readonly demoDbConnected: boolean;
  readonly counts: CrmLeadCounts;
  readonly leads: CrmLeadItem[];
}

export interface CrmLeadDetailResponse {
  readonly status: string;
  readonly lead: CrmLeadItem;
  readonly activities: CrmActivityItem[];
  readonly templates: CrmOutreachTemplate[];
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

export interface AdminNotificationsListResponse {
  readonly status: string;
  readonly unreadCount: number;
  readonly demoDbConnected: boolean;
  readonly notifications: AdminNotificationItem[];
}

export interface MarkNotificationsReadResponse {
  readonly status: string;
  readonly markedCount: number;
  readonly unreadCount: number;
}

export const CRM_STAGE_META: Record<CrmLeadStage, { readonly label: string; readonly bn: string }> = {
  NEW_LEAD: { label: 'New Lead', bn: 'নতুন লিড' },
  CONTACTED: { label: 'Contacted', bn: 'যোগাযোগ হয়েছে' },
  DEMO_ACTIVE: { label: 'Demo Active', bn: 'ডেমো সক্রিয়' },
  TRIAL_ACTIVE: { label: 'Trial Active', bn: 'ট্রায়াল চালু' },
  FOLLOW_UP: { label: 'Follow-Up', bn: 'ফলো-আপ' },
  NEGOTIATING: { label: 'Negotiating', bn: 'আলোচনা চলছে' },
  CONVERTED_PAID: { label: 'Converted Paid', bn: 'পেইড গ্রাহক' },
  LOST: { label: 'Lost', bn: 'হারানো' },
};

export const CRM_STAGES: readonly CrmLeadStage[] = [
  'NEW_LEAD',
  'CONTACTED',
  'DEMO_ACTIVE',
  'TRIAL_ACTIVE',
  'FOLLOW_UP',
  'NEGOTIATING',
  'CONVERTED_PAID',
  'LOST',
];

export const CRM_OUTCOMES: readonly { readonly value: CrmActivityOutcome; readonly label: string }[] = [
  { value: 'ANSWERED', label: 'Answered' },
  { value: 'INTERESTED', label: 'Interested' },
  { value: 'CALLBACK', label: 'Callback requested' },
  { value: 'NO_ANSWER', label: 'No answer' },
  { value: 'BUSY', label: 'Busy' },
  { value: 'SENT', label: 'Message sent' },
  { value: 'NOT_INTERESTED', label: 'Not interested' },
  { value: 'NONE', label: 'Note only' },
];

export function isSuperAdminSession(session: PlatformAdminSession | null): boolean {
  if (!session) return false;
  if (session.isRootSuperAdmin === true) return true;
  if (session.role === 'SUPER_ADMIN') return true;
  return Boolean(session.permissions?.includes('*'));
}

export function canManageCrm(session: PlatformAdminSession | null): boolean {
  if (!session) return false;
  if (isSuperAdminSession(session)) return true;
  if (session.permissions?.includes('crm.manage')) return true;
  return session.role === 'OPS_ADMIN' || session.role === 'SUPPORT_AGENT';
}

export function canManageSettings(session: PlatformAdminSession | null): boolean {
  if (!session) return false;
  if (isSuperAdminSession(session)) return true;
  return Boolean(session.permissions?.includes('settings.manage'));
}

export function normalizeBdMobileForLink(raw: string | null | undefined): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('8801') && digits.length === 13) return digits.slice(2);
  if (digits.startsWith('1') && digits.length === 10) return `0${digits}`;
  if (digits.startsWith('01') && digits.length === 11) return digits;
  return digits;
}

export function renderOutreachTemplate(
  templateBody: string,
  ctx: { readonly ownerName?: string; readonly shopName?: string },
): string {
  const owner = ctx.ownerName?.trim() || 'ভাই';
  const shop = ctx.shopName?.trim() || 'আপনার দোকান';
  return templateBody
    .replaceAll('{{ownerName}}', owner)
    .replaceAll('{{shopName}}', shop);
}

export function buildOutreachUrls({
  mobile,
  whatsappNumber,
  message,
}: {
  readonly mobile?: string | null;
  readonly whatsappNumber?: string | null;
  readonly message: string;
}): { readonly callHref: string | null; readonly whatsappHref: string | null; readonly smsHref: string | null } {
  const normMobile = normalizeBdMobileForLink(mobile);
  const normWa = normalizeBdMobileForLink(whatsappNumber || mobile);
  const encoded = encodeURIComponent(message);
  return {
    callHref: normMobile ? `tel:${normMobile}` : null,
    whatsappHref: normWa ? `https://wa.me/88${normWa}?text=${encoded}` : null,
    smsHref: normMobile ? `sms:${normMobile}?body=${encoded}` : null,
  };
}

async function crmRequest<T>(
  path: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  { fetchImpl = globalThis.fetch }: AdminFetchOptions = {},
): Promise<ApiReply<T> & { readonly warnings?: ShopDeleteWarnings; readonly existingLeadId?: string }> {
  if (path.includes('?')) {
    return {
      ok: false,
      status: 400,
      data: null,
      code: 'QUERY_STRING_FORBIDDEN',
      error: 'Query strings are forbidden on Control Center endpoints.',
    };
  }
  try {
    const res = await fetchImpl(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(method === 'POST'
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body ?? {}),
          }
        : {}),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: null,
        code: typeof parsed?.code === 'string' ? parsed.code : undefined,
        error:
          typeof parsed?.error === 'string'
            ? parsed.error
            : typeof parsed?.message === 'string'
              ? parsed.message
              : `Request failed (HTTP ${res.status})`,
        warnings: parsed?.warnings as ShopDeleteWarnings | undefined,
        existingLeadId: typeof parsed?.existingLeadId === 'string' ? parsed.existingLeadId : undefined,
      };
    }
    return { ok: true, status: res.status, data: (parsed ?? {}) as T };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

// --- 1. Shop Lifecycle (SUPER_ADMIN only) ---

export function softDeleteShop(
  payload: { readonly shopId: string; readonly reason: string; readonly acknowledgeBillingWarning?: boolean },
  opts?: AdminFetchOptions,
) {
  return crmRequest<SoftDeleteShopResponse>('/api/platform/saas/shops/delete', 'POST', payload, opts);
}

export function restoreShop(
  payload: { readonly shopId: string; readonly reason: string },
  opts?: AdminFetchOptions,
) {
  return crmRequest<RestoreShopResponse>('/api/platform/saas/shops/restore', 'POST', payload, opts);
}

export function purgeShop(
  payload: {
    readonly shopId: string;
    readonly confirmShopName: string;
    readonly totpCode: string;
    readonly reason: string;
  },
  opts?: AdminFetchOptions,
) {
  return crmRequest<PurgeShopResponse>('/api/platform/saas/shops/purge', 'POST', payload, opts);
}

// --- 2. CRM / Leads & Outreach ---

export function syncCrmLeads(opts?: AdminFetchOptions) {
  return crmRequest<CrmSyncResponse>('/api/platform/saas/crm/sync', 'POST', {}, opts);
}

export function fetchCrmLeads(
  filters: {
    readonly search?: string;
    readonly stage?: string;
    readonly source?: 'ALL' | 'DEMO' | 'TRIAL' | 'MANUAL';
    readonly followupFilter?: 'ALL' | 'DUE_TODAY' | 'OVERDUE' | 'UPCOMING' | 'NONE';
    readonly limit?: number;
    readonly skipAutoSync?: boolean;
  } = {},
  opts?: AdminFetchOptions,
) {
  return crmRequest<CrmLeadsListResponse>('/api/platform/saas/crm/leads/list', 'POST', filters as Record<string, unknown>, opts);
}

export function fetchCrmLeadDetail(leadId: string, opts?: AdminFetchOptions) {
  return crmRequest<CrmLeadDetailResponse>('/api/platform/saas/crm/leads/detail', 'POST', { leadId }, opts);
}

export function createCrmLead(
  payload: {
    readonly shopName: string;
    readonly ownerName?: string;
    readonly mobile: string;
    readonly whatsappNumber?: string;
    readonly gmail?: string;
    readonly businessCategory?: string;
    readonly district?: string;
    readonly targetPlan?: string;
    readonly stage?: CrmLeadStage;
    readonly nextFollowupAtMs?: number | null;
    readonly notesSummary?: string;
  },
  opts?: AdminFetchOptions,
) {
  return crmRequest<{ readonly status: string; readonly lead: CrmLeadItem }>(
    '/api/platform/saas/crm/leads/create',
    'POST',
    payload as unknown as Record<string, unknown>,
    opts,
  );
}

export function updateCrmLead(
  payload: {
    readonly leadId: string;
    readonly shopName?: string;
    readonly ownerName?: string;
    readonly mobile?: string;
    readonly whatsappNumber?: string;
    readonly gmail?: string;
    readonly businessCategory?: string;
    readonly district?: string;
    readonly targetPlan?: string;
    readonly stage?: CrmLeadStage;
    readonly nextFollowupAtMs?: number | null;
    readonly notesSummary?: string;
  },
  opts?: AdminFetchOptions,
) {
  return crmRequest<{ readonly status: string; readonly lead: CrmLeadItem }>(
    '/api/platform/saas/crm/leads/update',
    'POST',
    payload as unknown as Record<string, unknown>,
    opts,
  );
}

export function createCrmActivity(
  payload: {
    readonly leadId: string;
    readonly channel: 'CALL' | 'WHATSAPP' | 'SMS' | 'NOTE';
    readonly outcome: CrmActivityOutcome;
    readonly messagePreview?: string;
    readonly note: string;
    readonly nextFollowupAtMs?: number | null;
    readonly newStage?: CrmLeadStage;
  },
  opts?: AdminFetchOptions,
) {
  return crmRequest<{ readonly status: string; readonly activity: CrmActivityItem; readonly lead: CrmLeadItem }>(
    '/api/platform/saas/crm/activities/create',
    'POST',
    payload as unknown as Record<string, unknown>,
    opts,
  );
}

export function fetchCrmTemplates(opts?: AdminFetchOptions) {
  return crmRequest<{ readonly status: string; readonly templates: CrmOutreachTemplate[] }>(
    '/api/platform/saas/crm/templates',
    'GET',
    undefined,
    opts,
  );
}

export function updateCrmTemplates(
  templates: readonly CrmOutreachTemplate[],
  opts?: AdminFetchOptions,
) {
  return crmRequest<{ readonly status: string; readonly templates: CrmOutreachTemplate[] }>(
    '/api/platform/saas/crm/templates/update',
    'POST',
    { templates },
    opts,
  );
}

// --- 3. In-App Notifications ---

export function fetchAdminNotifications(
  filters: { readonly unreadOnly?: boolean; readonly limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return crmRequest<AdminNotificationsListResponse>(
    '/api/platform/saas/notifications/list',
    'POST',
    filters as Record<string, unknown>,
    opts,
  );
}

export function markAdminNotificationsRead(
  payload: { readonly notificationIds?: readonly string[]; readonly markAll?: boolean },
  opts?: AdminFetchOptions,
) {
  return crmRequest<MarkNotificationsReadResponse>(
    '/api/platform/saas/notifications/mark-read',
    'POST',
    payload as Record<string, unknown>,
    opts,
  );
}
