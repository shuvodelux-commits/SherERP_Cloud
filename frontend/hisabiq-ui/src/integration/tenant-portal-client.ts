/**
 * M14-W4: Live Owner Tenant Portal & Multi-Shop HTTP Client.
 *
 * Security & transport invariants:
 * - Same-origin HttpOnly cookie (`credentials: 'same-origin'`, `cache: 'no-store'`).
 * - ZERO URL query strings — every filtered read and mutation uses `POST` JSON bodies.
 * - Client never sends `nowMs` or custom prices; server computes authoritative pricing & timestamps.
 */

export interface PortalFetchOptions {
  readonly fetchImpl?: typeof fetch;
}

export interface PortalReply<T> {
  readonly ok: boolean;
  readonly status: number;
  readonly data: T | null;
  readonly code?: string;
  readonly message?: string;
  readonly raw?: Record<string, unknown> | null;
}

export interface PortalEffectiveFeature {
  readonly enabled: boolean;
  readonly source: 'grant' | 'grant-deny' | 'legacy' | 'plan' | 'locked' | string;
  readonly grantType: string | null;
  readonly expiresAtMs: number | null;
  readonly usageLimit: number | null;
  readonly usageUsed: number;
  readonly usagePeriod: 'NONE' | 'LIFETIME' | 'MONTHLY' | 'DAILY' | string;
  readonly usagePeriodKey: string;
  readonly remaining: number | null;
}

export interface PortalInvoiceItem {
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
  readonly status: 'UNPAID' | 'VERIFICATION_PENDING' | 'PAID' | 'VOID' | 'REFUNDED' | string;
  readonly dueDateMs: number | null;
  readonly paidAtMs: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface PortalPaymentItem {
  readonly id: string;
  readonly paymentNumber: string;
  readonly invoiceId: string;
  readonly method: 'BKASH' | 'NAGAD' | 'ROCKET' | 'BANK' | 'MANUAL' | string;
  readonly senderNumber: string;
  readonly trxId: string;
  readonly amountMinor: number;
  readonly referenceNote: string;
  readonly status: 'VERIFICATION_PENDING' | 'APPROVED' | 'REJECTED' | string;
  readonly rejectionReason: string;
  readonly verifiedAtMs: number | null;
  readonly createdAtMs: number;
}

export interface PortalPlanItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly priceMinor: number;
  readonly maxShops: number;
  readonly maxUsers: number;
  readonly features: readonly string[];
}

export interface PortalAddonItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly description?: string;
  readonly kind: 'FEATURE' | 'SMS_PACK' | 'USERS' | 'SHOPS' | string;
  readonly priceMinor: number;
  readonly payload: Record<string, unknown>;
}

export interface OwnerShopSummaryItem {
  readonly shopId: string;
  readonly displayName: string;
  readonly billingState: 'ACTIVE' | 'PLAN_FROZEN' | string;
  readonly legacyFullAccess?: boolean;
  readonly frozenReason?: string;
  readonly accessEnabled: boolean;
  readonly isCurrent: boolean;
}

export interface PortalPaymentChannelInfo {
  readonly enabled?: boolean;
  readonly number?: string;
  readonly accountType?: string;
  readonly bankName?: string;
  readonly accountName?: string;
  readonly accountNumber?: string;
  readonly branch?: string;
}

export interface PortalSupportContact {
  readonly phone?: string;
  readonly whatsapp?: string;
  readonly email?: string;
  readonly hours?: string;
}

export interface OwnerPortalSubscriptionData {
  readonly ownerAccountId: string;
  readonly subscription: {
    readonly planCode: string;
    readonly planName: string;
    readonly status: string;
    readonly effectiveStatus: 'TRIAL' | 'ACTIVE' | 'GRACE' | 'PAST_DUE' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED' | string;
    readonly isLocked: boolean;
    readonly startsAtMs: number | null;
    readonly endsAtMs: number | null;
    readonly graceEndsAtMs: number | null;
    readonly maxShops: number;
    readonly maxUsers: number;
    readonly planFeatures: readonly string[];
  };
  readonly shop: {
    readonly shopId: string;
    readonly displayName: string;
    readonly billingState: 'ACTIVE' | 'PLAN_FROZEN' | string;
    readonly legacyFullAccess: boolean;
    readonly frozenReason: string;
  };
  readonly effectiveFeatures: Record<string, PortalEffectiveFeature>;
  readonly smsBalance: number;
  readonly invoices: readonly PortalInvoiceItem[];
  readonly payments: readonly PortalPaymentItem[];
  readonly catalog: {
    readonly plans: readonly PortalPlanItem[];
    readonly addons: readonly PortalAddonItem[];
  };
  readonly settings: {
    readonly payment_channels: Record<string, PortalPaymentChannelInfo>;
    readonly support_contact: PortalSupportContact;
  };
  readonly shopsSummary: {
    readonly activeShopCount: number;
    readonly totalShopCount: number;
    readonly maxShops: number;
    readonly monthlySwapUsed: boolean;
    readonly dhakaYearMonth: string;
    readonly shops: readonly OwnerShopSummaryItem[];
  };
}

