/**
 * M14-W3: Live Admin Control Center HTTP Client (`/api/platform/*` + `/api/platform/saas/*`).
 *
 * Security & transport invariants:
 * - Same-origin Super Admin Google + TOTP HttpOnly cookie (`credentials: 'same-origin'`, `cache: 'no-store'`).
 * - ZERO URL query strings — every filtered read and mutation uses `POST` JSON bodies.
 * - Control D1 metadata ONLY for shop detail (`POST /api/platform/saas/shops/detail`).
 */

import type {
  CrmLeadItem,
  ShopContactInfo,
  ShopDeleteWarnings,
  ShopLifecycleInfo,
  ShopLifecycleState,
} from './crmApi';

export interface AdminFetchOptions {
  readonly fetchImpl?: typeof fetch;
}

export interface ApiReply<T> {
  readonly ok: boolean;
  readonly status: number;
  readonly data: T | null;
  readonly error?: string;
  readonly code?: string;
}

export interface PlatformAdminSession {
  readonly authenticated?: boolean;
  readonly role?: string;
  readonly subject?: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly isRootSuperAdmin?: boolean;
  readonly permissions?: readonly string[];
  readonly supportDiagnosticsEnabled?: boolean;
}

export interface AdminSignupItem {
  readonly signupId: string;
  readonly gmail: string;
  readonly mobile: string;
  readonly businessName: string;
  readonly businessCategory: string;
  readonly status: 'PENDING' | 'APPROVED' | 'REJECTED';
  readonly shopId: string | null;
  readonly rejectionReason: string;
  readonly createdAtMs: number;
  readonly reviewedAtMs: number | null;
  readonly trialDays?: number | null;
  readonly source?: string;
}

export interface SaasInboxCounts {
  readonly pendingSignups: number;
  readonly pendingPayments: number;
  readonly pendingRefunds: number;
  readonly expiringSubscriptions: number;
  readonly pendingSupportRequests: number;
  readonly activeSupportSessions: number;
  readonly newDemoLeads?: number;
  readonly dueFollowups?: number;
  readonly unreadNotifications?: number;
}

export interface SaasPaymentItem {
  readonly id: string;
  readonly paymentNumber: string;
  readonly operationId: string | null;
  readonly invoiceId: string;
  readonly ownerAccountId: string;
  readonly shopId: string | null;
  readonly method: 'BKASH' | 'NAGAD' | 'ROCKET' | 'BANK' | 'MANUAL';
  readonly senderNumber: string;
  readonly trxId: string;
  readonly amountMinor: number;
  readonly referenceNote: string;
  readonly status: 'VERIFICATION_PENDING' | 'APPROVED' | 'REJECTED';
  readonly verifiedBySubject: string | null;
  readonly verifiedAtMs: number | null;
  readonly rejectionReason: string;
  readonly createdAtMs: number;
}

export interface SaasInboxResponse {
  readonly status: string;
  readonly counts: SaasInboxCounts;
  readonly pendingPayments: SaasPaymentItem[];
  readonly recentDemoLeads?: CrmLeadItem[];
  readonly dueFollowupLeads?: CrmLeadItem[];
}

export interface SaasShopListItem {
  readonly shopId: string;
  readonly businessName: string;
  readonly createdAtMs: number;
  readonly ownerAccountId: string | null;
  readonly ownerEmail: string;
  readonly mobileKey?: string | null;
  readonly billingState: 'ACTIVE' | 'PLAN_FROZEN';
  readonly legacyFullAccess: boolean;
  readonly frozenReason: string;
  readonly planCode: string;
  readonly subscriptionStatus: string;
  readonly startsAtMs: number | null;
  readonly endsAtMs: number | null;
  readonly graceEndsAtMs: number | null;
  readonly expiryNote: string;
  readonly maxShops: number;
  readonly maxUsers: number;
  readonly securityFrozen: boolean;
  readonly provisioningStage: string | null;
  readonly bindingKey: string | null;
  readonly bound: boolean;
  readonly lifecycleState?: ShopLifecycleState;
  readonly deletedAtMs?: number | null;
  readonly purgedAtMs?: number | null;
  readonly isPilotShop?: boolean;
  readonly signinBlocked?: boolean;
  readonly signinBlockReason?: string;
  readonly suspended?: boolean;
  readonly suspendReason?: string;
  readonly sessionsRevokedBeforeMs?: number;
}

export interface ShopAccountControlDto {
  readonly tableReady?: boolean;
  readonly shopId: string;
  readonly signinBlocked: boolean;
  readonly signinBlockReason: string;
  readonly signinBlockedAtMs?: number | null;
  readonly signinBlockedBy?: string | null;
  readonly suspended: boolean;
  readonly suspendReason: string;
  readonly suspendedAtMs?: number | null;
  readonly suspendedBy?: string | null;
  readonly priorSubscriptionStatus?: string | null;
  readonly sessionsRevokedBeforeMs: number;
  readonly updatedAtMs?: number | null;
}

