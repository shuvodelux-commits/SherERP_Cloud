/**
 * M03 Portable Cloudflare Account Configuration Engine (Zero Secrets).
 *
 * Centralizes all non-secret Worker names, origins, D1 database bindings,
 * Control D1 migration ordering, and Phase 1-5 runtime variables so deploying
 * SherERP / HisabIQ to any Cloudflare account requires zero manual Dashboard
 * variable clicking or hand-crafted JSON bindings.
 *
 * Pure module: zero network calls, zero filesystem I/O, zero secret storage.
 */
import {
  DEFAULT_POSTHOG_HOST,
  isValidClarityProjectId,
  isValidPosthogHost,
  isValidPosthogPublicKey,
} from '../src/runtime/ux-analytics-config.ts';

export const PORTABLE_CONFIG_VERSION = 1;
export const DEFAULT_ADMIN_RATE_LIMIT_NAMESPACE = '658957';
export const DEFAULT_OWNER_RATE_LIMIT_NAMESPACE = '658960';
export const DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE = '658961';
export const DEFAULT_OWNER_SMS_RATE_LIMIT_NAMESPACE = '658962';

const ACCOUNT_RE = /^[a-f0-9]{32}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const R2_BUCKET_RE = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
const CRON_RE = /^(?:[0-9*/,-]+ ){4}[0-9*/,-]+$/;
const DB_NAME_RE = /^[a-z](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
const POOL_BINDING_RE = /^SHOP_POOL_0[1-9]$/;
const NAMESPACE_RE = /^[1-9][0-9]{0,15}$/;
const GOOGLE_CLIENT_RE = /^[a-zA-Z0-9-]{1,218}\.apps\.googleusercontent\.com$/;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/;
const FORBIDDEN_WORKER_NAMES = new Set(['hisabiq', 'shererp-cloud', 'shererp-cloud-staging']);
const SECRET_KEY_RE = /(?:secret|token|password|api[_-]?key|totp|private[_-]?key|credential)/i;

/**
 * Complete ordered Control D1 migration chain with idempotency sentinels.
 * Every entry checks its sentinel table/column before applying so re-running
 * on an existing or partially migrated Control D1 is safe and idempotent.
 */
export const CONTROL_D1_MIGRATIONS = Object.freeze([
  { path: 'staging-migrations/platform-auth/0001_platform_bootstrap.sql', table: 'platform_first_superadmin' },
  { path: 'staging-migrations/platform-auth/0002_platform_sessions.sql', table: 'platform_admin_sessions' },
  { path: 'staging-migrations/platform-auth/0003_platform_first_mfa_activation.sql', table: 'platform_first_mfa_activation_audit' },
  { path: 'staging-migrations/platform-auth/0004_platform_browser_first_factor.sql', table: 'platform_browser_first_factor' },
  { path: 'staging-migrations/platform-auth/0005_platform_admin_recovery.sql', table: 'platform_admin_recovery_codes' },
  { path: 'staging-migrations/platform-onboarding/0001_shop_reservations.sql', table: 'platform_shop_reservations' },
  { path: 'staging-migrations/platform-onboarding/0002_shop_bindings.sql', table: 'platform_shop_bindings' },
  { path: 'staging-migrations/platform-onboarding/0003_owner_invitations.sql', table: 'platform_owner_invitations' },
  { path: 'staging-migrations/platform-onboarding/0004_first_shop_owner.sql', table: 'platform_first_shop_owners' },
  { path: 'staging-migrations/platform-onboarding/0005_owner_sessions.sql', table: 'platform_shop_owner_sessions' },
  { path: 'staging-migrations/platform-onboarding/0006_owner_login_challenges.sql', table: 'platform_shop_owner_login_challenges' },
  { path: 'staging-migrations/platform-onboarding/0007_owner_gmail_approvals.sql', table: 'platform_owner_gmail_approvals' },
  { path: 'staging-migrations/platform-onboarding/0008_owner_gmail_challenges.sql', table: 'platform_owner_gmail_challenges' },
  { path: 'staging-migrations/platform-owner-write/0009_owner_session_generation.sql', table: 'platform_owner_session_generation' },
  { path: 'staging-migrations/platform-owner-write/0010_owner_grant_claim.sql', table: 'platform_owner_grant_claim' },
  { path: 'staging-migrations/platform-onboarding/0011_control_center_provisioning.sql', table: 'platform_shop_provisioning' },
  { path: 'staging-migrations/platform-onboarding/0012_hosted_shop_provisioning_journal.sql', table: 'platform_hosted_shop_create_journal' },
  { path: 'staging-migrations/platform-onboarding/0013_platform_signup_requests.sql', table: 'platform_signup_requests' },
  { path: 'staging-migrations/platform-onboarding/0014_owner_trusted_device_pin_and_recovery.sql', table: 'platform_owner_recovery_events' },
  { path: 'staging-migrations/platform-onboarding/0015_platform_shop_feature_grants.sql', table: 'platform_shop_feature_grants' },
  { path: 'staging-migrations/platform-onboarding/0016_platform_support_grants_and_events.sql', table: 'm03_local_support_grants' },
  { path: 'staging-migrations/platform-onboarding/0017_owner_recovery_subject_rotation.sql', table: 'platform_owner_recovery_overrides' },
  { path: 'staging-migrations/platform-onboarding/0018_platform_signup_funnel_metadata.sql', table: 'platform_signup_funnel_metadata' },
  { path: 'staging-migrations/platform-onboarding/0019_control_saas_core.sql', table: 'saas_shop_feature_quota_events' },
  { path: 'staging-migrations/platform-onboarding/0020_control_saas_ops.sql', table: 'saas_sms_sender_requests' },
  { path: 'staging-migrations/platform-onboarding/0021_platform_admin_team.sql', table: 'platform_staff_login_attempts' },
  { path: 'staging-migrations/platform-onboarding/0022_control_shop_delete_and_crm.sql', table: 'saas_admin_notification_reads' },
  { path: 'staging-migrations/platform-onboarding/0023_control_custom_roles_and_account_controls.sql', table: 'saas_shop_account_controls' },
  { path: 'staging-migrations/platform-onboarding/0024_control_catalog_descriptions.sql', table: 'saas_catalog_descriptions' },
  { path: 'staging-migrations/platform-onboarding/0025_control_wave1_4plan_entitlements.sql', table: 'saas_plan_quotas' },
  { path: 'staging-migrations/platform-onboarding/0026_control_wave3_finance_counter_features.sql', table: 'saas_plan_feature_catalog' },
  { path: 'staging-migrations/platform-support/0002_support_write_authority.sql', table: 'm03_support_write_grants' },
].map(entry => Object.freeze(entry)));

/** All Owner ERP feature flags enabled automatically in a portable multi-shop deployment. */
export const PORTABLE_OWNER_ENABLED_FLAGS = Object.freeze([
  'OWNER_LOGIN_ENABLED',
  'OWNER_GMAIL_SIGNUP_ENABLED',
  'OWNER_DASHBOARD_BOOTSTRAP_ENABLED',
  'OWNER_CATALOG_ENABLED',
  'OWNER_CLEAN_PRODUCTS_ENABLED',
  'OWNER_WRITE_GRANTS_ENABLED',
  'OWNER_MVP_PURCHASE_ENABLED',
  'OWNER_MVP_POS_CASH_ENABLED',
  'OWNER_MVP_CASH_RETURN_ENABLED',
  'OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED',
  'OWNER_CUSTOMERS_ENABLED',
  'OWNER_PARTIES_ENABLED',
  'OWNER_ANALYTICS_ENABLED',
  'OWNER_SETTINGS_ENABLED',
  'OWNER_PRODUCTS_MASTER_ENABLED',
  'OWNER_POS_DRAFTS_ENABLED',
  'OWNER_BANK_ENABLED',
  'OWNER_EXPENSE_FINANCE_ENABLED',
  'OWNER_PARTY_COUNTER_ENABLED',
  'OWNER_RETURNS_EDITS_ENABLED',
  'OWNER_STAFF_VENDORS_ENABLED',
  'OWNER_DELETE_ENGINE_ENABLED',
  'OWNER_WARRANTY_ENABLED',
  'OWNER_IMPORT_DRAFTS_ENABLED',
  'OWNER_AUDIT_ALERTS_ENABLED',
  'OWNER_FULL_TRANSACTIONS_V2_ENABLED',
  'OWNER_QUOTATIONS_CHEQUES_ENABLED',
  'OWNER_HISABIQ_UI_DEFAULT_ENABLED',
  'OWNER_PUBLIC_SIGNUP_ENABLED',
  'OWNER_QUICK_PIN_ENABLED',
  'OWNER_STAFF_LOGIN_ENABLED',
  'OWNER_STAFF_RBAC_ENABLED',
  'OWNER_SUPPORT_AUDIT_ENABLED',
]);

export const PORTABLE_OWNER_DISABLED_FLAGS = Object.freeze([
  'OWNER_REDEMPTION_ENABLED',
  'OWNER_PORTAL_ENABLED',
]);

function fail(code) {
  const err = new TypeError(`Portable account configuration invalid (${code}; values withheld)`);
  err.code = code;
  throw err;
}

function isNonZeroUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value) && !/^0+-0+-0+-0+-0+$/.test(value);
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function assertNoSecretKeys(obj) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) assertNoSecretKeys(item);
    return;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(key)) fail('PORTABLE_CONFIG_SECRET_FORBIDDEN');
    assertNoSecretKeys(value);
  }
}

