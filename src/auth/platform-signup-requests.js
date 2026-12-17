/**
 * Platform Business Signup Request & Approval Queue Service (Phase 1 / M03+M04).
 *
 * Security invariants:
 * - Public signup creates ONLY a `PENDING` row in `platform_signup_requests`.
 *   It NEVER writes `platform_shop_reservations`, `platform_owner_gmail_approvals`,
 *   or `platform_owner_identities`.
 * - Approval (`approveBusinessSignup`) requires a verified Super Admin subject and
 *   atomically claims the pending signup (`status = 'PENDING'`), provisions the
 *   Shop D1 binding via the configured `D1Provisioner` seam (pool or dynamic),
 *   writes `platform_shop_reservations`, `platform_shop_bindings`,
 *   `platform_shop_provisioning`, `platform_shop_owner_access`, and
 *   `platform_owner_identities` (`status = 'Active'`), while keeping
 *   `platform_owner_gmail_approvals` aligned with the existing 0011 ready trigger.
 * - Optional Demo-to-Trial funnel metadata (`trialDays`, `source`) is strictly
 *   allowlisted and stored in additive `platform_signup_funnel_metadata`.
 * - Rejections record audit notes and never create shop or identity rows.
 */
import { randomUUID } from 'node:crypto';
import { requestValues, text, validShop } from './m04-shop-staff-session-scope.js';
import { normalizeGmail } from './platform-email-otp.js';
import { bootstrapPoolShopD1, ensureShopPoolD1Schema, upgradeShopPoolD1Schema } from '../db/shop-pool-bootstrap.js';
import { getBusinessTypeDefault, seedBusinessTypeProfileInD1 } from '../db/business-type-defaults.js';

export const BD_BUSINESS_CATEGORIES = Object.freeze([
  'Hardware & Sanitary',
  'Tiles & Ceramics',
  'Electronics & Mobile',
  'Grocery & General Store',
  'Pharmacy & Medical',
  'Clothing & Fabrics',
  'Sweets & Bakery',
  'Furniture & Wood / CNC',
  'Auto Parts & Garage',
  'Stationery & Books',
  'Cosmetics & Beauty',
  'Wholesale & Distribution',
  'Poultry, Feed & Agro',
  'Restaurant & Cafe',
  'Other Retail / Trade',
]);

const CATEGORY_SET = new Set(BD_BUSINESS_CATEGORIES);
const SIGNUP_STATUSES = new Set(['PENDING', 'APPROVED', 'REJECTED']);
const ALLOWED_POOL_BINDING_KEYS = /^SHOP_POOL_(?:0[1-9]|[1-9]\d)$/;
const FUNNEL_SOURCE_RE = /^[a-z0-9_-]{1,40}$/;
const FUNNEL_TABLE_DDL = `CREATE TABLE IF NOT EXISTS platform_signup_funnel_metadata (
  signup_id TEXT PRIMARY KEY
    REFERENCES platform_signup_requests(signup_id) ON DELETE RESTRICT
    CHECK(length(signup_id) = 36),
  trial_days INTEGER CHECK(trial_days IS NULL OR trial_days BETWEEN 1 AND 90),
  source TEXT NOT NULL DEFAULT '' CHECK(length(source) <= 40),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT`;

function validPoolBindingKey(value) {
  return typeof value === 'string' && ALLOWED_POOL_BINDING_KEYS.test(value);
}

export function normalizeBdMobile(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[\s-]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(cleaned)) {
    return cleaned.replace(/^\+?880/, '0');
  }
  if (/^01[3-9]\d{8}$/.test(cleaned)) return cleaned;
  return null;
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

async function persistSignupFunnelMetadata(db, { signupId, trialDays, source, nowMs }) {
  if (trialDays === null && !source) return;
  try {
    await db.prepare(FUNNEL_TABLE_DDL).run();
    await db.prepare(
      `INSERT OR REPLACE INTO platform_signup_funnel_metadata(
         signup_id, trial_days, source, created_at_ms
       ) VALUES (?, ?, ?, ?)`,
    ).bind(signupId, trialDays, source, nowMs).run();
  } catch {
    // Non-fatal: core signup request is already persisted.
  }
}