export interface DemoAccountDto {
  readonly canonicalGmail: string;
  readonly gmail: string;
  readonly mobileKey: string;
  readonly lockedCategory: string;
  readonly shopName: string;
  readonly ownerName: string;
  readonly verifiedAtMs: number | null;
  readonly lastVisitMs: number | null;
  readonly visitCount: number;
  readonly accessStatus: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
  readonly controlReason: string;
  readonly sessionsRevokedBeforeMs: number;
  readonly otpResetAfterMs: number;
  readonly updatedBy: string | null;
  readonly controlUpdatedAtMs: number | null;
}

export interface DemoStoreSettingsDto {
  readonly paused: boolean;
  readonly pauseMessage: string;
  readonly updatedBy: string | null;
  readonly updatedAtMs: number | null;
}

export interface DemoAccountsSummary {
  readonly total: number;
  readonly active: number;
  readonly suspended: number;
  readonly blocked: number;
}

export interface DemoAccountsListResponse {
  readonly status: string;
  readonly demoDbConnected: boolean;
  readonly storeSettings: DemoStoreSettingsDto;
  readonly summary: DemoAccountsSummary;
  readonly accounts: DemoAccountDto[];
}

export type ShopAccountControlAction =
  | 'block_signin'
  | 'unblock_signin'
  | 'suspend'
  | 'unsuspend'
  | 'force_signout'
  | 'extend_trial'
  | 'expire_trial';

export type DemoAccountControlAction =
  | 'block'
  | 'suspend'
  | 'unblock'
  | 'force_signout'
  | 'change_category'
  | 'reset_otp';

export const DEMO_CATEGORY_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'hardware', label: 'Hardware & Sanitary (হার্ডওয়্যার ও স্যানিটারি)' },
  { value: 'pharmacy', label: 'Pharmacy & Medicine (ফার্মেসি ও ওষুধ)' },
  { value: 'fabric', label: 'Fabric & Cloth Shop (কাপড়ের দোকান)' },
  { value: 'tiles', label: 'Tiles & Ceramics (টাইলস ও সিরামিকস)' },
  { value: 'electronics', label: 'Electronics & Mobile (ইলেকট্রনিক্স)' },
  { value: 'grocery', label: 'Grocery / Super Shop (মুদি ও সুপার শপ)' },
];

export interface SaasFeatureGrantItem {
  readonly shopId?: string;
  readonly featureKey: string;
  readonly enabled: boolean;
  readonly active: boolean;
  readonly grantType: string;
  readonly expiresAtMs: number | null;
  readonly usageLimit?: number | null;
  readonly usageUsed?: number;
  readonly usagePeriod?: 'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY';
  readonly usagePeriodKey?: string;
  readonly reason: string;
  readonly grantedBy: string;
  readonly updatedAtMs: number;
}