function isHttpsOrigin(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.origin === value && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function normalizeCustomDomain(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const trimmed = String(raw).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!DOMAIN_RE.test(trimmed) || trimmed.endsWith('.workers.dev')) {
    fail('PORTABLE_CONFIG_DOMAIN_INVALID');
  }
  return trimmed;
}

/** Resolves a distinct Cloudflare Workers Rate Limiting namespace ID for `OWNER_OTP_LIMITER`. */
export function resolveOwnerOtpNamespaceId(rateLimits) {
  if (typeof rateLimits?.ownerOtpNamespaceId === 'string' && NAMESPACE_RE.test(rateLimits.ownerOtpNamespaceId)) {
    return rateLimits.ownerOtpNamespaceId;
  }
  const used = new Set([rateLimits?.adminNamespaceId, rateLimits?.ownerNamespaceId]);
  if (!used.has(DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE)) {
    return DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE;
  }
  let candidate = BigInt(rateLimits?.ownerNamespaceId || DEFAULT_OWNER_RATE_LIMIT_NAMESPACE) + 1n;
  while (used.has(String(candidate))) {
    candidate += 1n;
  }
  return String(candidate);
}

/** Resolves a distinct Cloudflare Workers Rate Limiting namespace ID for `OWNER_SMS_LIMITER`. */
export function resolveOwnerSmsNamespaceId(rateLimits) {
  if (typeof rateLimits?.ownerSmsNamespaceId === 'string' && NAMESPACE_RE.test(rateLimits.ownerSmsNamespaceId)) {
    return rateLimits.ownerSmsNamespaceId;
  }
  const otpNamespaceId = resolveOwnerOtpNamespaceId(rateLimits);
  const used = new Set([rateLimits?.adminNamespaceId, rateLimits?.ownerNamespaceId, otpNamespaceId]);
  if (!used.has(DEFAULT_OWNER_SMS_RATE_LIMIT_NAMESPACE)) {
    return DEFAULT_OWNER_SMS_RATE_LIMIT_NAMESPACE;
  }
  let candidate = BigInt(otpNamespaceId) + 1n;
  while (used.has(String(candidate))) {
    candidate += 1n;
  }
  return String(candidate);
}