async function hasFunnelMetadataTable(db) {
  try {
    const row = await db.prepare(
      `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'platform_signup_funnel_metadata' LIMIT 1`,
    ).first();
    return Boolean(row);
  } catch {
    return false;
  }
}

function validBusinessName(raw) {
  return text(raw, 2, 120);
}

function validNotes(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  return text(raw, 0, 250);
}

function isUniqueConstraintError(err) {
  const msg = String(err?.message ?? err ?? '');
  return /UNIQUE constraint failed/i.test(msg);
}

/**
 * Submit a new public business signup application.
 * Creates ONLY a `PENDING` request row awaiting Super Admin approval.
 */
export async function submitBusinessSignup(db, input, { nowMs = Date.now() } = {}) {
  if (!db?.prepare) return { status: 'unavailable' };
  const parsed = parseSignupInput(input);
  if (!parsed) return { status: 'invalid', message: 'Invalid signup payload.' };

  const gmail = normalizeGmail(parsed.gmail);
  const mobileKey = normalizeBdMobile(parsed.mobile);
  const businessName = validBusinessName(parsed.businessName);
  const businessCategory = typeof parsed.businessCategory === 'string' && CATEGORY_SET.has(parsed.businessCategory.trim())
    ? parsed.businessCategory.trim()
    : null;

  if (!gmail) return { status: 'invalid', message: 'Enter a valid @gmail.com address.' };
  if (!mobileKey) return { status: 'invalid', message: 'Enter a valid Bangladesh mobile number (01XXXXXXXXX).' };
  if (!businessName) return { status: 'invalid', message: 'Business name must be 2–120 characters.' };
  if (!businessCategory) return { status: 'invalid', message: 'Select a valid business category.' };

  const signupId = randomUUID();
  const now = Number(nowMs);
  if (!Number.isSafeInteger(now) || now <= 0) return { status: 'invalid', message: 'Invalid timestamp.' };

  try {
    const inserted = await db.prepare(
      `INSERT INTO platform_signup_requests(
         signup_id, gmail, mobile_key, business_name, business_category, status, created_at_ms
       ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?)
       RETURNING signup_id, status`,
    ).bind(signupId, gmail, mobileKey, businessName, businessCategory, now).first();

    if (!inserted || inserted.status !== 'PENDING') return { status: 'unavailable' };

    await persistSignupFunnelMetadata(db, {
      signupId: inserted.signup_id,
      trialDays: parsed.trialDays,
      source: parsed.source,
      nowMs: now,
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
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        status: 'conflict',
        message: 'This Gmail or mobile number already has an active or pending registration.',
      };
    }
    return { status: 'unavailable' };
  }
}

/**
 * List business signup requests for the Super Admin Approval Queue.
 */