export interface SaasInvoiceItem {
  readonly id: string;
  readonly invoiceNumber: string;
  readonly operationId: string | null;
  readonly ownerAccountId: string;
  readonly shopId: string | null;
  readonly kind: string;
  readonly planCode: string | null;
  readonly addonCode: string | null;
  readonly offerCode: string | null;
  readonly months: number;
  readonly description: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly status: 'UNPAID' | 'VERIFICATION_PENDING' | 'PAID' | 'VOID' | 'REFUNDED';
  readonly dueDateMs: number | null;
  readonly paidAtMs: number | null;
  readonly meta: Record<string, unknown>;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SaasShopDetailResponse {
  readonly status: string;
  readonly shop: {
    readonly shopId: string;
    readonly businessName: string;
    readonly createdAtMs: number;
    readonly billingState: 'ACTIVE' | 'PLAN_FROZEN';
    readonly legacyFullAccess: boolean;
    readonly frozenReason: string;
    readonly securityFrozen: boolean;
    readonly provisioningStage: string | null;
    readonly bindingKey: string | null;
    readonly bound: boolean;
  };
  readonly ownerAccount: {
    readonly ownerAccountId: string;
    readonly primaryEmail: string;
    readonly googleSubject: string | null;
    readonly displayName: string;
    readonly createdAtMs: number;
  } | null;
  readonly siblingShops: readonly {
    readonly shopId: string;
    readonly businessName: string;
    readonly billingState: string;
  }[];
  readonly subscription: {
    readonly ownerAccountId: string | null;
    readonly planCode: string;
    readonly planName: string;
    readonly maxShops: number;
    readonly maxUsers: number;
    readonly features: string[];
    readonly status: string;
    readonly startsAtMs: number | null;
    readonly endsAtMs: number | null;
    readonly graceEndsAtMs: number | null;
    readonly expiryNote: string;
  };
  readonly accountControl?: ShopAccountControlDto;
  readonly featureGrants: SaasFeatureGrantItem[];
  readonly smsBalance: number;
  readonly recentInvoices: SaasInvoiceItem[];
  readonly recentPayments: SaasPaymentItem[];
  readonly lifecycle?: ShopLifecycleInfo;
  readonly deleteWarnings?: ShopDeleteWarnings;
  readonly contact?: ShopContactInfo;
}

export interface SaasPlanItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly priceMinor: number;
  readonly maxShops: number;
  readonly maxUsers: number;
  readonly features: string[];
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SaasAddonItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly kind: 'FEATURE' | 'SMS_PACK' | 'USERS' | 'SHOPS';
  readonly priceMinor: number;
  readonly payload: Record<string, unknown>;
  readonly status: 'ACTIVE' | 'ARCHIVED';
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SaasOfferItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly discountType: 'PERCENT' | 'FIXED_MINOR';
  readonly discountValue: number;
  readonly validFromMs: number | null;
  readonly validToMs: number | null;
  readonly maxRedemptions: number | null;
  readonly redemptionsCount: number;
  readonly status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface SaasRefundItem {
  readonly id: string;
  readonly refundNumber: string;
  readonly operationId: string | null;
  readonly paymentId: string;
  readonly invoiceId: string;
  readonly ownerAccountId: string;
  readonly shopId: string | null;
  readonly amountMinor: number;
  readonly method: string;
  readonly reason: string;
  readonly status: 'REQUESTED' | 'COMPLETED' | 'REJECTED';
  readonly processedBySubject: string | null;
  readonly processedAtMs: number | null;
  readonly createdAtMs: number;
}

export interface SaasSmsEntry {
  readonly id: string;
  readonly operationId: string | null;
  readonly ownerAccountId: string;
  readonly shopId: string | null;
  readonly deltaCredits: number;
  readonly balanceAfter: number;
  readonly kind: string;
  readonly referenceId: string;
  readonly note: string;
  readonly actorId: string;
  readonly createdAtMs: number;
}

export interface SaasSupportRequestItem {
  readonly requestId: string;
  readonly shopId: string;
  readonly businessName: string;
  readonly ownerAccountId: string | null;
  readonly requestedBySubject: string;
  readonly reason: string;
  readonly status: string;
  readonly effectiveStatus: string;
  readonly requestedAtMs: number;
  readonly requestExpiresAtMs: number;
  readonly decidedAtMs: number | null;
  readonly approvedUntilMs: number | null;
  readonly revokedAtMs: number | null;
}

export interface SaasSupportSessionItem {
  readonly sessionId: string;
  readonly shopId: string;
  readonly businessName: string;
  readonly requestId: string | null;
  readonly accessMode: 'OWNER_APPROVED' | 'SUPER_ADMIN_TOTP_OVERRIDE';
  readonly ownerVisible: boolean;
  readonly actorSubject: string;
  readonly reason: string;
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
  readonly maxExpiresAtMs: number;
  readonly extensionsCount: number;
  readonly endedAtMs: number | null;
  readonly active: boolean;
}

export interface SaasReportsSummary {
  readonly shopsTotal: number;
  readonly shopsPlanFrozen: number;
  readonly shopsSecurityFrozen: number;
  readonly subscriptionsByStatus: Record<string, number>;
  readonly mrrMinor: number;
  readonly revenueApprovedMinor: number;
  readonly refundsCompletedMinor: number;
  readonly netRevenueMinor: number;
  readonly pendingPaymentsCount: number;
  readonly pendingPaymentsMinor: number;
  readonly smsCreditsIssued: number;
  readonly smsCreditsUsed: number;
  readonly smsCreditsOutstanding: number;
}

export interface SaasAuditEventItem {
  readonly id: string;
  readonly actorType: string;
  readonly actorId: string;
  readonly ownerAccountId: string | null;
  readonly shopId: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly details: Record<string, unknown>;
  readonly createdAtMs: number;
}

export interface OwnerRecoveryEventItem {
  readonly eventId: string;
  readonly shopId: string;
  readonly action: string;
  readonly actorSubject: string;
  readonly previousGmail: string;
  readonly newGmail: string;
  readonly newSecurityEpoch: number;
  readonly reason: string;
  readonly createdAtMs: number;
}

async function requestJson<T>(
  path: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  { fetchImpl = globalThis.fetch }: AdminFetchOptions = {},
): Promise<ApiReply<T>> {
  if (path.includes('?')) {
    throw new Error(`Query strings are prohibited on Admin endpoints: ${path}`);
  }
  const init: RequestInit = {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  };
  const response = await fetchImpl(path, init);
  const parsed = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const errMsg = typeof parsed?.error === 'string'
    ? parsed.error
    : typeof parsed?.message === 'string'
      ? parsed.message
      : undefined;
  const code = typeof parsed?.code === 'string' ? parsed.code : undefined;
  return {
    ok: response.ok,
    status: response.status,
    data: response.ok ? (parsed as T | null) : null,
    error: response.ok ? undefined : errMsg || `Request failed (HTTP ${response.status})`,
    code,
  };
}

export function fetchAdminSession(opts?: AdminFetchOptions) {
  return requestJson<PlatformAdminSession>('/api/platform/auth/session', 'GET', undefined, opts);
}

export function logoutAdminSession(opts?: AdminFetchOptions) {
  return requestJson<{ signedOut?: boolean }>('/api/platform/auth/logout', 'POST', {}, opts);
}

export function fetchPlatformSignups(
  filter: { statusFilter?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ signups: AdminSignupItem[] }>(
    '/api/platform/signups/list',
    'POST',
    { statusFilter: filter.statusFilter ?? 'ALL', limit: filter.limit ?? 100 },
    opts,
  );
}

export function approvePlatformSignup(signupId: string, opts?: AdminFetchOptions) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/signups/approve',
    'POST',
    { signupId, operationId: crypto.randomUUID() },
    opts,
  );
}

