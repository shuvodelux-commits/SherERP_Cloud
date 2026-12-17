/**
 * M03/M04 Phase 1 & Phase 5: Public Business Signup Intake & Super Admin Approval Pipeline.
 *
 * Flow:
 * 1. Public signup collects ONLY Gmail, valid BD mobile, Business Name, and
 *    Bangladeshi Business Category (plus optional allowlisted Demo-to-Trial
 *    funnel metadata `trialDays` and `source`) -> stored as `PENDING` in CONTROL_DB.
 * 2. TOTP-authenticated Super Admin reviews in Control Center and clicks Approve
 *    (or Reject).
 * 3. Approve atomically transitions signup -> `APPROVED`, reserves `shop_id`,
 *    records `platform_owner_identities` (Gmail + canonical BD mobile for future
 *    SMS OTP), creates `platform_shop_provisioning` (`allocated` when claiming a
 *    pre-warmed pool slot in `pool` mode, or `reserved` for `dynamic` mode).
 * 4. When `SHOP_BOOTSTRAP_MIGRATION_SQL` is supplied in pool mode (automatically
 *    injected by `build-admin-control-deploy.mjs`), Approve automatically bootstraps
 *    the claimed `SHOP_POOL_01..09` D1 database (`shop_identity`, `shop_owner_write_grant`,
 *    and all ERP tables through `0033`) in bounded chunks, promotes `stage = 'ready'`
 *    (firing the `0011` trigger to populate `platform_shop_bindings` and
 *    `platform_owner_gmail_approvals`), and sends the Brevo/Resend approval email.
 */
import { normalizeGoogleGmail } from './google-id-token.js';
import { CURRENT_PLATFORM_ADMIN_FROM } from './platform-superadmin-session.js';
import { hashOpaqueSessionToken } from './session-token.js';
import { canonicalStaffLoginPhone, requestValues } from './m04-shop-staff-session-scope.js';
import { buildShopApprovedEmail, sendPlatformEmail } from '../notifications/email-provider.js';
import {
  listAvailablePoolSlots,
  resolveProvisioningMode,
  resolveShopDbBinding,
} from '../provisioning/shop-provisioning-router.js';
import { bootstrapPoolShopDatabase } from '../provisioning/shop-pool-bootstrap.js';
import { BD_BUSINESS_CATEGORIES } from '../modules/business-type-presets.js';

export { BD_BUSINESS_CATEGORIES };

const CATEGORY_SET = new Set(BD_BUSINESS_CATEGORIES);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAME_RE = /^[^\u0000-\u001f\u007f]{2,120}$/u;
const REASON_RE = /^[^\u0000-\u001f\u007f]{0,250}$/u;
const FUNNEL_SOURCE_RE = /^[a-z0-9_-]{1,40}$/;
const FUNNEL_TABLE_DDL = `CREATE TABLE IF NOT EXISTS platform_signup_funnel_metadata (
  signup_id TEXT PRIMARY KEY
    REFERENCES platform_signup_requests(signup_id) ON DELETE RESTRICT
    CHECK(length(signup_id) = 36),
  trial_days INTEGER CHECK(trial_days IS NULL OR trial_days BETWEEN 1 AND 90),
  source TEXT NOT NULL DEFAULT '' CHECK(length(source) <= 40),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT`;

function hasBootstrapSql(env) {
  const bundle = env?.SHOP_BOOTSTRAP_MIGRATION_SQL;
  return Boolean(
    bundle &&
    Array.isArray(bundle.identitySql) && bundle.identitySql.length > 0 &&
    Array.isArray(bundle.schemaSql) && bundle.schemaSql.length > 0,
  );
}

function parseSignupInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return null;
  const requiredKeys = ['gmail', 'mobile', 'businessName', 'businessCategory'];
  const allowedKeys = new Set([...requiredKeys, 'trialDays', 'source']);
  const keys = Object.keys(input);
  if (keys.some(k => !allowedKeys.has(k))) return null;
  const core = {};
  for (const key of requiredKeys) {
    const desc = Object.getOwnPropertyDescriptor(input, key);
    if (!desc || !Object.hasOwn(desc, 'value')) return null;
    core[key] = desc.value;
  }
  const checkedCore = requestValues(core, requiredKeys);
  if (!checkedCore) return null;

  let trialDays = null;
  if (Object.hasOwn(input, 'trialDays')) {
    const desc = Object.getOwnPropertyDescriptor(input, 'trialDays');
    if (!desc || !Object.hasOwn(desc, 'value')) return null;
    if (desc.value !== null && desc.value !== undefined && desc.value !== '') {
      const n = Number(desc.value);
      if (!Number.isInteger(n) || n < 1 || n > 90) return null;
      trialDays = n;
    }
  }

  let source = '';
  if (Object.hasOwn(input, 'source')) {
    const desc = Object.getOwnPropertyDescriptor(input, 'source');
    if (!desc || !Object.hasOwn(desc, 'value')) return null;
    if (desc.value !== null && desc.value !== undefined && desc.value !== '') {
      if (typeof desc.value !== 'string') return null;
      const cleanSource = desc.value.trim().toLowerCase();
      if (!FUNNEL_SOURCE_RE.test(cleanSource)) return null;
      source = cleanSource;
    }
  }

  return { ...checkedCore, trialDays, source };
}

async function persistSignupFunnelMetadata(controlDb, { signupId, trialDays, source, nowMs }) {
  if (trialDays === null && !source) return;
  try {
    await controlDb.prepare(FUNNEL_TABLE_DDL).run();
    await controlDb.prepare(`
      INSERT OR REPLACE INTO platform_signup_funnel_metadata(
        signup_id, trial_days, source, created_at_ms
      ) VALUES (?, ?, ?, ?)
    `).bind(signupId, trialDays, source, nowMs).run();
  } catch {
    // Non-fatal: core signup request is already persisted.
  }
}

async function hasFunnelMetadataTable(controlDb) {
  try {
    const row = await controlDb.prepare(
      `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'platform_signup_funnel_metadata' LIMIT 1`,
    ).first();
    return Boolean(row);
  } catch {
    return false;
  }
}