export async function listBusinessSignups(db, { status = 'PENDING', limit = 50 } = {}) {
  if (!db?.prepare) return { status: 'unavailable', signups: [] };
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 50)));
  const filterStatus = status === 'ALL' ? null : (SIGNUP_STATUSES.has(status) ? status : 'PENDING');
  const includeFunnel = await hasFunnelMetadataTable(db);

  const sql = includeFunnel
    ? (filterStatus
      ? `SELECT r.signup_id, r.gmail, r.mobile_key, r.business_name, r.business_category, r.status,
                r.shop_id, r.reviewed_by_subject, r.review_notes, r.created_at_ms, r.reviewed_at_ms,
                m.trial_days, COALESCE(m.source, '') AS source
         FROM platform_signup_requests r
         LEFT JOIN platform_signup_funnel_metadata m ON m.signup_id = r.signup_id
         WHERE r.status = ?
         ORDER BY r.created_at_ms DESC
         LIMIT ?`
      : `SELECT r.signup_id, r.gmail, r.mobile_key, r.business_name, r.business_category, r.status,
                r.shop_id, r.reviewed_by_subject, r.review_notes, r.created_at_ms, r.reviewed_at_ms,
                m.trial_days, COALESCE(m.source, '') AS source
         FROM platform_signup_requests r
         LEFT JOIN platform_signup_funnel_metadata m ON m.signup_id = r.signup_id
         ORDER BY r.created_at_ms DESC
         LIMIT ?`)
    : (filterStatus
      ? `SELECT signup_id, gmail, mobile_key, business_name, business_category, status,
                shop_id, reviewed_by_subject, review_notes, created_at_ms, reviewed_at_ms
         FROM platform_signup_requests
         WHERE status = ?
         ORDER BY created_at_ms DESC
         LIMIT ?`
      : `SELECT signup_id, gmail, mobile_key, business_name, business_category, status,
                shop_id, reviewed_by_subject, review_notes, created_at_ms, reviewed_at_ms
         FROM platform_signup_requests
         ORDER BY created_at_ms DESC
         LIMIT ?`);

  const rows = filterStatus
    ? await db.prepare(sql).bind(filterStatus, safeLimit).all()
    : await db.prepare(sql).bind(safeLimit).all();

  return {
    status: 'ok',
    signups: (rows?.results ?? []).map(r => ({
      signupId: r.signup_id,
      gmail: r.gmail,
      mobileKey: r.mobile_key,
      businessName: r.business_name,
      businessCategory: r.business_category,
      status: r.status,
      shopId: r.shop_id ?? null,
      reviewedBy: r.reviewed_by_subject ?? null,
      reviewNotes: r.review_notes ?? '',
      createdAtMs: Number(r.created_at_ms),
      reviewedAtMs: r.reviewed_at_ms ? Number(r.reviewed_at_ms) : null,
      trialDays: includeFunnel && r.trial_days != null ? Number(r.trial_days) : null,
      source: includeFunnel && typeof r.source === 'string' ? r.source : '',
    })),
  };
}

/**
 * Super Admin approves a pending signup request:
 * 1. Allocates a Shop D1 via `provisioner.provisionShopD1({ shopId, displayName })`.
 * 2. Registers reservation, binding, provisioning (`ready`), owner access (`enabled=1`),
 *    Gmail approval, and `platform_owner_identities` (`Active`).
 * 3. Marks `platform_signup_requests` as `APPROVED` linked to `shop_id`.
 */