export function rejectPlatformSignup(signupId: string, reason: string, opts?: AdminFetchOptions) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/signups/reject',
    'POST',
    { signupId, reason },
    opts,
  );
}

export function bootstrapShopPoolDb(shopId: string, opts?: AdminFetchOptions) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/shops/bootstrap-pool-db',
    'POST',
    { shopId },
    opts,
  );
}

export function freezeShop(shopId: string, reason: string, opts?: AdminFetchOptions) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/shops/freeze',
    'POST',
    { shopId, reason },
    opts,
  );
}

export function unfreezeShop(shopId: string, reason: string, opts?: AdminFetchOptions) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/shops/unfreeze',
    'POST',
    { shopId, reason },
    opts,
  );
}

export function recoverOwnerGmail(
  payload: {
    shopId: string;
    newGmail: string;
    reason: string;
    applyToAllOwnerShops?: boolean;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/shops/recover-owner',
    'POST',
    {
      shopId: payload.shopId,
      newGmail: payload.newGmail,
      reason: payload.reason,
      applyToAllOwnerShops: payload.applyToAllOwnerShops === true,
    },
    opts,
  );
}

export function fetchRecoveryEvents(shopId?: string, opts?: AdminFetchOptions) {
  return requestJson<{ events: OwnerRecoveryEventItem[] }>(
    '/api/platform/shops/recovery-events',
    'POST',
    shopId ? { shopId, limit: 50 } : { limit: 50 },
    opts,
  );
}

export function fetchShopFeatureGrants(shopId?: string, opts?: AdminFetchOptions) {
  return requestJson<{ grants: SaasFeatureGrantItem[]; events: Record<string, unknown>[] }>(
    '/api/platform/shops/feature-grants/list',
    'POST',
    shopId ? { shopId, limit: 100 } : { limit: 100 },
    opts,
  );
}

export function setShopFeatureGrant(
  payload: {
    shopId: string;
    featureKey: string;
    enabled: boolean;
    grantType?: 'GRANT' | 'TRIAL' | 'PLAN';
    days?: number | null;
    usageLimit?: number | null;
    usagePeriod?: 'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY';
    resetUsage?: boolean;
    reason?: string;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/shops/feature-grants/set',
    'POST',
    payload as unknown as Record<string, unknown>,
    opts,
  );
}

export function startHostedSupportVisit(
  shopId: string,
  reason: string,
  opts?: AdminFetchOptions,
) {
  return requestJson<{ supportToken?: string; eventId?: string; operationId?: string }>(
    '/api/platform/support/start',
    'POST',
    { shopId, operationId: crypto.randomUUID(), reason },
    opts,
  );
}

export function fetchSaasInbox(opts?: AdminFetchOptions) {
  return requestJson<SaasInboxResponse>('/api/platform/saas/inbox', 'POST', {}, opts);
}

export function fetchSaasShops(
  filter: {
    search?: string;
    statusFilter?: string;
    lifecycleFilter?: 'ACTIVE' | 'DELETED' | 'ALL';
    limit?: number;
  } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; shops: SaasShopListItem[] }>(
    '/api/platform/saas/shops/list',
    'POST',
    filter,
    opts,
  );
}

export function fetchSaasShopDetail(shopId: string, opts?: AdminFetchOptions) {
  return requestJson<SaasShopDetailResponse>(
    '/api/platform/saas/shops/detail',
    'POST',
    { shopId },
    opts,
  );
}

export function updateSaasSubscription(
  payload: {
    ownerAccountId?: string;
    shopId?: string;
    planCode?: string;
    status?: string;
    addDays?: number;
    endsAtMs?: number | null;
    graceEndsAtMs?: number | null;
    expiryNote?: string;
    billingState?: 'ACTIVE' | 'PLAN_FROZEN';
    frozenReason?: string;
    reason?: string;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/saas/subscriptions/update',
    'POST',
    payload as Record<string, unknown>,
    opts,
  );
}