/** Public signup submission (no session required; caller must rate-limit / Turnstile-gate / OTP-verify). */
export async function submitBusinessSignup(controlDb, input, { nowMs = Date.now() } = {}) {
  if (typeof controlDb?.prepare !== 'function' || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    return { status: 'unavailable', message: 'Signup storage unavailable.' };
  }
  const parsed = parseSignupInput(input);
  if (!parsed) {
    return { status: 'invalid', message: 'Provide gmail, mobile, businessName, and businessCategory.' };
  }
  const gmail = typeof parsed.gmail === 'string' ? normalizeGoogleGmail(parsed.gmail.trim()) : null;
  const mobileKey = canonicalStaffLoginPhone(parsed.mobile);
  const businessName = typeof parsed.businessName === 'string' ? parsed.businessName.trim() : '';
  const businessCategory = typeof parsed.businessCategory === 'string' ? parsed.businessCategory.trim() : '';

  if (!gmail) return { status: 'invalid', message: 'Enter a valid @gmail.com address.' };
  if (gmail.includes('+')) {
    return { status: 'invalid', message: 'Enter your primary @gmail.com address without "+" aliases.' };
  }
  if (!mobileKey) return { status: 'invalid', message: 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX).' };
  if (!NAME_RE.test(businessName)) return { status: 'invalid', message: 'Enter a valid business name (2–120 characters).' };
  if (!CATEGORY_SET.has(businessCategory)) return { status: 'invalid', message: 'Select a valid business category.' };

  const canonicalLocal = gmail.slice(0, gmail.indexOf('@')).replaceAll('.', '');

  const existing = await controlDb.prepare(`
    SELECT signup_id, status FROM platform_signup_requests
    WHERE (
      gmail = ?
      OR replace(substr(gmail, 1, instr(gmail, '@') - 1), '.', '') = ?
      OR mobile_key = ?
    ) AND status IN ('PENDING', 'APPROVED')
    LIMIT 1
  `).bind(gmail, canonicalLocal, mobileKey).first();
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
      WHERE (
        gmail = ?
        OR replace(substr(gmail, 1, instr(gmail, '@') - 1), '.', '') = ?
        OR mobile_key = ?
      ) AND status IN ('PENDING', 'APPROVED')
    )
    RETURNING signup_id
  `).bind(signupId, gmail, mobileKey, businessName, businessCategory, nowMs, gmail, canonicalLocal, mobileKey).first();

  if (!inserted?.signup_id) {
    return { status: 'conflict', message: 'A signup with this Gmail or mobile already exists.' };
  }

  await persistSignupFunnelMetadata(controlDb, {
    signupId: inserted.signup_id,
    trialDays: parsed.trialDays,
    source: parsed.source,
    nowMs,
  });

  return {
    status: 'created',
    signupId: inserted.signup_id,
    gmail,
    mobileKey,
    businessName,
    businessCategory,
    ...(parsed.trialDays !== null ? { trialDays: parsed.trialDays } : {}),
    ...(parsed.source ? { source: parsed.source } : {}),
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
  const includeFunnel = await hasFunnelMetadataTable(controlDb);

  const query = includeFunnel
    ? (filter === 'ALL'
      ? controlDb.prepare(`
          SELECT r.signup_id AS signupId, r.gmail, r.mobile_key AS mobile, r.business_name AS businessName,
                 r.business_category AS businessCategory, r.status, r.shop_id AS shopId,
                 r.rejection_reason AS rejectionReason, r.created_at_ms AS createdAtMs,
                 r.reviewed_at_ms AS reviewedAtMs,
                 m.trial_days AS trialDays, COALESCE(m.source, '') AS source
          FROM platform_signup_requests r
          LEFT JOIN platform_signup_funnel_metadata m ON m.signup_id = r.signup_id
          ORDER BY r.created_at_ms DESC LIMIT ?
        `).bind(safeLimit)
      : controlDb.prepare(`
          SELECT r.signup_id AS signupId, r.gmail, r.mobile_key AS mobile, r.business_name AS businessName,
                 r.business_category AS businessCategory, r.status, r.shop_id AS shopId,
                 r.rejection_reason AS rejectionReason, r.created_at_ms AS createdAtMs,
                 r.reviewed_at_ms AS reviewedAtMs,
                 m.trial_days AS trialDays, COALESCE(m.source, '') AS source
          FROM platform_signup_requests r
          LEFT JOIN platform_signup_funnel_metadata m ON m.signup_id = r.signup_id
          WHERE r.status = ?
          ORDER BY r.created_at_ms DESC LIMIT ?
        `).bind(filter, safeLimit))
    : (filter === 'ALL'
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
        `).bind(filter, safeLimit));

  const res = await query.all();
  return {
    status: 'ok',
    signups: (res?.results || []).map(row => ({
      ...row,
      trialDays: includeFunnel && row.trialDays != null ? Number(row.trialDays) : null,
      source: includeFunnel && typeof row.source === 'string' ? row.source : '',
    })),
  };
}

/**
 * Super Admin only: approves a PENDING signup, reserves a Shop ID, creates
 * Owner identity records (Gmail + BD mobile), creates a `platform_shop_provisioning`
 * record (`allocated` for pre-warmed pool or `reserved` for dynamic mode),
 * automatically bootstraps the claimed pool D1 and promotes `stage='ready'` when
 * `SHOP_BOOTSTRAP_MIGRATION_SQL` is present, and dispatches the approval email.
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

  let provisioningStage = poolSlot ? 'allocated' : 'reserved';
  let bootstrap = null;

  if (poolSlot && hasBootstrapSql(env)) {
    const shopDb = resolveShopDbBinding(env, { binding: poolSlot.binding });
    if (shopDb) {
      try {
        bootstrap = await bootstrapPoolShopDatabase({
          shopDb,
          shopId,
          databaseId: poolSlot.databaseId,
          databaseMarker,
          identitySql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.identitySql,
          schemaSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.schemaSql,
          upgradeSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.upgradeSql || [],
          businessName: signup.business_name,
          businessCategory: signup.business_category,
        });
        const readyRow = await controlDb.prepare(`
          UPDATE platform_shop_provisioning
          SET stage = 'ready', failed_stage = NULL
          WHERE shop_id = ? AND stage = 'allocated'
          RETURNING shop_id
        `).bind(shopId).first();
        if (readyRow?.shop_id === shopId) {
          provisioningStage = 'ready';
        }
      } catch (err) {
        await controlDb.prepare(`
          UPDATE platform_shop_provisioning
          SET failed_stage = 'schema-migrations'
          WHERE shop_id = ? AND stage = 'allocated'
        `).bind(shopId).run().catch(() => {});
        bootstrap = {
          status: 'failed',
          error: typeof err?.message === 'string' ? err.message : 'SHOP_BOOTSTRAP_FAILED',
        };
      }
    }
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
    provisioningStage,
    poolBinding: poolSlot?.binding || null,
    ...(bootstrap ? { bootstrap } : {}),
    email: emailResult,
  };
}

/**
 * Super Admin only: idempotently initializes or upgrades an already-approved
 * pool shop's D1 database (`shop_identity`, `shop_owner_write_grant`, full ERP
 * schema + additive upgrades) and promotes `stage = 'allocated'` -> `'ready'` if needed.
 */