export async function approveBusinessSignup(
  db,
  {
    signupId,
    adminSubject,
    provisioner,
    notes = '',
    env = null,
    migrationSqlBundle = null,
    nowMs = Date.now(),
  } = {},
) {
  if (!db?.prepare || !provisioner?.provisionShopD1) return { status: 'unavailable' };
  const cleanSignupId = validShop(signupId);
  const cleanAdmin = text(adminSubject, 1, 255);
  const cleanNotes = validNotes(notes);
  if (!cleanSignupId || !cleanAdmin || cleanNotes === null) {
    return { status: 'invalid', message: 'Valid signupId and adminSubject are required.' };
  }

  const row = await db.prepare(
    `SELECT signup_id, gmail, mobile_key, business_name, business_category, status
     FROM platform_signup_requests
     WHERE signup_id = ?`,
  ).bind(cleanSignupId).first();

  if (!row) return { status: 'not_found' };
  if (row.status !== 'PENDING') {
    return { status: 'already_reviewed', currentStatus: row.status };
  }

  const shopId = randomUUID();
  const operationId = randomUUID();
  const databaseMarker = randomUUID();
  const identityId = randomUUID();
  const now = Number(nowMs);

  const provisioned = await provisioner.provisionShopD1({
    shopId,
    displayName: row.business_name,
    businessCategory: row.business_category,
  });
  if (!provisioned?.ok || !validShop(provisioned.databaseId)) {
    return {
      status: 'provision_failed',
      message: provisioned?.message || 'Could not allocate Shop D1 database.',
    };
  }
  const bindingKey = provisioned.bindingKey ?? null;
  if (bindingKey !== null && !validPoolBindingKey(bindingKey)) {
    return {
      status: 'provision_failed',
      message: 'Provisioner returned a non-allowlisted binding_key.',
    };
  }

  // If a pre-created pool D1 binding is available in Worker env, initialize its
  // full Shop schema + shop_identity row BEFORE marking the shop ready/approved.
  let poolBootstrapped = false;
  let poolDb = null;
  if (bindingKey && env?.[bindingKey]?.prepare) {
    poolDb = env[bindingKey];
    const boot = await bootstrapPoolShopD1(poolDb, {
      shopId,
      databaseId: provisioned.databaseId,
      databaseMarker,
      migrationSqlBundle,
    });
    if (!boot.ok) {
      return {
        status: 'bootstrap_failed',
        message: boot.message || 'Could not bootstrap Shop D1 schema.',
      };
    }
    poolBootstrapped = true;
  }

  // Atomic claim on PENDING signup before creating tenant records
  const claimed = await db.prepare(
    `UPDATE platform_signup_requests
     SET status = 'APPROVED',
         shop_id = ?,
         reviewed_by_subject = ?,
         review_notes = ?,
         reviewed_at_ms = ?
     WHERE signup_id = ? AND status = 'PENDING'
     RETURNING signup_id`,
  ).bind(shopId, cleanAdmin, cleanNotes, now, cleanSignupId).first();

  if (!claimed) {
    return { status: 'already_reviewed', currentStatus: 'CONFLICT' };
  }

  // 1. Shop reservation + D1 binding
  await db.prepare(
    `INSERT INTO platform_shop_reservations(shop_id, operation_id, display_name, reserved_by_subject, reserved_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(shopId, operationId, row.business_name, cleanAdmin, now).run();

  await db.prepare(
    `INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, bound_by_subject, bound_at_ms)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(shopId, provisioned.databaseId, databaseMarker, cleanAdmin, now).run();

  // 2. Provisioning state (ready) + owner access toggle (enabled)
  await db.prepare(
    `INSERT INTO platform_shop_provisioning(
       shop_id, state, database_id, database_marker, binding_key, updated_by_subject, updated_at_ms
     ) VALUES (?, 'ready', ?, ?, ?, ?, ?)`,
  ).bind(shopId, provisioned.databaseId, databaseMarker, bindingKey, cleanAdmin, now).run();

  await db.prepare(
    `INSERT INTO platform_shop_owner_access(shop_id, enabled, updated_by_subject, updated_at_ms)
     VALUES (?, 1, ?, ?)`,
  ).bind(shopId, cleanAdmin, now).run();

  // 3. Approved Owner Gmail (works cleanly once provisioning.state = 'ready' per 0011 trigger)
  await db.prepare(
    `INSERT INTO platform_owner_gmail_approvals(shop_id, owner_gmail, approved_by_subject, approved_at_ms)
     VALUES (?, ?, ?, ?)`,
  ).bind(shopId, row.gmail, cleanAdmin, now).run();

  // 4. Unified Owner Identity record (supports Google login + future Quick-PIN & Recovery)
  await db.prepare(
    `INSERT INTO platform_owner_identities(
       identity_id, shop_id, identity_type, identity_key, mobile_key, status, security_epoch, created_at_ms
     ) VALUES (?, ?, 'google_gmail', ?, ?, 'Active', 1, ?)`,
  ).bind(identityId, shopId, row.gmail, row.mobile_key, now).run();

  // 5. Auto-seed business-type smart defaults into the freshly bootstrapped Shop D1
  if (poolBootstrapped && poolDb) {
    try {
      const profile = getBusinessTypeDefault(row.business_category);
      await seedBusinessTypeProfileInD1(poolDb, {
        businessName: row.business_name,
        businessCategory: row.business_category,
        profile,
        nowMs: now,
      });
    } catch {
      // Non-fatal: shop provisioning already succeeded.
    }
  }

  return {
    status: 'approved',
    signupId: cleanSignupId,
    shopId,
    databaseId: provisioned.databaseId,
    databaseMarker,
    bindingKey,
    provisioningMode: provisioned.mode,
    poolBootstrapped,
    gmail: row.gmail,
    mobileKey: row.mobile_key,
    businessName: row.business_name,
    businessCategory: row.business_category,
  };
}