export interface OwnerSupportRequestItem {
  readonly requestId: string;
  readonly shopId: string;
  readonly displayName: string;
  readonly reason: string;
  readonly status: string;
  readonly effectiveStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED' | 'EXPIRED' | string;
  readonly requestedAtMs: number;
  readonly requestExpiresAtMs: number;
  readonly decidedAtMs: number | null;
  readonly approvedUntilMs: number | null;
  readonly revokedAtMs: number | null;
}

export interface OwnerActiveSupportSession {
  readonly sessionId: string;
  readonly shopId: string;
  readonly requestId: string | null;
  readonly reason: string;
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
  readonly maxExpiresAtMs: number;
  readonly extensionsCount: number;
  readonly actor: string;
}

export interface OwnerSupportAuditEvent {
  readonly eventType: string;
  readonly eventAtMs: number;
  readonly operationId: string;
  readonly reason: string;
  readonly actor: string;
}

export interface CreateShopResult {
  readonly status: 'created' | 'provisioning_pending';
  readonly shopId?: string;
  readonly signupId?: string;
  readonly displayName: string;
  readonly businessCategory: string;
  readonly poolBinding?: string;
  readonly provisioningStage?: string;
  readonly message?: string;
}

export const BD_BUSINESS_CATEGORIES: readonly string[] = Object.freeze([
  'Sanitaryware & Tiles',
  'Hardware & Tools',
  'Electronics & Mobile',
  'Grocery & Superstore',
  'Furniture & Woodwork',
  'Sweets & Bakery',
  'Garments & Fashion',
  'Pharmacy & Healthcare',
  'Wholesale & Distribution',
  'Other Retail / Service',
]);