export function fetchSaasCatalog(includeArchived = true, opts?: AdminFetchOptions) {
  return requestJson<{
    status: string;
    plans: SaasPlanItem[];
    addons: SaasAddonItem[];
    offers: SaasOfferItem[];
  }>('/api/platform/saas/catalog/list', 'POST', { includeArchived }, opts);
}

export function upsertSaasCatalogItem(
  payload: Record<string, unknown>,
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/saas/catalog/upsert',
    'POST',
    payload,
    opts,
  );
}

export function deleteSaasCatalogItem(
  payload: { entity: 'plan' | 'addon' | 'offer'; code: string },
  opts?: AdminFetchOptions,
) {
  return requestJson<{
    status: string;
    entity: 'plan' | 'addon' | 'offer';
    code: string;
    deleted: boolean;
    auditId?: string;
  }>('/api/platform/saas/catalog/delete', 'POST', payload, opts);
}

export function fetchSaasInvoices(
  filter: { ownerAccountId?: string; shopId?: string; status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; invoices: SaasInvoiceItem[] }>(
    '/api/platform/saas/invoices/list',
    'POST',
    filter,
    opts,
  );
}

export function createSaasInvoice(
  payload: Record<string, unknown>,
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; invoice: SaasInvoiceItem }>(
    '/api/platform/saas/invoices/create',
    'POST',
    { operationId: crypto.randomUUID(), ...payload },
    opts,
  );
}

export function fetchSaasPayments(
  filter: { ownerAccountId?: string; shopId?: string; invoiceId?: string; status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; payments: SaasPaymentItem[] }>(
    '/api/platform/saas/payments/list',
    'POST',
    filter,
    opts,
  );
}

export function verifySaasPayment(
  payload: { paymentId: string; decision: 'APPROVE' | 'REJECT'; rejectionReason?: string },
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/saas/payments/verify',
    'POST',
    payload,
    opts,
  );
}

export function fetchSaasRefunds(
  filter: { ownerAccountId?: string; shopId?: string; paymentId?: string; status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; refunds: SaasRefundItem[] }>(
    '/api/platform/saas/refunds/list',
    'POST',
    filter,
    opts,
  );
}

export function createSaasRefund(
  payload: { paymentId: string; amountMinor: number; method: string; reason: string },
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; refund: SaasRefundItem }>(
    '/api/platform/saas/refunds/create',
    'POST',
    { operationId: crypto.randomUUID(), ...payload },
    opts,
  );
}

export function processSaasRefund(
  payload: { refundId: string; decision: 'COMPLETE' | 'REJECT'; note?: string },
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/saas/refunds/process',
    'POST',
    payload,
    opts,
  );
}

export function fetchSaasSmsLedger(
  filter: { ownerAccountId?: string; shopId?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{
    status: string;
    ownerAccountId: string | null;
    balance: number;
    entries: SaasSmsEntry[];
  }>('/api/platform/saas/sms/ledger', 'POST', filter, opts);
}

export function adjustSaasSmsCredits(
  payload: {
    ownerAccountId?: string;
    shopId?: string;
    deltaCredits: number;
    kind?: 'GRANT' | 'ADJUSTMENT' | 'PURCHASE' | 'REFUND';
    note?: string;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; entryId: string; balanceAfter: number }>(
    '/api/platform/saas/sms/adjust',
    'POST',
    { operationId: crypto.randomUUID(), kind: 'ADJUSTMENT', ...payload },
    opts,
  );
}

export function fetchSaasReportsSummary(opts?: AdminFetchOptions) {
  return requestJson<{ status: string; summary: SaasReportsSummary }>(
    '/api/platform/saas/reports/summary',
    'GET',
    undefined,
    opts,
  );
}

export function fetchSaasAuditLog(
  filter: { ownerAccountId?: string; shopId?: string; action?: string; actorType?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; events: SaasAuditEventItem[] }>(
    '/api/platform/saas/audit/list',
    'POST',
    filter,
    opts,
  );
}

export function fetchSaasSettings(opts?: AdminFetchOptions) {
  return requestJson<{ status: string; settings: Record<string, unknown>; meta: Record<string, unknown> }>(
    '/api/platform/saas/settings',
    'GET',
    undefined,
    opts,
  );
}

export function updateSaasSettings(
  settings: Record<string, unknown>,
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/saas/settings/update',
    'POST',
    { settings },
    opts,
  );
}

export function fetchSaasSupportRequests(
  filter: { shopId?: string; status?: string; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; requests: SaasSupportRequestItem[] }>(
    '/api/platform/saas/support/requests/list',
    'POST',
    filter,
    opts,
  );
}

export function createSaasSupportRequest(
  shopId: string,
  reason: string,
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; request: SaasSupportRequestItem }>(
    '/api/platform/saas/support/requests/create',
    'POST',
    { shopId, reason },
    opts,
  );
}

