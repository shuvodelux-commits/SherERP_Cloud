/**
 * M03/M04 Phase 1: Public Business Signup Intake & Super Admin Approval Pipeline.
 *
 * Flow:
 * 1. Public signup collects ONLY Gmail, valid BD mobile, Business Name, and
 *    Bangladeshi Business Category -> stored as `PENDING` in CONTROL_DB.
 * 2. TOTP-authenticated Super Admin reviews in Control Center and clicks Approve
 *    (or Reject).
 * 3. Approve atomically transitions signup -> `APPROVED`, reserves `shop_id`,
 *    records `platform_owner_identities` (Gmail + canonical BD mobile for future
 *    SMS OTP), creates `platform_shop_provisioning` (`allocated` when claiming a
 *    pre-warmed pool slot in `pool` mode, or `reserved` for `dynamic` mode —
 *    deferring `platform_owner_gmail_approvals` until the `0011` `ready` trigger
 *    verifies the Shop D1 binding), and sends confirmation email via pluggable
 *    Brevo/Resend provider.
 */
import { normalizeGoogleGmail } from './google-id-token.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.js';
import { hashOpaqueSessionToken } from './session-token.js';
import { canonicalStaffLoginPhone, requestValues } from './m04-shop-staff-session-scope.js';
import { buildShopApprovedEmail, sendPlatformEmail } from '../notifications/email-provider.js';
import { listAvailablePoolSlots, resolveProvisioningMode } from '../provisioning/shop-provisioning-router.js';

export const BD_BUSINESS_CATEGORIES = Object.freeze([
  'Hardware & Sanitary',
  'Electronics & Mobile',
  'Garments & Fashion',
  'Grocery / Super Shop',
  'Pharmacy & Medicine',
  'Tiles & Ceramics',
  'Cosmetics & Stationery',
  'Computer & IT',
  'Furniture & Timber',
  'Auto Parts & Workshop',
  'Restaurant / Bakery & Sweets',
  'Agro & Feed',
  'Wholesale / Trading',
  'Other',
]);

const CATEGORY_SET = new Set(BD_BUSINESS_CATEGORIES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAME_RE = /^[^\u0000-\u001f\u007f]{2,120}$/u;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;

/** Public signup submission (no session required; caller must rate-limit / Turnstile-gate). */
export async function submitBusinessSignup(controlDb, input, { nowMs = Date.now() } = {}) {
  if (typeof controlDb?.prepare !== 'function' || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'unavailable', message: 'Signup storage unavailable.' };
  }
  const parsed = requestValues(input, ['gmail', 'mobile', 'businessName', 'businessCategory']);
  if (!parsed) {
    return { status: 'invalid', message: 'Provide gmail, mobile, businessName, and businessCategory.' };
  }
  const gmail = typeof parsed.gmail === 'string' ? normalizeGoogleGmail(parsed.gmail.trim()) : null;
  const mobileKey = canonicalStaffLoginPhone(parsed.mobile);
  const businessName = typeof parsed.businessName === 'string' ? parsed.businessName.trim() : '';
  const businessCategory = typeof parsed.businessCategory === 'string' ? parsed.businessCategory.trim() : '';

  if (!gmail) return { status: 'invalid', message: 'Enter a valid @gmail.com address.' };
  if (!mobileKey) return { status: 'invalid', message: 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX).' };
  if (!NAME_RE.test(businessName)) return { status: 'invalid', message: 'Enter a valid business name (2–120 characters).' };
  if (!CATEGORY_SET.has(businessCategory)) return { status: 'invalid', message: 'Select a valid business category.' };

  const existing = await controlDb.prepare(`
    SELECT signup_id, status FROM platform_signup_requests
    WHERE (gmail = ? OR mobile_key = ?) AND status IN ('PENDING', 'APPROVED')
    LIMIT 1
  `).bind(gmail, mobileKey).first();
  if (existing) {
    return {
      status: 'conflict',
      message: existing.status === 'PENDING'
        ? 'An application with this Gmail or mobile is already awaiting administrator approval.'
        : 'This Gmail or mobile is already registered for an approved business.',
    };
  }

  const signupId = crypto.randomUUID();
  const inserted = await controlDb.prepare(`
    INSERT INTO platform_signup_requests(
      signup_id, gmail, mobile_key, business_name, business_category, status, created_at_ms
    )
    SELECT ?, ?, ?, ?, ?, 'PENDING', ?
    WHERE NOT EXISTS(
      SELECT 1 FROM platform_signup_requests
      WHERE (gmail = ? OR mobile_key = ?) AND status IN ('PENDING', 'APPROVED')
    )
    RETURNING signup_id
  `).bind(signupId, gmail, mobileKey, businessName, businessCategory, nowMs, gmail, mobileKey).first();

  if (!inserted?.signup_id) {
    return { status: 'conflict', message: 'A signup with this Gmail or mobile already exists.' };
  }
  return {
    status: 'created',
    signupId: inserted.signup_id,
    gmail,
    mobileKey,
    businessName,
    businessCategory,
    message: 'Application submitted. Check your Gmail for administrator approval.',
  };
}

