-- M17-W1: Custom & Editable Platform Admin Roles + Unified Shop Account Controls (Issue #1210).
-- Tables:
--   1. platform_roles (system + custom roles with JSON permissions; SUPER_ADMIN immutable/locked; zero SQL DELETE)
--   2. platform_staff_assignments rebuild (replaces hardcoded 5-role CHECK with FK REFERENCES platform_roles)
--   3. saas_shop_account_controls (Sign-in Block, Suspend, Force Sign-Out revocation timestamp; final sentinel table)
-- Numbered Control D1 migration; STRICT tables, PRAGMA foreign_keys = ON safe, idempotent on double-apply.

-- 1. Platform Roles Catalog (Built-in + Custom Roles)
CREATE TABLE IF NOT EXISTS platform_roles (
  role_code TEXT PRIMARY KEY
    CHECK(length(role_code) BETWEEN 3 AND 40 AND role_code = upper(role_code) AND role_code NOT GLOB '*[^A-Z0-9_]*'),
  label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 2 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 300),
  is_system INTEGER NOT NULL DEFAULT 0 CHECK(is_system IN (0, 1)),
  is_locked INTEGER NOT NULL DEFAULT 0 CHECK(is_locked IN (0, 1)),
  permissions_json TEXT NOT NULL CHECK(length(permissions_json) BETWEEN 2 AND 8000 AND json_valid(permissions_json)),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'ARCHIVED')),
  created_by_subject TEXT NOT NULL CHECK(length(trim(created_by_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  CHECK(is_locked = 0 OR (is_system = 1 AND status = 'ACTIVE'))
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_roles_status
  ON platform_roles(status, is_system DESC, role_code ASC);
-- next statement
INSERT OR IGNORE INTO platform_roles(
  role_code, label, description, is_system, is_locked, permissions_json, status, created_by_subject, created_at_ms, updated_at_ms
) VALUES
  (
    'SUPER_ADMIN',
    'Super Admin',
    'Full platform authority including Team/Roles, Shop Purge, and TOTP Emergency Support Override.',
    1,
    1,
    '["*"]',
    'ACTIVE',
    'system-seed',
    1735084800000,
    1735084800000
  ),
  (
    'OPS_ADMIN',
    'Operations Admin',
    'Day-to-day signups, subscriptions, shop & demo account controls, CRM, and operations.',
    1,
    0,
    '["saas.read","shops.read","shops.control","demo.control","signups.manage","subscriptions.manage","ops.read","ops.manage","tickets.read","tickets.manage","services.read","services.manage","kb.read","kb.manage","announcements.manage","data_requests.manage","sms.read","sms_senders.manage","support.read","support.request","support.erp.read","catalog.read","crm.read","crm.manage","reports.read","audit.read","settings.read"]',
    'ACTIVE',
    'system-seed',
    1735084800000,
    1735084800000
  ),
  (
    'BILLING_ADMIN',
    'Billing Admin',
    'Plans, catalog, invoices, manual payment verification, refunds, and SMS credit ledger.',
    1,
    0,
    '["saas.read","shops.read","subscriptions.manage","billing.read","catalog.read","catalog.manage","invoices.manage","payments.verify","refunds.manage","sms.read","sms.ledger","crm.read","reports.read","audit.read"]',
    'ACTIVE',
    'system-seed',
    1735084800000,
    1735084800000
  ),
  (
    'SUPPORT_AGENT',
    'Support Agent',
    'Tickets, services, knowledge base, CRM follow-ups, and owner-consented read-only support.',
    1,
    0,
    '["saas.read","shops.read","ops.read","tickets.read","tickets.manage","services.read","services.manage","kb.read","kb.manage","support.read","support.request","support.erp.read","crm.read","crm.manage"]',
    'ACTIVE',
    'system-seed',
    1735084800000,
    1735084800000
  ),
  (
    'READ_ONLY_AUDITOR',
    'Read-Only Auditor',
    'Read-only inspection across shops, billing, CRM, support logs, reports, and audit trail.',
    1,
    0,
    '["saas.read","shops.read","billing.read","catalog.read","sms.read","support.read","ops.read","tickets.read","services.read","kb.read","crm.read","reports.read","audit.read","settings.read"]',
    'ACTIVE',
    'system-seed',
    1735084800000,
    1735084800000
  );
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_roles_no_delete
BEFORE DELETE ON platform_roles
BEGIN
  SELECT RAISE(ABORT, 'platform_roles rows cannot be deleted; archive custom roles instead');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_roles_protect_locked
BEFORE UPDATE ON platform_roles
WHEN OLD.is_locked = 1
BEGIN
  SELECT RAISE(ABORT, 'locked system role SUPER_ADMIN cannot be modified or archived');
END;
-- next statement

-- 2. Rebuild platform_staff_assignments to reference platform_roles(role_code)
-- Replaces the static 5-role CHECK constraint while preserving all rows and LAST_SUPER_ADMIN_PROTECTED triggers.
PRAGMA foreign_keys = OFF;
-- next statement
PRAGMA defer_foreign_keys = ON;
-- next statement
DROP TRIGGER IF EXISTS trg_platform_staff_protect_last_superadmin;
-- next statement
DROP TRIGGER IF EXISTS trg_platform_admin_auth_protect_last_superadmin;
-- next statement
DROP TABLE IF EXISTS platform_staff_assignments_v23;
-- next statement
CREATE TABLE platform_staff_assignments_v23 (
  assignment_id TEXT PRIMARY KEY CHECK(length(assignment_id) = 36),
  staff_id TEXT NOT NULL REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  role_code TEXT NOT NULL REFERENCES platform_roles(role_code) ON DELETE RESTRICT,
  scope_type TEXT NOT NULL DEFAULT 'ALL' CHECK(scope_type IN ('ALL')),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'REVOKED')),
  assigned_by_subject TEXT NOT NULL CHECK(length(trim(assigned_by_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  CHECK(
    (status = 'ACTIVE' AND revoked_at_ms IS NULL)
    OR (status = 'REVOKED' AND revoked_at_ms IS NOT NULL)
  )
) STRICT;
-- next statement
INSERT INTO platform_staff_assignments_v23(
  assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject, created_at_ms, revoked_at_ms, updated_at_ms
)
SELECT
  assignment_id, staff_id, role_code, scope_type, status, assigned_by_subject, created_at_ms, revoked_at_ms, updated_at_ms
FROM platform_staff_assignments;
-- next statement
DROP TABLE platform_staff_assignments;
-- next statement
ALTER TABLE platform_staff_assignments_v23 RENAME TO platform_staff_assignments;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_staff_one_active_role
  ON platform_staff_assignments(staff_id)
  WHERE status = 'ACTIVE';
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_staff_assignments_role_status
  ON platform_staff_assignments(role_code, status);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_assignments_no_delete
BEFORE DELETE ON platform_staff_assignments
BEGIN
  SELECT RAISE(ABORT, 'platform_staff_assignments rows cannot be deleted; revoke status instead');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_protect_last_superadmin
BEFORE UPDATE ON platform_staff
WHEN OLD.status = 'ACTIVE' AND (NEW.status <> 'ACTIVE' OR NEW.factor_version > OLD.factor_version)
  AND EXISTS(
    SELECT 1 FROM platform_staff_assignments a
    WHERE a.staff_id = OLD.staff_id AND a.role_code = 'SUPER_ADMIN' AND a.status = 'ACTIVE'
  )
  AND (
    (SELECT COUNT(*) FROM platform_admin_auth WHERE singleton = 1 AND enabled = 1)
    + (
      SELECT COUNT(DISTINCT s.staff_id)
      FROM platform_staff s
      JOIN platform_staff_assignments a ON a.staff_id = s.staff_id
      WHERE s.status = 'ACTIVE'
        AND s.totp_enrolled_at_ms IS NOT NULL
        AND s.staff_id <> OLD.staff_id
        AND a.role_code = 'SUPER_ADMIN'
        AND a.status = 'ACTIVE'
    )
  ) < 1
BEGIN
  SELECT RAISE(ABORT, 'LAST_SUPER_ADMIN_PROTECTED');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_assignments_protect_last_superadmin
BEFORE UPDATE ON platform_staff_assignments
WHEN OLD.role_code = 'SUPER_ADMIN' AND OLD.status = 'ACTIVE'
  AND (NEW.status <> 'ACTIVE' OR NEW.role_code <> 'SUPER_ADMIN' OR NEW.staff_id <> OLD.staff_id)
  AND EXISTS(
    SELECT 1 FROM platform_staff s
    WHERE s.staff_id = OLD.staff_id AND s.status = 'ACTIVE' AND s.totp_enrolled_at_ms IS NOT NULL
  )
  AND (
    (SELECT COUNT(*) FROM platform_admin_auth WHERE singleton = 1 AND enabled = 1)
    + (
      SELECT COUNT(DISTINCT s.staff_id)
      FROM platform_staff s
      JOIN platform_staff_assignments a ON a.staff_id = s.staff_id
      WHERE s.status = 'ACTIVE'
        AND s.totp_enrolled_at_ms IS NOT NULL
        AND a.role_code = 'SUPER_ADMIN'
        AND a.status = 'ACTIVE'
        AND a.assignment_id <> OLD.assignment_id
    )
  ) < 1
BEGIN
  SELECT RAISE(ABORT, 'LAST_SUPER_ADMIN_PROTECTED');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_admin_auth_protect_last_superadmin
BEFORE UPDATE ON platform_admin_auth
WHEN OLD.enabled = 1 AND NEW.enabled = 0
  AND NOT EXISTS(
    SELECT 1
    FROM platform_staff s
    JOIN platform_staff_assignments a ON a.staff_id = s.staff_id
    WHERE s.status = 'ACTIVE'
      AND s.totp_enrolled_at_ms IS NOT NULL
      AND a.role_code = 'SUPER_ADMIN'
      AND a.status = 'ACTIVE'
  )
BEGIN
  SELECT RAISE(ABORT, 'LAST_SUPER_ADMIN_PROTECTED');
END;
-- next statement
PRAGMA defer_foreign_keys = OFF;
-- next statement
PRAGMA foreign_keys = ON;
-- next statement

-- 3. Unified Trial & Paid Shop Account Access Controls (final sentinel table for CONTROL_D1_MIGRATIONS)
CREATE TABLE IF NOT EXISTS saas_shop_account_controls (
  shop_id TEXT PRIMARY KEY
    REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT
    CHECK(length(shop_id) = 36),
  signin_blocked INTEGER NOT NULL DEFAULT 0 CHECK(signin_blocked IN (0, 1)),
  signin_block_reason TEXT NOT NULL DEFAULT '' CHECK(length(signin_block_reason) <= 300),
  signin_blocked_at_ms INTEGER CHECK(signin_blocked_at_ms IS NULL OR signin_blocked_at_ms > 0),
  signin_blocked_by TEXT CHECK(signin_blocked_by IS NULL OR length(trim(signin_blocked_by)) BETWEEN 1 AND 255),
  suspended INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0, 1)),
  suspend_reason TEXT NOT NULL DEFAULT '' CHECK(length(suspend_reason) <= 300),
  suspended_at_ms INTEGER CHECK(suspended_at_ms IS NULL OR suspended_at_ms > 0),
  suspended_by TEXT CHECK(suspended_by IS NULL OR length(trim(suspended_by)) BETWEEN 1 AND 255),
  prior_subscription_status TEXT CHECK(
    prior_subscription_status IS NULL
    OR prior_subscription_status IN ('TRIAL', 'ACTIVE', 'GRACE', 'PAST_DUE', 'EXPIRED', 'SUSPENDED', 'CANCELLED')
  ),
  sessions_revoked_before_ms INTEGER NOT NULL DEFAULT 0 CHECK(sessions_revoked_before_ms >= 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_shop_account_controls_flags
  ON saas_shop_account_controls(signin_blocked, suspended, updated_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_shop_account_controls_no_delete
BEFORE DELETE ON saas_shop_account_controls
BEGIN
  SELECT RAISE(ABORT, 'shop account control audit rows cannot be deleted');
END;