export function startSupportSessionApproved(
  payload: { shopId: string; requestId: string; reason?: string },
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; session: SaasSupportSessionItem }>(
    '/api/platform/saas/support/sessions/start',
    'POST',
    { shopId: payload.shopId, requestId: payload.requestId, overrideMode: false, reason: payload.reason },
    opts,
  );
}

export function startSupportSessionOverride(
  payload: { shopId: string; totpCode: string; reason: string },
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; session: SaasSupportSessionItem }>(
    '/api/platform/saas/support/sessions/start',
    'POST',
    {
      shopId: payload.shopId,
      overrideMode: true,
      totpCode: payload.totpCode,
      reason: payload.reason,
    },
    opts,
  );
}

export function extendSupportSession(
  sessionId: string,
  addMinutes: 10 | 15,
  opts?: AdminFetchOptions,
) {
  return requestJson<{ status: string; session: SaasSupportSessionItem }>(
    '/api/platform/saas/support/sessions/extend',
    'POST',
    { sessionId, addMinutes },
    opts,
  );
}

export function endSupportSession(
  sessionId: string,
  reason = 'Ended by Super Admin',
  opts?: AdminFetchOptions,
) {
  return requestJson<Record<string, unknown>>(
    '/api/platform/saas/support/sessions/end',
    'POST',
    { sessionId, reason },
    opts,
  );
}

export function fetchSaasSupportSessions(
  filter: { shopId?: string; activeOnly?: boolean; limit?: number } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<{
    status: string;
    sessions: SaasSupportSessionItem[];
    events: Record<string, unknown>[];
  }>('/api/platform/saas/support/sessions/list', 'POST', filter, opts);
}

export interface SupportSafeConfigReadResponse {
  readonly status: string;
  readonly shopId: string;
  readonly sessionId: string;
  readonly accessMode: 'OWNER_APPROVED' | 'SUPER_ADMIN_TOTP_OVERRIDE';
  readonly ownerVisible: boolean;
  readonly premiumInvoiceUnlocked: boolean;
  readonly allowedKeys: string[];
  readonly allowedTableIds: string[];
  readonly configs: Record<string, unknown>;
}

export interface SupportSafeConfigUpdateResponse {
  readonly status: string;
  readonly shopId: string;
  readonly sessionId: string;
  readonly configKey: string;
  readonly value: unknown;
  readonly auditId: string;
  readonly accessMode: 'OWNER_APPROVED' | 'SUPER_ADMIN_TOTP_OVERRIDE';
  readonly ownerVisible: boolean;
}

export function readSupportSafeConfig(
  shopId: string,
  sessionId: string,
  opts?: AdminFetchOptions,
) {
  return requestJson<SupportSafeConfigReadResponse>(
    '/api/platform/saas/support/config/read',
    'POST',
    { shopId, sessionId },
    opts,
  );
}

export function updateSupportSafeConfig(
  payload: {
    shopId: string;
    sessionId: string;
    configKey: string;
    value: unknown;
    reason: string;
    totpCode: string;
    operationId?: string;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<SupportSafeConfigUpdateResponse>(
    '/api/platform/saas/support/config/update',
    'POST',
    {
      shopId: payload.shopId,
      sessionId: payload.sessionId,
      configKey: payload.configKey,
      value: payload.value,
      reason: payload.reason,
      totpCode: payload.totpCode,
      operationId: payload.operationId ?? crypto.randomUUID(),
    },
    opts,
  );
}

export const SAFE_TABLE_PRESET_COLUMNS: Record<string, readonly string[]> = {
  sales: ['invoice', 'customer', 'items', 'total', 'profit', 'paid', 'due', 'payment', 'status'],
  products: ['index', 'product', 'category', 'stock', 'stockValue', 'unit', 'purchase', 'selling', 'status'],
  purchases: ['billNo', 'supplier', 'items', 'total', 'paid', 'due', 'status'],
  parties: ['name', 'phone', 'roles', 'receivable', 'payable', 'status'],
};

export const SAFE_DASHBOARD_WIDGET_LABELS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'today-sales', label: 'Today Sales' },
  { id: 'receivable', label: 'Customer Receivable' },
  { id: 'payable', label: 'Supplier Payable' },
  { id: 'cash', label: 'Cash Position' },
  { id: 'gross-profit', label: 'Gross Profit' },
  { id: 'low-stock', label: 'Low Stock Alerts' },
  { id: 'sales-trend', label: 'Sales Trend Chart' },
  { id: 'cashflow', label: 'Cashflow Chart' },
  { id: 'recent-sales', label: 'Recent Sales' },
  { id: 'dues', label: 'Due Summary' },
];

export interface EditorTablePrefEntry {
  readonly visibleColumns?: Record<string, boolean>;
  readonly columnOrder?: readonly string[];
  readonly density?: 'compact' | 'comfortable' | 'spacious';
  readonly compactMode?: boolean;
}