/**
 * Validates and normalizes a secret-free portable account deployment config.
 * Rejects malformed IDs, duplicate D1 resources, forbidden worker names,
 * mismatched origins, or any embedded secret keys.
 */
export function validatePortableAccountConfig(input) {
  if (!isPlainObject(input)) fail('PORTABLE_CONFIG_INVALID');
  assertNoSecretKeys(input);

  if (input.formatVersion !== PORTABLE_CONFIG_VERSION) fail('PORTABLE_CONFIG_VERSION_INVALID');

  const accountId = typeof input.accountId === 'string' ? input.accountId.trim().toLowerCase() : '';
  if (!ACCOUNT_RE.test(accountId) || /^0+$/.test(accountId)) fail('PORTABLE_CONFIG_ACCOUNT_INVALID');

  const workersSubdomain = typeof input.workersSubdomain === 'string'
    ? input.workersSubdomain.trim().toLowerCase()
    : '';
  if (workersSubdomain && !SLUG_RE.test(workersSubdomain)) fail('PORTABLE_CONFIG_SUBDOMAIN_INVALID');

  if (!isPlainObject(input.workers)) fail('PORTABLE_CONFIG_WORKERS_INVALID');
  const adminWorker = typeof input.workers.admin === 'string' ? input.workers.admin.trim().toLowerCase() : '';
  const ownerWorker = typeof input.workers.owner === 'string' ? input.workers.owner.trim().toLowerCase() : '';
  if (
    !SLUG_RE.test(adminWorker) || !SLUG_RE.test(ownerWorker) ||
    adminWorker === ownerWorker ||
    FORBIDDEN_WORKER_NAMES.has(adminWorker) || FORBIDDEN_WORKER_NAMES.has(ownerWorker)
  ) {
    fail('PORTABLE_CONFIG_WORKERS_INVALID');
  }

  const adminDomain = normalizeCustomDomain(input.customDomains?.admin);
  const ownerDomain = normalizeCustomDomain(input.customDomains?.owner);
  if (adminDomain && ownerDomain && adminDomain === ownerDomain) fail('PORTABLE_CONFIG_DOMAIN_INVALID');
  if ((!adminDomain || !ownerDomain) && !workersSubdomain) fail('PORTABLE_CONFIG_SUBDOMAIN_INVALID');

  const expectedAdminOrigin = adminDomain
    ? `https://${adminDomain}`
    : `https://${adminWorker}.${workersSubdomain}.workers.dev`;
  const expectedOwnerOrigin = ownerDomain
    ? `https://${ownerDomain}`
    : `https://${ownerWorker}.${workersSubdomain}.workers.dev`;

  const adminOrigin = typeof input.origins?.admin === 'string' && input.origins.admin.trim()
    ? input.origins.admin.trim()
    : expectedAdminOrigin;
  const ownerOrigin = typeof input.origins?.owner === 'string' && input.origins.owner.trim()
    ? input.origins.owner.trim()
    : expectedOwnerOrigin;

  if (
    !isHttpsOrigin(adminOrigin) || !isHttpsOrigin(ownerOrigin) ||
    adminOrigin === ownerOrigin ||
    adminOrigin !== expectedAdminOrigin || ownerOrigin !== expectedOwnerOrigin
  ) {
    fail('PORTABLE_CONFIG_ORIGINS_INVALID');
  }

  const googleClientId = typeof input.googleClientId === 'string' ? input.googleClientId.trim() : '';
  if (!GOOGLE_CLIENT_RE.test(googleClientId)) fail('PORTABLE_CONFIG_GOOGLE_CLIENT_INVALID');

  if (!isPlainObject(input.d1) || !isPlainObject(input.d1.control) || !isPlainObject(input.d1.pilot)) {
    fail('PORTABLE_CONFIG_D1_INVALID');
  }
  const controlName = typeof input.d1.control.name === 'string' ? input.d1.control.name.trim() : '';
  const controlId = typeof input.d1.control.id === 'string' ? input.d1.control.id.trim().toLowerCase() : '';
  const pilotName = typeof input.d1.pilot.name === 'string' ? input.d1.pilot.name.trim() : '';
  const pilotId = typeof input.d1.pilot.id === 'string' ? input.d1.pilot.id.trim().toLowerCase() : '';
  const pilotShopId = typeof input.d1.pilot.shopId === 'string' ? input.d1.pilot.shopId.trim().toLowerCase() : '';
  const pilotMarker = typeof input.d1.pilot.marker === 'string' ? input.d1.pilot.marker.trim().toLowerCase() : '';

  if (
    !DB_NAME_RE.test(controlName) || !isNonZeroUuid(controlId) ||
    !DB_NAME_RE.test(pilotName) || !isNonZeroUuid(pilotId) ||
    !isNonZeroUuid(pilotShopId) || !isNonZeroUuid(pilotMarker)
  ) {
    fail('PORTABLE_CONFIG_D1_INVALID');
  }
  if (controlName === pilotName || new Set([controlId, pilotId, pilotShopId, pilotMarker]).size !== 4) {
    fail('PORTABLE_CONFIG_D1_DUPLICATE');
  }

  const usedBindings = new Set(['CONTROL_DB', 'PLATFORM_PILOT_DB']);
  const usedNames = new Set([controlName, pilotName]);
  const usedIds = new Set([controlId, pilotId, pilotShopId, pilotMarker]);

  let demoDb = null;
  const rawDemoDb = input.d1.demoDb ?? input.d1.demo ?? null;
  if (rawDemoDb !== undefined && rawDemoDb !== null) {
    if (!isPlainObject(rawDemoDb)) fail('PORTABLE_CONFIG_D1_INVALID');
    const demoName = typeof rawDemoDb.database_name === 'string'
      ? rawDemoDb.database_name.trim()
      : (typeof rawDemoDb.name === 'string' ? rawDemoDb.name.trim() : '');
    const demoId = typeof rawDemoDb.database_id === 'string'
      ? rawDemoDb.database_id.trim().toLowerCase()
      : (typeof rawDemoDb.id === 'string' ? rawDemoDb.id.trim().toLowerCase() : '');
    if (!DB_NAME_RE.test(demoName) || !isNonZeroUuid(demoId)) {
      fail('PORTABLE_CONFIG_D1_INVALID');
    }
    if (usedNames.has(demoName) || usedIds.has(demoId)) {
      fail('PORTABLE_CONFIG_D1_DUPLICATE');
    }
    usedBindings.add('DEMO_DB');
    usedNames.add(demoName);
    usedIds.add(demoId);
    demoDb = { name: demoName, id: demoId };
  }

  const rawPool = Array.isArray(input.d1.pool) ? input.d1.pool : [];
  if (rawPool.length > 9) fail('PORTABLE_CONFIG_POOL_INVALID');
  const pool = [];
  for (const item of rawPool) {
    if (!isPlainObject(item)) fail('PORTABLE_CONFIG_POOL_INVALID');
    const binding = typeof item.binding === 'string' ? item.binding.trim() : '';
    const dbName = typeof item.database_name === 'string'
      ? item.database_name.trim()
      : (typeof item.name === 'string' ? item.name.trim() : '');
    const dbId = typeof item.database_id === 'string'
      ? item.database_id.trim().toLowerCase()
      : (typeof item.id === 'string' ? item.id.trim().toLowerCase() : '');
    if (!POOL_BINDING_RE.test(binding) || !DB_NAME_RE.test(dbName) || !isNonZeroUuid(dbId)) {
      fail('PORTABLE_CONFIG_POOL_INVALID');
    }
    if (usedBindings.has(binding) || usedNames.has(dbName) || usedIds.has(dbId)) {
      fail('PORTABLE_CONFIG_D1_DUPLICATE');
    }
    usedBindings.add(binding);
    usedNames.add(dbName);
    usedIds.add(dbId);
    pool.push({ binding, database_name: dbName, database_id: dbId });
  }

  const adminNamespaceId = typeof input.rateLimits?.adminNamespaceId === 'string' && input.rateLimits.adminNamespaceId.trim()
    ? input.rateLimits.adminNamespaceId.trim()
    : DEFAULT_ADMIN_RATE_LIMIT_NAMESPACE;
  const ownerNamespaceId = typeof input.rateLimits?.ownerNamespaceId === 'string' && input.rateLimits.ownerNamespaceId.trim()
    ? input.rateLimits.ownerNamespaceId.trim()
    : DEFAULT_OWNER_RATE_LIMIT_NAMESPACE;
  if (!NAMESPACE_RE.test(adminNamespaceId) || !NAMESPACE_RE.test(ownerNamespaceId) || adminNamespaceId === ownerNamespaceId) {
    fail('PORTABLE_CONFIG_RATELIMIT_INVALID');
  }
  const explicitOtpNamespaceId = typeof input.rateLimits?.ownerOtpNamespaceId === 'string' && input.rateLimits.ownerOtpNamespaceId.trim()
    ? input.rateLimits.ownerOtpNamespaceId.trim()
    : '';
  if (explicitOtpNamespaceId && (
    !NAMESPACE_RE.test(explicitOtpNamespaceId) ||
    explicitOtpNamespaceId === adminNamespaceId ||
    explicitOtpNamespaceId === ownerNamespaceId
  )) {
    fail('PORTABLE_CONFIG_RATELIMIT_INVALID');
  }
  const effectiveOtpNamespaceId = resolveOwnerOtpNamespaceId({
    adminNamespaceId,
    ownerNamespaceId,
    ...(explicitOtpNamespaceId ? { ownerOtpNamespaceId: explicitOtpNamespaceId } : {}),
  });
  const explicitSmsNamespaceId = typeof input.rateLimits?.ownerSmsNamespaceId === 'string' && input.rateLimits.ownerSmsNamespaceId.trim()
    ? input.rateLimits.ownerSmsNamespaceId.trim()
    : '';
  if (explicitSmsNamespaceId && (
    !NAMESPACE_RE.test(explicitSmsNamespaceId) ||
    explicitSmsNamespaceId === adminNamespaceId ||
    explicitSmsNamespaceId === ownerNamespaceId ||
    explicitSmsNamespaceId === effectiveOtpNamespaceId
  )) {
    fail('PORTABLE_CONFIG_RATELIMIT_INVALID');
  }

  const emailProvider = ['brevo', 'resend', 'disabled'].includes(String(input.email?.provider || 'disabled').trim().toLowerCase())
    ? String(input.email?.provider || 'disabled').trim().toLowerCase()
    : fail('PORTABLE_CONFIG_EMAIL_INVALID');
  const emailFrom = typeof input.email?.from === 'string' ? input.email.from.trim() : '';
  const emailFromName = typeof input.email?.fromName === 'string' && input.email.fromName.trim()
    ? input.email.fromName.trim().slice(0, 80)
    : 'HisabIQ';
  if (emailProvider !== 'disabled' && !EMAIL_RE.test(emailFrom)) {
    fail('PORTABLE_CONFIG_EMAIL_INVALID');
  }

  const provisioningMode = String(input.provisioningMode || 'pool').trim().toLowerCase();
  if (provisioningMode !== 'pool' && provisioningMode !== 'dynamic') {
    fail('PORTABLE_CONFIG_PROVISIONING_INVALID');
  }

  const smsProvider = String(input.smsProvider || 'disabled').trim().toLowerCase();
  if (!['disabled', 'sslwireless', 'ssl_wireless', 'bulksmsbd', 'greenweb', 'alpha_sms', 'custom_http'].includes(smsProvider)) {
    fail('PORTABLE_CONFIG_SMS_INVALID');
  }

  if (input.hostedSupportEnabled !== undefined && typeof input.hostedSupportEnabled !== 'boolean') {
    fail('PORTABLE_CONFIG_SUPPORT_INVALID');
  }
  const hostedSupportEnabled = input.hostedSupportEnabled === true;

  if (input.deltaSyncEnabled !== undefined && typeof input.deltaSyncEnabled !== 'boolean') {
    fail('PORTABLE_CONFIG_DELTA_SYNC_INVALID');
  }
  const deltaSyncEnabled = typeof input.deltaSyncEnabled === 'boolean' ? input.deltaSyncEnabled : undefined;

  let uxAnalytics = null;
  if (input.uxAnalytics !== undefined && input.uxAnalytics !== null) {
    if (!isPlainObject(input.uxAnalytics)) fail('PORTABLE_CONFIG_UX_ANALYTICS_INVALID');
    if (typeof input.uxAnalytics.enabled !== 'boolean') {
      fail('PORTABLE_CONFIG_UX_ANALYTICS_INVALID');
    }
    let clarityProjectId = null;
    if (input.uxAnalytics.clarityProjectId !== undefined && input.uxAnalytics.clarityProjectId !== null && input.uxAnalytics.clarityProjectId !== '') {
      if (!isValidClarityProjectId(input.uxAnalytics.clarityProjectId)) {
        fail('PORTABLE_CONFIG_UX_ANALYTICS_INVALID');
      }
      clarityProjectId = input.uxAnalytics.clarityProjectId;
    }
    let posthogKey = null;
    if (input.uxAnalytics.posthogKey !== undefined && input.uxAnalytics.posthogKey !== null && input.uxAnalytics.posthogKey !== '') {
      if (!isValidPosthogPublicKey(input.uxAnalytics.posthogKey)) {
        fail('PORTABLE_CONFIG_UX_ANALYTICS_INVALID');
      }
      posthogKey = input.uxAnalytics.posthogKey;
    }
    let posthogHost = null;
    if (input.uxAnalytics.posthogHost !== undefined && input.uxAnalytics.posthogHost !== null && input.uxAnalytics.posthogHost !== '') {
      if (!isValidPosthogHost(input.uxAnalytics.posthogHost)) {
        fail('PORTABLE_CONFIG_UX_ANALYTICS_INVALID');
      }
      posthogHost = input.uxAnalytics.posthogHost;
    }
    uxAnalytics = {
      enabled: input.uxAnalytics.enabled,
      ...(clarityProjectId ? { clarityProjectId } : {}),
      ...(posthogKey ? { posthogKey } : {}),
      ...(posthogHost ? { posthogHost } : (posthogKey ? { posthogHost: DEFAULT_POSTHOG_HOST } : {})),
    };
  }

  let r2Backup = null;
  if (input.r2Backup !== undefined && input.r2Backup !== null) {
    if (!isPlainObject(input.r2Backup)) fail('PORTABLE_CONFIG_R2_BACKUP_INVALID');
    const bucketName = typeof input.r2Backup.bucketName === 'string'
      ? input.r2Backup.bucketName.trim().toLowerCase()
      : '';
    if (!R2_BUCKET_RE.test(bucketName)) fail('PORTABLE_CONFIG_R2_BACKUP_INVALID');
    if (input.r2Backup.enabled !== undefined && typeof input.r2Backup.enabled !== 'boolean') {
      fail('PORTABLE_CONFIG_R2_BACKUP_INVALID');
    }
    let cron = null;
    if (input.r2Backup.cron !== undefined && input.r2Backup.cron !== null && String(input.r2Backup.cron).trim() !== '') {
      if (typeof input.r2Backup.cron !== 'string') fail('PORTABLE_CONFIG_R2_BACKUP_INVALID');
      const normalizedCron = input.r2Backup.cron.trim().replace(/\s+/g, ' ');
      if (normalizedCron.length > 64 || !CRON_RE.test(normalizedCron)) {
        fail('PORTABLE_CONFIG_R2_BACKUP_INVALID');
      }
      cron = normalizedCron;
    }
    let retentionDays = null;
    if (input.r2Backup.retentionDays !== undefined && input.r2Backup.retentionDays !== null) {
      if (
        typeof input.r2Backup.retentionDays !== 'number' ||
        !Number.isInteger(input.r2Backup.retentionDays) ||
        input.r2Backup.retentionDays < 7 ||
        input.r2Backup.retentionDays > 365
      ) {
        fail('PORTABLE_CONFIG_R2_BACKUP_INVALID');
      }
      retentionDays = input.r2Backup.retentionDays;
    }
    r2Backup = {
      bucketName,
      enabled: input.r2Backup.enabled !== false,
      ...(cron ? { cron } : {}),
      ...(retentionDays !== null ? { retentionDays } : {}),
    };
  }

  return {
    formatVersion: PORTABLE_CONFIG_VERSION,
    accountId,
    ...(workersSubdomain ? { workersSubdomain } : {}),
    workers: { admin: adminWorker, owner: ownerWorker },
    origins: { admin: adminOrigin, owner: ownerOrigin },
    ...((adminDomain || ownerDomain)
      ? { customDomains: { ...(adminDomain ? { admin: adminDomain } : {}), ...(ownerDomain ? { owner: ownerDomain } : {}) } }
      : {}),
    googleClientId,
    d1: {
      control: { name: controlName, id: controlId },
      pilot: { name: pilotName, id: pilotId, shopId: pilotShopId, marker: pilotMarker },
      ...(demoDb ? { demoDb } : {}),
      pool,
    },
    rateLimits: {
      adminNamespaceId,
      ownerNamespaceId,
      ...(explicitOtpNamespaceId ? { ownerOtpNamespaceId: explicitOtpNamespaceId } : {}),
      ...(explicitSmsNamespaceId ? { ownerSmsNamespaceId: explicitSmsNamespaceId } : {}),
    },
    email: { provider: emailProvider, from: emailFrom, fromName: emailFromName },
    provisioningMode,
    smsProvider,
    ...(hostedSupportEnabled ? { hostedSupportEnabled: true } : {}),
    ...(deltaSyncEnabled !== undefined ? { deltaSyncEnabled } : {}),
    ...(uxAnalytics ? { uxAnalytics } : {}),
    ...(r2Backup ? { r2Backup } : {}),
  };
}