async function portalRequest<T>(
  path: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  { fetchImpl = globalThis.fetch }: PortalFetchOptions = {},
): Promise<PortalReply<T>> {
  if (path.includes('?')) {
    throw new Error(`Query strings are prohibited on Owner Portal endpoints: ${path}`);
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
  const code = typeof parsed?.code === 'string' ? parsed.code : undefined;
  const message =
    typeof parsed?.message === 'string'
      ? parsed.message
      : typeof parsed?.error === 'string'
        ? parsed.error
        : undefined;
  const payload =
    parsed && 'data' in parsed && parsed.data !== undefined
      ? (parsed.data as T)
      : (parsed as T | null);
  return {
    ok: response.ok,
    status: response.status,
    data: response.ok ? payload : null,
    code,
    message: response.ok ? undefined : message || `Request failed (HTTP ${response.status})`,
    raw: parsed,
  };
}

export function fetchOwnerPortalSubscription(opts?: PortalFetchOptions) {
  return portalRequest<OwnerPortalSubscriptionData>(
    '/api/owner/portal/subscription',
    'GET',
    undefined,
    opts,
  );
}

export function createOwnerPortalInvoice(
  payload: {
    readonly kind: 'PLAN_RENEWAL' | 'PLAN_UPGRADE' | 'ADDON' | 'SMS_PACK' | 'FEATURE_UNLOCK';
    readonly planCode?: string;
    readonly addonCode?: string;
    readonly offerCode?: string;
    readonly months?: number;
    readonly shopId?: string;
    readonly operationId?: string;
  },
  opts?: PortalFetchOptions,
) {
  const body: Record<string, unknown> = {
    kind: payload.kind,
    operationId: payload.operationId || crypto.randomUUID(),
  };
  if (payload.planCode) body.planCode = payload.planCode;
  if (payload.addonCode) body.addonCode = payload.addonCode;
  if (payload.offerCode) body.offerCode = payload.offerCode;
  if (payload.months !== undefined) body.months = payload.months;
  if (payload.shopId) body.shopId = payload.shopId;
  return portalRequest<{ invoice: PortalInvoiceItem }>(
    '/api/owner/portal/invoices',
    'POST',
    body,
    opts,
  );
}

export function submitOwnerPortalPayment(
  payload: {
    readonly invoiceId: string;
    readonly method: 'BKASH' | 'NAGAD' | 'ROCKET' | 'BANK' | 'MANUAL';
    readonly senderNumber: string;
    readonly trxId: string;
    readonly amountMinor: number;
    readonly referenceNote?: string;
    readonly operationId?: string;
  },
  opts?: PortalFetchOptions,
) {
  return portalRequest<{ payment: PortalPaymentItem }>(
    '/api/owner/portal/payments',
    'POST',
    {
      invoiceId: payload.invoiceId,
      method: payload.method,
      senderNumber: payload.senderNumber,
      trxId: payload.trxId,
      amountMinor: payload.amountMinor,
      referenceNote: payload.referenceNote ?? '',
      operationId: payload.operationId || crypto.randomUUID(),
    },
    opts,
  );
}

export function fetchOwnerSupportRequests(
  filter: { readonly shopId?: string; readonly limit?: number } = {},
  opts?: PortalFetchOptions,
) {
  const body: Record<string, unknown> = {};
  if (filter.shopId) body.shopId = filter.shopId;
  if (filter.limit !== undefined) body.limit = filter.limit;
  return portalRequest<{
    requests: readonly OwnerSupportRequestItem[];
    activeSessions: readonly OwnerActiveSupportSession[];
  }>('/api/owner/portal/support/requests/list', 'POST', body, opts);
}

export function approveOwnerSupportRequest(requestId: string, opts?: PortalFetchOptions) {
  return portalRequest<{ request: OwnerSupportRequestItem }>(
    '/api/owner/portal/support/requests/approve',
    'POST',
    { requestId },
    opts,
  );
}

export function rejectOwnerSupportRequest(requestId: string, opts?: PortalFetchOptions) {
  return portalRequest<{ request: OwnerSupportRequestItem }>(
    '/api/owner/portal/support/requests/reject',
    'POST',
    { requestId },
    opts,
  );
}

export function revokeOwnerSupportRequest(requestId: string, opts?: PortalFetchOptions) {
  return portalRequest<{ request: OwnerSupportRequestItem; revokedSessionsCount: number }>(
    '/api/owner/portal/support/requests/revoke',
    'POST',
    { requestId },
    opts,
  );
}

export function fetchOwnerSupportAudit(opts?: PortalFetchOptions) {
  return portalRequest<{ events: readonly OwnerSupportAuditEvent[] }>(
    '/api/owner/support/audit',
    'GET',
    undefined,
    opts,
  );
}

export function createOwnerSelfServiceShop(
  payload: {
    readonly businessName: string;
    readonly businessCategory: string;
    readonly operationId?: string;
  },
  opts?: PortalFetchOptions,
) {
  return portalRequest<CreateShopResult>(
    '/api/owner/portal/shops/create',
    'POST',
    {
      businessName: payload.businessName,
      businessCategory: payload.businessCategory,
      operationId: payload.operationId || crypto.randomUUID(),
    },
    opts,
  );
}

export function downgradeFreezeOwnerShops(
  payload: {
    readonly keepActiveShopIds: readonly string[];
    readonly targetPlanCode?: string;
    readonly reason?: string;
  },
  opts?: PortalFetchOptions,
) {
  const body: Record<string, unknown> = {
    keepActiveShopIds: [...payload.keepActiveShopIds],
  };
  if (payload.targetPlanCode) body.targetPlanCode = payload.targetPlanCode;
  if (payload.reason) body.reason = payload.reason;
  return portalRequest<{
    planCode: string;
    maxShops: number;
    activeShopIds: readonly string[];
    frozenShopIds: readonly string[];
  }>('/api/owner/portal/shops/downgrade-freeze', 'POST', body, opts);
}

export function swapOwnerFrozenShop(
  payload: {
    readonly freezeShopId: string;
    readonly unfreezeShopId: string;
    readonly reason?: string;
  },
  opts?: PortalFetchOptions,
) {
  const body: Record<string, unknown> = {
    freezeShopId: payload.freezeShopId,
    unfreezeShopId: payload.unfreezeShopId,
  };
  if (payload.reason) body.reason = payload.reason;
  return portalRequest<{
    swapId: string;
    dhakaYearMonth: string;
    frozenShopId: string;
    unfrozenShopId: string;
  }>('/api/owner/portal/shops/swap-freeze', 'POST', body, opts);
}

export function consumeOwnerFeatureQuota(
  featureKey: string,
  referenceId: string,
  opts?: PortalFetchOptions,
) {
  return portalRequest<{
    allowed: boolean;
    unlimited?: boolean;
    idempotentReplay?: boolean;
    usageUsed?: number;
    usageLimit?: number | null;
    remaining?: number | null;
  }>('/api/owner/usage/consume', 'POST', { featureKey, referenceId }, opts);
}

export function fetchOwnerAuthShops(opts?: PortalFetchOptions) {
  return portalRequest<{
    currentShopId: string;
    shops: readonly OwnerShopSummaryItem[];
  }>('/api/owner/auth/shops', 'POST', {}, opts);
}

export function switchOwnerAuthShop(shopId: string, opts?: PortalFetchOptions) {
  return portalRequest<{
    role: string;
    shopId: string;
    displayName: string;
    billingState: string;
  }>('/api/owner/auth/switch-shop', 'POST', { shopId }, opts);
}

export function formatPortalBdt(minor: number | null | undefined): string {
  const value = Number(minor ?? 0) / 100;
  return `৳${value.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function formatPortalDate(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatPortalDateTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Preview-only sample state used strictly when `integrationMode === 'preview'` (`hisabiq-demo`).
 * Never used in live `shererp` mode.
 */
export function buildPreviewTenantPortalData(shopName = 'Demo Hardware & Sanitary'): OwnerPortalSubscriptionData {
  const now = Date.now();
  const day = 86_400_000;
  const shop1 = '00000000-0000-4000-8000-000000000001';
  return {
    ownerAccountId: 'preview-owner',
    subscription: {
      planCode: 'PRO',
      planName: 'Pro',
      status: 'TRIAL',
      effectiveStatus: 'TRIAL',
      isLocked: false,
      startsAtMs: now - 3 * day,
      endsAtMs: now + 11 * day,
      graceEndsAtMs: now + 18 * day,
      maxShops: 2,
      maxUsers: 10,
      planFeatures: ['invoices.premium', 'reports.sales_summary', 'reports.stock', 'reports.due', 'reports.profit', 'reports.daybook'],
    },
    shop: {
      shopId: shop1,
      displayName: shopName,
      billingState: 'ACTIVE',
      legacyFullAccess: false,
      frozenReason: '',
    },
    effectiveFeatures: {
      'invoices.premium': {
        enabled: true,
        source: 'plan',
        grantType: null,
        expiresAtMs: null,
        usageLimit: null,
        usageUsed: 0,
        usagePeriod: 'NONE',
        usagePeriodKey: '',
        remaining: null,
      },
      'pos.receipt_print': {
        enabled: true,
        source: 'plan',
        grantType: null,
        expiresAtMs: null,
        usageLimit: 500,
        usageUsed: 42,
        usagePeriod: 'MONTHLY',
        usagePeriodKey: new Date(now).toISOString().slice(0, 7),
        remaining: 458,
      },
      'reports.profit': {
        enabled: true,
        source: 'plan',
        grantType: null,
        expiresAtMs: null,
        usageLimit: null,
        usageUsed: 0,
        usagePeriod: 'NONE',
        usagePeriodKey: '',
        remaining: null,
      },
    },
    smsBalance: 150,
    invoices: [],
    payments: [],
    catalog: {
      plans: [
        { id: 'p-free', code: 'FREE', name: 'Free', description: 'Starter POS & basic daily sales summary', priceMinor: 0, maxShops: 1, maxUsers: 1, features: ['reports.sales_summary'] },
        { id: 'p-counter', code: 'COUNTER', name: 'Counter', description: 'Single-shop billing, stock & due tracking', priceMinor: 29900, maxShops: 1, maxUsers: 3, features: ['reports.sales_summary', 'reports.stock', 'reports.due'] },
        { id: 'p-pro', code: 'PRO', name: 'Pro', description: 'Multi-shop POS with profit, Day Book & branded invoices', priceMinor: 49900, maxShops: 2, maxUsers: 10, features: ['invoices.premium', 'reports.sales_summary', 'reports.stock', 'reports.due', 'reports.profit', 'reports.daybook'] },
        { id: 'p-plus', code: 'PLUS', name: 'Plus', description: 'Full ERP suite with balance sheet, SMS gateway & R2 backup', priceMinor: 99900, maxShops: 5, maxUsers: 25, features: ['invoices.premium', 'reports.sales_summary', 'reports.stock', 'reports.due', 'reports.profit', 'reports.daybook', 'reports.balance_sheet', 'sms.gateway', 'backup.r2'] },
      ],
      addons: [
        { id: 'a-sms-500', code: 'SMS_500', name: '500 SMS Pack', description: 'Instant invoice & due reminder SMS credits', kind: 'SMS_PACK', priceMinor: 20000, payload: { credits: 500 } },
      ],
    },
    settings: {
      payment_channels: {
        bkash: { enabled: true, number: '01700-000000', accountType: 'Personal' },
        nagad: { enabled: true, number: '01800-000000', accountType: 'Personal' },
      },
      support_contact: {
        phone: '+880 1700-000000',
        whatsapp: '+880 1700-000000',
        hours: '10:00–22:00 BST',
      },
    },
    shopsSummary: {
      activeShopCount: 1,
      totalShopCount: 1,
      maxShops: 2,
      monthlySwapUsed: false,
      dhakaYearMonth: new Date(now).toISOString().slice(0, 7),
      shops: [
        {
          shopId: shop1,
          displayName: shopName,
          billingState: 'ACTIVE',
          accessEnabled: true,
          isCurrent: true,
        },
      ],
    },
  };
}