export interface EditorBusinessProfileState {
  readonly businessCategory: string;
  readonly defaultUnit: string;
  readonly allocation: 'FIFO' | 'FEFO';
  readonly serial: 'Off' | 'Optional' | 'Required';
  readonly warranty: boolean;
  readonly warrantyMonths: number;
  readonly expiry: boolean;
  readonly expiryDays: number;
  readonly tileByDefault: boolean;
}

/** Losslessly hydrate Table Preferences v1 preserving ALL existing tables (including non-presets) and columnOrder. */
export function hydrateTablePreferencesForEditor(
  rawTablePrefs: unknown,
): Record<string, EditorTablePrefEntry> {
  const tablesObj =
    rawTablePrefs &&
    typeof rawTablePrefs === 'object' &&
    !Array.isArray(rawTablePrefs) &&
    (rawTablePrefs as { tables?: unknown }).tables &&
    typeof (rawTablePrefs as { tables?: unknown }).tables === 'object' &&
    !Array.isArray((rawTablePrefs as { tables?: unknown }).tables)
      ? ((rawTablePrefs as { tables: Record<string, unknown> }).tables)
      : {};

  const nextMap: Record<string, EditorTablePrefEntry> = {};

  // 1. Seed preset tables merged with any existing saved config (preserving columnOrder & custom columns)
  for (const tid of Object.keys(SAFE_TABLE_PRESET_COLUMNS)) {
    const raw = tablesObj[tid];
    const existing = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null;
    const rawVis = existing?.visibleColumns && typeof existing.visibleColumns === 'object' && !Array.isArray(existing.visibleColumns)
      ? (existing.visibleColumns as Record<string, boolean>)
      : {};
    const rawOrder = Array.isArray(existing?.columnOrder)
      ? (existing.columnOrder as unknown[]).filter((c): c is string => typeof c === 'string')
      : undefined;
    nextMap[tid] = {
      visibleColumns: {
        ...Object.fromEntries(SAFE_TABLE_PRESET_COLUMNS[tid].map((c) => [c, true])),
        ...rawVis,
      },
      ...(rawOrder ? { columnOrder: [...rawOrder] } : {}),
      density:
        existing?.density === 'compact' || existing?.density === 'comfortable' || existing?.density === 'spacious'
          ? existing.density
          : 'comfortable',
      compactMode: Boolean(existing?.compactMode),
    };
  }

  // 2. Preserve EVERY non-preset table entry verbatim (e.g. customers, suppliers, vendors, returns, expenses, daybook, quotations, cheques, reports)
  for (const [tid, raw] of Object.entries(tablesObj)) {
    if (Object.prototype.hasOwnProperty.call(nextMap, tid)) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const existing = raw as Record<string, unknown>;
    const entry: {
      visibleColumns?: Record<string, boolean>;
      columnOrder?: string[];
      density?: 'compact' | 'comfortable' | 'spacious';
      compactMode?: boolean;
    } = {};
    if (existing.visibleColumns && typeof existing.visibleColumns === 'object' && !Array.isArray(existing.visibleColumns)) {
      entry.visibleColumns = { ...(existing.visibleColumns as Record<string, boolean>) };
    }
    if (Array.isArray(existing.columnOrder)) {
      entry.columnOrder = (existing.columnOrder as unknown[]).filter((c): c is string => typeof c === 'string');
    }
    if (existing.density === 'compact' || existing.density === 'comfortable' || existing.density === 'spacious') {
      entry.density = existing.density;
    }
    if (typeof existing.compactMode === 'boolean') {
      entry.compactMode = existing.compactMode;
    }
    nextMap[tid] = entry;
  }

  return nextMap;
}

/** Losslessly hydrate Dashboard Layout v1 preserving custom loaded widget ordering. */
export function hydrateDashboardLayoutForEditor(
  rawDash: unknown,
): { id: string; visible: boolean }[] {
  const validIds = new Set(SAFE_DASHBOARD_WIDGET_LABELS.map((w) => w.id));
  const seen = new Set<string>();
  const result: { id: string; visible: boolean }[] = [];

  if (Array.isArray(rawDash)) {
    for (const item of rawDash) {
      if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
        const id = (item as { id: string }).id.trim();
        if (validIds.has(id) && !seen.has(id)) {
          seen.add(id);
          result.push({ id, visible: Boolean((item as { visible?: unknown }).visible) });
        }
      }
    }
  }

  for (const meta of SAFE_DASHBOARD_WIDGET_LABELS) {
    if (!seen.has(meta.id)) {
      seen.add(meta.id);
      result.push({ id: meta.id, visible: true });
    }
  }
  return result;
}