export async function bootstrapApprovedPoolShop(env, sessionToken, { shopId } = {}) {
  const controlDb = env?.CONTROL_DB;
  if (typeof controlDb?.prepare !== 'function') return { status: 'unavailable' };
  if (typeof shopId !== 'string' || !UUID_RE.test(shopId)) {
    return { status: 'invalid', message: 'Valid shopId is required.' };
  }
  const sessionHash = await hashOpaqueSessionToken(sessionToken);
  if (!sessionHash) return { status: 'denied' };

  const admin = await controlDb.prepare(`SELECT f.subject ${CURRENT_PLATFORM_ADMIN_FROM}`)
    .bind(sessionHash).first();
  if (!admin?.subject) return { status: 'denied' };

  if (!hasBootstrapSql(env)) {
    return { status: 'unavailable', message: 'Shop bootstrap SQL bundle is unavailable in this deployment.' };
  }

  const prov = await controlDb.prepare(`
    SELECT shop_id, owner_email, database_id, database_marker, binding_key, stage
    FROM platform_shop_provisioning
    WHERE shop_id = ?
    LIMIT 1
  `).bind(shopId).first();
  if (!prov) return { status: 'not-found', message: 'Provisioned shop not found.' };
  if (!prov.database_id || !prov.database_marker || !prov.binding_key) {
    return { status: 'conflict', message: 'Shop does not have an assigned pre-warmed D1 pool slot.' };
  }

  const shopDb = resolveShopDbBinding(env, { binding: prov.binding_key });
  if (!shopDb) {
    return { status: 'unavailable', message: `D1 binding ${prov.binding_key} is not attached to this Worker.` };
  }

  let bootstrap;
  try {
    bootstrap = await bootstrapPoolShopDatabase({
      shopDb,
      shopId: prov.shop_id,
      databaseId: prov.database_id,
      databaseMarker: prov.database_marker,
      identitySql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.identitySql,
      schemaSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.schemaSql,
      upgradeSql: env.SHOP_BOOTSTRAP_MIGRATION_SQL.upgradeSql || [],
    });
  } catch (err) {
    if (err?.message === 'SHOP_IDENTITY_CONFLICT') {
      return { status: 'conflict', message: 'Target pool database already contains a different shop identity.' };
    }
    return { status: 'unavailable', message: 'Could not bootstrap target shop database.' };
  }

  let finalStage = prov.stage;
  if (prov.stage === 'allocated') {
    const promoted = await controlDb.prepare(`
      UPDATE platform_shop_provisioning
      SET stage = 'ready', failed_stage = NULL
      WHERE shop_id = ? AND stage = 'allocated'
      RETURNING shop_id
    `).bind(shopId).first();
    if (promoted?.shop_id === shopId) {
      finalStage = 'ready';
    }
  }

  return {
    status: 'ready',
    shopId: prov.shop_id,
    ownerEmail: prov.owner_email,
    poolBinding: prov.binding_key,
    provisioningStage: finalStage,
    bootstrap,
  };
}

/** Super Admin only: rejects a PENDING signup with an optional reason (SQL-fenced against session revocation). */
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
      AND EXISTS(SELECT 1 ${CURRENT_PLATFORM_ADMIN_FROM})
    RETURNING signup_id
  `).bind(reason.trim(), admin.subject, nowMs, signupId, sessionHash).first();

  if (!updated?.signup_id) {
    return { status: 'not-found', message: 'Pending signup not found or already reviewed.' };
  }
  return { status: 'rejected', signupId };
}