/** Parses and validates `HISABIQ_DEPLOY_CONFIG_JSON` from a CI/Builds env var. */
export function parsePortableAccountConfigJson(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 16384) {
    fail('PORTABLE_CONFIG_INVALID');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail('PORTABLE_CONFIG_INVALID');
  }
  return validatePortableAccountConfig(parsed);
}

/** Serializes a validated portable account config as a compact single-line JSON string. */
export function serializeDeployConfig(input) {
  return JSON.stringify(validatePortableAccountConfig(input));
}

/**
 * Generates the complete Admin Control Center Wrangler config from a portable
 * account manifest. Sets `keep_vars: true` so Dashboard secrets (`BREVO_API_KEY`,
 * `PLATFORM_TOTP_SECRET`, `RESEND_API_KEY`, `SMS_API_KEY`) are always preserved,
 * while automatically deploying all non-secret runtime vars, D1 pool bindings,
 * rate limiters, and optional custom-domain routes.
 */
export function buildPortableAdminConfig(input, { configInWranglerDir = true } = {}) {
  const cfg = validatePortableAccountConfig(input);
  const rel = path => (configInWranglerDir ? `../${path}` : path);

  const d1Databases = [
    {
      binding: 'CONTROL_DB',
      database_name: cfg.d1.control.name,
      database_id: cfg.d1.control.id,
      migrations_dir: rel('staging-migrations/platform-onboarding'),
      remote: false,
    },
    {
      binding: 'PLATFORM_PILOT_DB',
      database_name: cfg.d1.pilot.name,
      database_id: cfg.d1.pilot.id,
      migrations_dir: rel('staging-migrations/shop-identity'),
      remote: false,
    },
    ...(cfg.d1.demoDb
      ? [{
          binding: 'DEMO_DB',
          database_name: cfg.d1.demoDb.name,
          database_id: cfg.d1.demoDb.id,
          remote: false,
        }]
      : []),
    ...cfg.d1.pool.map(slot => ({
      binding: slot.binding,
      database_name: slot.database_name,
      database_id: slot.database_id,
      remote: false,
    })),
  ];

  const poolInventoryJson = JSON.stringify(
    cfg.d1.pool.map(slot => ({ binding: slot.binding, databaseId: slot.database_id })),
  );

  const vars = {
    PLATFORM_AUTH_SCOPE: 'private-platform-auth',
    PLATFORM_AUTH_ORIGIN: cfg.origins.admin,
    OWNER_AUTH_ORIGIN: cfg.origins.owner,
    PLATFORM_CLIENT_ID: cfg.googleClientId,
    PLATFORM_PILOT_SHOP_ID: cfg.d1.pilot.shopId,
    PLATFORM_PILOT_D1_ID: cfg.d1.pilot.id,
    PLATFORM_PILOT_MARKER: cfg.d1.pilot.marker,
    PLATFORM_SIGNUP_APPROVALS_ENABLED: 'true',
    PLATFORM_OWNER_RECOVERY_ENABLED: 'true',
    PLATFORM_SAAS_CONTROL_ENABLED: 'true',
    ...(cfg.hostedSupportEnabled ? { PLATFORM_HOSTED_SUPPORT_ENABLED: 'true' } : {}),
    D1_PROVISION_MODE: cfg.provisioningMode,
    SHOP_POOL_INVENTORY: poolInventoryJson,
    EMAIL_PROVIDER: cfg.email.provider,
    ...(cfg.email.from ? { EMAIL_FROM: cfg.email.from } : {}),
    EMAIL_FROM_NAME: cfg.email.fromName,
    SMS_PROVIDER: cfg.smsProvider,
  };

  return {
    name: cfg.workers.admin,
    account_id: cfg.accountId,
    main: configInWranglerDir ? 'admin-control-entry.mjs' : '.wrangler/admin-control-entry.mjs',
    compatibility_date: '2026-11-14',
    workers_dev: !cfg.customDomains?.admin,
    preview_urls: false,
    keep_vars: true,
    observability: {
      enabled: true,
      logs: { enabled: true, invocation_logs: true },
      traces: { enabled: true },
    },
    ...(cfg.customDomains?.admin
      ? { routes: [{ pattern: cfg.customDomains.admin, custom_domain: true }] }
      : {}),
    assets: {
      directory: rel('dist-admin'),
      binding: 'ASSETS',
      run_worker_first: true,
      html_handling: 'none',
    },
    d1_databases: d1Databases,
    ratelimits: [
      {
        name: 'PLATFORM_INGRESS',
        namespace_id: cfg.rateLimits.adminNamespaceId,
        simple: { limit: 20, period: 60 },
      },
    ],
    vars,
  };
}