/** Losslessly hydrate Business Profile v1 preserving warranty, warrantyMonths, expiry, expiryDays. */
export function hydrateBusinessProfileForEditor(rawProf: unknown): EditorBusinessProfileState {
  const rec = rawProf && typeof rawProf === 'object' && !Array.isArray(rawProf)
    ? (rawProf as Record<string, unknown>)
    : {};
  const prod = rec.products && typeof rec.products === 'object' && !Array.isArray(rec.products)
    ? (rec.products as Record<string, unknown>)
    : {};
  const warrantyMonths = Number(prod.warrantyMonths);
  const expiryDays = Number(prod.expiryDays);
  return {
    businessCategory: typeof rec.businessCategory === 'string' && rec.businessCategory.trim()
      ? rec.businessCategory.trim()
      : 'Other',
    defaultUnit: typeof prod.defaultUnit === 'string' && prod.defaultUnit.trim()
      ? prod.defaultUnit.trim()
      : 'Pcs',
    allocation: prod.allocation === 'FEFO' ? 'FEFO' : 'FIFO',
    serial: prod.serial === 'Optional' || prod.serial === 'Required' ? prod.serial : 'Off',
    warranty: Boolean(prod.warranty),
    warrantyMonths: Number.isInteger(warrantyMonths) && warrantyMonths >= 1 && warrantyMonths <= 1200
      ? warrantyMonths
      : 12,
    expiry: Boolean(prod.expiry),
    expiryDays: Number.isInteger(expiryDays) && expiryDays >= 0 && expiryDays <= 3650
      ? expiryDays
      : 30,
    tileByDefault: Boolean(prod.tileByDefault),
  };
}

export function formatBdtMinor(minor: number | null | undefined): string {
  const value = Number(minor ?? 0) / 100;
  return `৳${value.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function formatAdminDate(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatAdminDateTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function canControlShopAccounts(session: PlatformAdminSession | null): boolean {
  if (!session) return false;
  if (session.isRootSuperAdmin) return true;
  const perms = session.permissions;
  if (!Array.isArray(perms)) return false;
  return perms.includes('*') || perms.includes('shops.control');
}

export function canControlDemoAccounts(session: PlatformAdminSession | null): boolean {
  if (!session) return false;
  if (session.isRootSuperAdmin) return true;
  const perms = session.permissions;
  if (!Array.isArray(perms)) return false;
  return perms.includes('*') || perms.includes('demo.control');
}

export function applyShopAccountControl(
  payload: {
    readonly shopId: string;
    readonly action: ShopAccountControlAction;
    readonly reason: string;
    readonly days?: number;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<{
    readonly status: string;
    readonly shopId: string;
    readonly action: ShopAccountControlAction;
    readonly accountControl: ShopAccountControlDto;
  }>(
    '/api/platform/saas/shops/account-control',
    'POST',
    {
      shopId: payload.shopId,
      action: payload.action,
      reason: payload.reason.trim(),
      ...(typeof payload.days === 'number' ? { days: payload.days } : {}),
    },
    opts,
  );
}

export function fetchDemoAccounts(
  filter: {
    readonly search?: string;
    readonly statusFilter?: 'ALL' | 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
    readonly limit?: number;
  } = {},
  opts?: AdminFetchOptions,
) {
  return requestJson<DemoAccountsListResponse>(
    '/api/platform/saas/demo-accounts/list',
    'POST',
    {
      ...(filter.search && filter.search.trim() ? { search: filter.search.trim() } : {}),
      ...(filter.statusFilter && filter.statusFilter !== 'ALL' ? { statusFilter: filter.statusFilter } : {}),
      ...(typeof filter.limit === 'number' ? { limit: filter.limit } : {}),
    },
    opts,
  );
}

export function applyDemoAccountControl(
  payload: {
    readonly canonicalGmail: string;
    readonly mobileKey?: string;
    readonly action: DemoAccountControlAction;
    readonly reason?: string;
    readonly newCategory?: string;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<{
    readonly status: string;
    readonly action: DemoAccountControlAction;
    readonly account: DemoAccountDto;
  }>(
    '/api/platform/saas/demo-accounts/control',
    'POST',
    {
      canonicalGmail: payload.canonicalGmail.trim().toLowerCase(),
      ...(payload.mobileKey ? { mobileKey: payload.mobileKey.trim() } : {}),
      action: payload.action,
      ...(payload.reason && payload.reason.trim() ? { reason: payload.reason.trim() } : {}),
      ...(payload.newCategory ? { newCategory: payload.newCategory } : {}),
    },
    opts,
  );
}

export function setDemoStoreGlobalPause(
  payload: {
    readonly paused: boolean;
    readonly pauseMessage?: string;
  },
  opts?: AdminFetchOptions,
) {
  return requestJson<{
    readonly status: string;
    readonly storeSettings: DemoStoreSettingsDto;
  }>(
    '/api/platform/saas/demo-accounts/global-pause',
    'POST',
    {
      paused: payload.paused,
      pauseMessage: (payload.pauseMessage ?? '').trim(),
    },
    opts,
  );
}