/**
 * Super Admin re-runs / ensures Shop D1 schema bootstrap for an already-approved
 * pooled shop (safe idempotent repair if a pool DB was bound before Phase 5).
 */
export async function syncApprovedShopPoolD1(
  db,
  { shopId, env = null, migrationSqlBundle = null } = {},
) {
  if (!db?.prepare) return { status: 'unavailable' };
  const cleanShopId = validShop(shopId);
  if (!cleanShopId) return { status: 'invalid', message: 'Valid shopId is required.' };

  const row = await db.prepare(
    `SELECT b.shop_id, b.database_id, b.database_marker, p.binding_key
     FROM platform_shop_bindings b
     LEFT JOIN platform_shop_provisioning p ON p.shop_id = b.shop_id
     WHERE b.shop_id = ?`,
  ).bind(cleanShopId).first();

  if (!row) return { status: 'not_found' };
  const bindingKey = row.binding_key;
  if (!bindingKey || !validPoolBindingKey(bindingKey)) {
    return { status: 'invalid', message: 'Shop does not have an allowlisted pool D1 binding_key.' };
  }
  const poolDb = env?.[bindingKey];
  if (!poolDb?.prepare) {
    return { status: 'unavailable', message: `D1 binding ${bindingKey} is not bound on this Worker.` };
  }

  const ensured = await ensureShopPoolD1Schema(poolDb, {
    shopId: row.shop_id,
    databaseId: row.database_id,
    databaseMarker: row.database_marker,
    migrationSqlBundle,
  });
  if (!ensured.ok) {
    return { status: 'bootstrap_failed', message: ensured.message };
  }

  let upgraded = { applied: 0, skipped: 0 };
  if (ensured.alreadyInitialized) {
    const up = await upgradeShopPoolD1Schema(poolDb, { migrationSqlBundle });
    if (!up.ok) {
      return { status: 'bootstrap_failed', message: up.message };
    }
    upgraded = { applied: up.applied, skipped: up.skipped };
  }

  return {
    status: 'synced',
    shopId: row.shop_id,
    bindingKey,
    alreadyInitialized: ensured.alreadyInitialized,
    statementsExecuted: ensured.statementsExecuted ?? 0,
    upgradedStatementsApplied: upgraded.applied,
    upgradedStatementsSkipped: upgraded.skipped,
  };
}

/**
 * Super Admin rejects a pending signup request with an audit note.
 */
export async function rejectBusinessSignup(
  db,
  { signupId, adminSubject, notes = '', nowMs = Date.now() } = {},
) {
  if (!db?.prepare) return { status: 'unavailable' };
  const cleanSignupId = validShop(signupId);
  const cleanAdmin = text(adminSubject, 1, 255);
  const cleanNotes = validNotes(notes);
  if (!cleanSignupId || !cleanAdmin || cleanNotes === null) {
    return { status: 'invalid', message: 'Valid signupId and adminSubject are required.' };
  }

  const row = await db.prepare(
    `SELECT signup_id, status FROM platform_signup_requests WHERE signup_id = ?`,
  ).bind(cleanSignupId).first();

  if (!row) return { status: 'not_found' };
  if (row.status !== 'PENDING') {
    return { status: 'already_reviewed', currentStatus: row.status };
  }

  const now = Number(nowMs);
  const updated = await db.prepare(
    `UPDATE platform_signup_requests
     SET status = 'REJECTED',
         reviewed_by_subject = ?,
         review_notes = ?,
         reviewed_at_ms = ?
     WHERE signup_id = ? AND status = 'PENDING'
     RETURNING signup_id`,
  ).bind(cleanAdmin, cleanNotes, now, cleanSignupId).first();

  if (!updated) return { status: 'already_reviewed', currentStatus: 'CONFLICT' };
  return { status: 'rejected', signupId: cleanSignupId, reviewNotes: cleanNotes };
}