/**
 * Generates the complete Multi-Shop Owner ERP Wrangler config from a portable
 * account manifest. Automatically wires `src/m03-owner-multi-shop-worker.js`,
 * `CONTROL_DB`, `PLATFORM_PILOT_DB`, `SHOP_POOL_01..0N`, `OWNER_INGRESS`,
 * `OWNER_OTP_LIMITER` (5 req/60s for auth/OTP abuse protection),
 * `OWNER_SMS_LIMITER` (20 req/60s per shop for paid SMS gateway protection),
 * `dist-owner` assets, optional custom-domain route, and every Phase 1-5 flag.
 */
export function buildPortableOwnerConfig(input, { configInWranglerDir = false } = {}) {
  const cfg = validatePortableAccountConfig(input);
  const rel = path => (configInWranglerDir ? `../${path}` : path);

  const d1Databases = [
    {
      binding: 'CONTROL_DB',
      database_name: cfg.d1.control.name,
      database_id: cfg.d1.control.id,
      migrations_dir: rel('staging-migrations/platform-onboarding'),
      remote: false,
    },
    {
      binding: 'PLATFORM_PILOT_DB',
      database_name: cfg.d1.pilot.name,
      database_id: cfg.d1.pilot.id,
      migrations_dir: rel('staging-migrations/shop-identity'),
      remote: false,
    },
    ...cfg.d1.pool.map(slot => ({
      binding: slot.binding,
      database_name: slot.database_name,
      database_id: slot.database_id,
      remote: false,
    })),
  ];

  const vars = {
    OWNER_AUTH_ORIGIN: cfg.origins.owner,
    PLATFORM_AUTH_ORIGIN: cfg.origins.admin,
    PLATFORM_OWNER_CLIENT_ID: cfg.googleClientId,
    PLATFORM_PILOT_SHOP_ID: cfg.d1.pilot.shopId,
    PLATFORM_PILOT_D1_ID: cfg.d1.pilot.id,
    PLATFORM_PILOT_MARKER: cfg.d1.pilot.marker,
    ...Object.fromEntries(PORTABLE_OWNER_ENABLED_FLAGS.map(k => [k, 'true'])),
    ...Object.fromEntries(PORTABLE_OWNER_DISABLED_FLAGS.map(k => [k, 'false'])),
    ...(typeof cfg.deltaSyncEnabled === 'boolean'
      ? { OWNER_DELTA_SYNC_ENABLED: cfg.deltaSyncEnabled ? 'true' : 'false' }
      : {}),
    ...(cfg.uxAnalytics
      ? {
          OWNER_UX_ANALYTICS_ENABLED: cfg.uxAnalytics.enabled ? 'true' : 'false',
          ...(cfg.uxAnalytics.clarityProjectId ? { UX_CLARITY_PROJECT_ID: cfg.uxAnalytics.clarityProjectId } : {}),
          ...(cfg.uxAnalytics.posthogKey ? { UX_POSTHOG_PUBLIC_KEY: cfg.uxAnalytics.posthogKey } : {}),
          ...(cfg.uxAnalytics.posthogHost ? { UX_POSTHOG_HOST: cfg.uxAnalytics.posthogHost } : {}),
        }
      : {}),
    ...(cfg.r2Backup ? { OWNER_R2_BACKUP_ENABLED: cfg.r2Backup.enabled ? 'true' : 'false' } : {}),
    ...(cfg.r2Backup?.retentionDays !== undefined
      ? { OWNER_R2_BACKUP_RETENTION_DAYS: String(cfg.r2Backup.retentionDays) }
      : {}),
  };

  return {
    name: cfg.workers.owner,
    account_id: cfg.accountId,
    main: rel(cfg.d1.pool.length > 0
      ? 'src/m03-owner-multi-shop-worker.js'
      : 'src/m03-owner-redemption-worker.js'),
    compatibility_date: '2026-11-14',
    workers_dev: !cfg.customDomains?.owner,
    preview_urls: false,
    keep_vars: true,
    observability: {
      enabled: true,
      logs: { enabled: true, invocation_logs: true },
      traces: { enabled: true },
    },
    ...(cfg.customDomains?.owner
      ? { routes: [{ pattern: cfg.customDomains.owner, custom_domain: true }] }
      : {}),
    ...(cfg.r2Backup?.cron
      ? { triggers: { crons: [cfg.r2Backup.cron] } }
      : {}),
    assets: {
      directory: rel('dist-owner'),
      binding: 'ASSETS',
      run_worker_first: true,
    },
    d1_databases: d1Databases,
    ...(cfg.r2Backup
      ? {
          r2_buckets: [
            {
              binding: 'HISABIQ_SYNC_R2',
              bucket_name: cfg.r2Backup.bucketName,
            },
          ],
        }
      : {}),
    ratelimits: [
      {
        name: 'OWNER_INGRESS',
        namespace_id: cfg.rateLimits.ownerNamespaceId,
        simple: { limit: 120, period: 60 },
      },
      {
        name: 'OWNER_OTP_LIMITER',
        namespace_id: resolveOwnerOtpNamespaceId(cfg.rateLimits),
        simple: { limit: 5, period: 60 },
      },
      {
        name: 'OWNER_SMS_LIMITER',
        namespace_id: resolveOwnerSmsNamespaceId(cfg.rateLimits),
        simple: { limit: 20, period: 60 },
      },
    ],
    vars,
  };
}