/** Super Admin only: list signup applications from Control D1. */
export async function listBusinessSignups(controlDb, sessionToken, { statusFilter = 'ALL', limit = 50 } = {}) {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };
  const admin = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash).first();
  if (!admin) return { status: 'denied' };

  const safeLimit = Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
  const filter = ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter) ? statusFilter : 'ALL';
  const query = filter === 'ALL'
    ? controlDb.prepare(`
        SELECT signup_id AS signupId, gmail, mobile_key AS mobile, business_name AS businessName,
               business_category AS businessCategory, status, shop_id AS shopId,
               rejection_reason AS rejectionReason, created_at_ms AS createdAtMs,
               reviewed_at_ms AS reviewedAtMs
        FROM platform_signup_requests
        ORDER BY created_at_ms DESC LIMIT ?
      `).bind(safeLimit)
    : controlDb.prepare(`
        SELECT signup_id AS signupId, gmail, mobile_key AS mobile, business_name AS businessName,
               business_category AS businessCategory, status, shop_id AS shopId,
               rejection_reason AS rejectionReason, created_at_ms AS createdAtMs,
               reviewed_at_ms AS reviewedAtMs
        FROM platform_signup_requests
        WHERE status = ?
        ORDER BY created_at_ms DESC LIMIT ?
      `).bind(filter, safeLimit);

  const res = await query.all();
  return { status: 'ok', signups: res?.results || [] };
}

/**
 * Super Admin only: approves a PENDING signup, reserves a Shop ID, creates
 * Owner identity records (Gmail + BD mobile), creates a `platform_shop_provisioning`
 * record (`allocated` for pre-warmed pool or `reserved` for dynamic mode), and
 * dispatches the approval confirmation email.
 */
export async function approveBusinessSignup(
  env,
  sessionToken,
  { signupId, operationId = crypto.randomUUID(), nowMs = Date.now(), fetchImpl = globalThis.fetch } = {},
) {
  const controlDb = env?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function' || typeof controlDb?.batch !== 'function') {
    return { status: 'unavailable' };
  }
  if (typeof signupId !== 'string' || !UUID_RE.test(signupId) ||
      typeof operationId !== 'string' || !UUID_RE.test(operationId) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Valid signupId and operationId are required.' };
  }
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };

  const admin = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash).first();
  if (!admin?.subject) return { status: 'denied' };

  const signup = await controlDb.prepare(`
    SELECT signup_id, gmail, mobile_key, business_name, business_category, status, shop_id
    FROM platform_signup_requests WHERE signup_id = ? LIMIT 1
  `).bind(signupId).first();
  if (!signup) return { status: 'not-found' };
  if (signup.status !== 'PENDING') {
    return { status: 'conflict', message: `Signup is already ${signup.status.toLowerCase()}.` };
  }

  const mode = resolveProvisioningMode(env);
  let poolSlot = null;
  if (mode === 'pool') {
    const freeSlots = await listAvailablePoolSlots(env, controlDb);
    poolSlot = freeSlots[0] || null;
  }

  const shopId = crypto.randomUUID();
  const databaseMarker = crypto.randomUUID();
  const identityId = crypto.randomUUID();

  const provisioningStmt = poolSlot
    ? controlDb.prepare(`
        INSERT INTO platform_shop_provisioning(
          shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence
        )
        SELECT ?, ?, ?, 'allocated', ?, ?, 'prewarmed-pool-claim'
        WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
        RETURNING shop_id
      `).bind(shopId, signup.gmail, databaseMarker, poolSlot.databaseId, poolSlot.binding, signupId, shopId)
    : controlDb.prepare(`
        INSERT INTO platform_shop_provisioning(
          shop_id, owner_email, database_marker, stage
        )
        SELECT ?, ?, ?, 'reserved'
        WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
        RETURNING shop_id
      `).bind(shopId, signup.gmail, databaseMarker, signupId, shopId);

  const results = await controlDb.batch([
    controlDb.prepare(`
      INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, created_by_subject, created_at_ms)
      SELECT ?, ?, ?, f.subject, ? ${CURRENT_PLATFORM_ADMIN_FROM}
        AND EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'PENDING')
      RETURNING shop_id
    `).bind(shopId, operationId, signup.business_name, nowMs, sessionHash, signupId),
    controlDb.prepare(`
      UPDATE platform_signup_requests
      SET status = 'APPROVED', shop_id = ?, reviewed_by_subject = ?, reviewed_at_ms = ?
      WHERE signup_id = ? AND status = 'PENDING'
        AND EXISTS(SELECT 1 FROM platform_shop_reservations WHERE shop_id = ?)
      RETURNING signup_id
    `).bind(shopId, admin.subject, nowMs, signupId, shopId),
    controlDb.prepare(`
      INSERT INTO platform_owner_identities(
        identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
      )
      SELECT ?, ?, 'google_gmail', ?, ?, 'Active', 1, ?
      WHERE EXISTS(SELECT 1 FROM platform_signup_requests WHERE signup_id = ? AND status = 'APPROVED' AND shop_id = ?)
      RETURNING identity_id
    `).bind(identityId, shopId, signup.gmail, signup.mobile_key, nowMs, signupId, shopId),
    provisioningStmt,
  ]);

  if (results[0]?.results?.length !== 1 || results[1]?.results?.length !== 1) {
    return { status: 'conflict', message: 'Signup could not be approved (already reviewed or session expired).' };
  }

  let emailResult = { sent: false, skipped: true, provider: 'disabled' };
  const loginOrigin = env?.OWNER_AUTH_ORIGIN || '';
  if (loginOrigin) {
    try {
      const template = buildShopApprovedEmail({
        businessName: signup.business_name,
        shopId,
        category: signup.business_category,
        loginOrigin,
      });
      emailResult = await sendPlatformEmail(
        env,
        { to: signup.gmail, ...template },
        { fetchImpl },
      );
    } catch {
      emailResult = { sent: false, error: 'EMAIL_DISPATCH_ERROR' };
    }
  }

  return {
    status: 'approved',
    signupId,
    shopId,
    gmail: signup.gmail,
    mobileKey: signup.mobile_key,
    businessName: signup.business_name,
    businessCategory: signup.business_category,
    provisioningMode: mode,
    provisioningStage: poolSlot ? 'allocated' : 'reserved',
    poolBinding: poolSlot?.binding || null,
    email: emailResult,
  };
}

/** Super Admin only: rejects a PENDING signup with an optional reason. */
export async function rejectBusinessSignup(controlDb, sessionToken, { signupId, reason = '', nowMs = Date.now() } = {}) {
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  if (typeof signupId !== 'string' || !UUID_RE.test(signupId) ||
      typeof reason !== 'string' || !REASON_RE.test(reason) ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'invalid', message: 'Valid signupId and rejection reason are required.' };
  }
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };

  const admin = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash).first();
  if (!admin?.subject) return { status: 'denied' };

  const updated = await controlDb.prepare(`
    UPDATE platform_signup_requests
    SET status = 'REJECTED', rejection_reason = ?, reviewed_by_subject = ?, reviewed_at_ms = ?
    WHERE signup_id = ? AND status = 'PENDING'
    RETURNING signup_id
  `).bind(reason.trim(), admin.subject, nowMs, signupId).first();

  if (!updated?.signup_id) {
    return { status: 'not-found', message: 'Pending signup not found or already reviewed.' };
  }
  return { status: 'rejected', signupId };
}
