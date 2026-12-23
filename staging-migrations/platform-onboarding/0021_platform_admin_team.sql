-- M14-W7: Multi-Staff Admin Auth (Team & Roles) on Real Control D1 (Issue #1182)
-- Tables:
--   1. platform_staff (encrypted per-staff TOTP, monotonic factor_version, zero SQL DELETE)
--   2. platform_staff_assignments (KISS 5-role RBAC + SQL last-Super-Admin triggers)
--   3. platform_staff_invitations (single-use hashed enrollment invites + pending encrypted TOTP)
--   4. platform_staff_sessions (individual opaque hashed sessions + monotonic otp_step)
--   5. platform_staff_login_attempts (bounded throttling; final sentinel table for CONTROL_D1_MIGRATIONS)
-- Numbered Control D1 migration; STRICT tables, PRAGMA foreign_keys = ON safe, 100% idempotent.

-- 1. Platform Staff Directory & Encrypted Per-Staff TOTP Factor
CREATE TABLE IF NOT EXISTS platform_staff (
  staff_id TEXT PRIMARY KEY CHECK(length(staff_id) = 36),
  email TEXT NOT NULL UNIQUE
    CHECK(length(email) BETWEEN 5 AND 254 AND email = lower(email) AND instr(email, '@') > 1),
  display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 2 AND 120),
  google_issuer TEXT CHECK(google_issuer IS NULL OR length(trim(google_issuer)) BETWEEN 1 AND 255),
  google_subject TEXT CHECK(google_subject IS NULL OR length(trim(google_subject)) BETWEEN 1 AND 255),
  status TEXT NOT NULL DEFAULT 'INVITED'
    CHECK(status IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED')),
  totp_ciphertext TEXT CHECK(totp_ciphertext IS NULL OR length(totp_ciphertext) BETWEEN 16 AND 512),
  totp_iv TEXT CHECK(totp_iv IS NULL OR length(totp_iv) BETWEEN 12 AND 64),
  totp_kek_version INTEGER CHECK(totp_kek_version IS NULL OR totp_kek_version >= 1),
  totp_enrolled_at_ms INTEGER CHECK(totp_enrolled_at_ms IS NULL OR totp_enrolled_at_ms > 0),
  factor_version INTEGER NOT NULL DEFAULT 1 CHECK(factor_version >= 1),
  invited_by_subject TEXT NOT NULL CHECK(length(trim(invited_by_subject)) BETWEEN 1 AND 255),
  last_active_at_ms INTEGER CHECK(last_active_at_ms IS NULL OR last_active_at_ms > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  CHECK(
    status <> 'ACTIVE'
    OR (
      google_issuer IS NOT NULL
      AND google_subject IS NOT NULL
      AND totp_ciphertext IS NOT NULL
      AND totp_iv IS NOT NULL
      AND totp_kek_version IS NOT NULL
      AND totp_enrolled_at_ms IS NOT NULL
    )
  )
) STRICT;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_staff_google_identity
  ON platform_staff(google_issuer, google_subject)
  WHERE google_issuer IS NOT NULL AND google_subject IS NOT NULL;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_staff_status_updated
  ON platform_staff(status, updated_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_factor_monotonic
BEFORE UPDATE ON platform_staff
WHEN NEW.factor_version < OLD.factor_version
BEGIN
  SELECT RAISE(ABORT, 'platform_staff factor_version is monotonic');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_no_root_collision_insert
BEFORE INSERT ON platform_staff
WHEN NEW.google_subject IS NOT NULL
  AND EXISTS(
    SELECT 1 FROM platform_first_superadmin f
    WHERE f.issuer = NEW.google_issuer AND f.subject = NEW.google_subject
  )
BEGIN
  SELECT RAISE(ABORT, 'staff identity cannot duplicate founding root superadmin');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_no_root_collision_update
BEFORE UPDATE ON platform_staff
WHEN NEW.google_subject IS NOT NULL
  AND EXISTS(
    SELECT 1 FROM platform_first_superadmin f
    WHERE f.issuer = NEW.google_issuer AND f.subject = NEW.google_subject
  )
BEGIN
  SELECT RAISE(ABORT, 'staff identity cannot duplicate founding root superadmin');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_no_delete
BEFORE DELETE ON platform_staff
BEGIN
  SELECT RAISE(ABORT, 'platform_staff rows cannot be deleted; revoke status instead');
END;
-- next statement

-- 2. Platform Staff Role Assignments (KISS 5-role model; zero SQL DELETE)
CREATE TABLE IF NOT EXISTS platform_staff_assignments (
  assignment_id TEXT PRIMARY KEY CHECK(length(assignment_id) = 36),
  staff_id TEXT NOT NULL REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  role_code TEXT NOT NULL
    CHECK(role_code IN ('SUPER_ADMIN', 'OPS_ADMIN', 'BILLING_ADMIN', 'SUPPORT_AGENT', 'READ_ONLY_AUDITOR')),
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

-- Last-Super-Admin Protection Triggers (across root singleton + enrolled active staff)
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

-- 3. Single-Use Staff Enrollment Invitations (hashed token + encrypted pending TOTP)
CREATE TABLE IF NOT EXISTS platform_staff_invitations (
  invite_hash TEXT PRIMARY KEY
    CHECK(length(invite_hash) = 64 AND invite_hash NOT GLOB '*[^0-9a-f]*'),
  staff_id TEXT NOT NULL REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  purpose TEXT NOT NULL DEFAULT 'INITIAL_ENROLL'
    CHECK(purpose IN ('INITIAL_ENROLL', 'TOTP_RESET')),
  pending_binding_hash TEXT
    CHECK(pending_binding_hash IS NULL OR (length(pending_binding_hash) = 64 AND pending_binding_hash NOT GLOB '*[^0-9a-f]*')),
  pending_google_issuer TEXT CHECK(pending_google_issuer IS NULL OR length(trim(pending_google_issuer)) BETWEEN 1 AND 255),
  pending_google_subject TEXT CHECK(pending_google_subject IS NULL OR length(trim(pending_google_subject)) BETWEEN 1 AND 255),
  pending_totp_ciphertext TEXT CHECK(pending_totp_ciphertext IS NULL OR length(pending_totp_ciphertext) BETWEEN 16 AND 512),
  pending_totp_iv TEXT CHECK(pending_totp_iv IS NULL OR length(pending_totp_iv) BETWEEN 12 AND 64),
  pending_totp_kek_version INTEGER CHECK(pending_totp_kek_version IS NULL OR pending_totp_kek_version >= 1),
  created_by_subject TEXT NOT NULL CHECK(length(trim(created_by_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > created_at_ms),
  consumed_at_ms INTEGER CHECK(consumed_at_ms IS NULL OR consumed_at_ms >= created_at_ms),
  revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms >= created_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_staff_invitations_staff
  ON platform_staff_invitations(staff_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_invitations_no_delete
BEFORE DELETE ON platform_staff_invitations
BEGIN
  SELECT RAISE(ABORT, 'platform_staff_invitations rows cannot be deleted');
END;
-- next statement

-- 4. Individual Platform Staff Sessions (opaque hashed token + monotonic otp_step per staff)
CREATE TABLE IF NOT EXISTS platform_staff_sessions (
  token_hash TEXT PRIMARY KEY
    CHECK(length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  staff_id TEXT NOT NULL REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  binding_hash TEXT NOT NULL
    CHECK(length(binding_hash) = 64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  factor_version INTEGER NOT NULL CHECK(factor_version >= 1),
  otp_step INTEGER NOT NULL CHECK(otp_step > 0),
  issued_at_ms INTEGER NOT NULL CHECK(issued_at_ms > 0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > issued_at_ms),
  revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms >= issued_at_ms)
) STRICT;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_staff_sessions_staff_otp_step
  ON platform_staff_sessions(staff_id, otp_step);
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_staff_sessions_staff_active
  ON platform_staff_sessions(staff_id, expires_at_ms DESC)
  WHERE revoked_at_ms IS NULL;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_sessions_no_delete
BEFORE DELETE ON platform_staff_sessions
BEGIN
  SELECT RAISE(ABORT, 'platform_staff_sessions rows cannot be deleted; set revoked_at_ms instead');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_sessions_no_unrevoke
BEFORE UPDATE ON platform_staff_sessions
WHEN OLD.revoked_at_ms IS NOT NULL AND NEW.revoked_at_ms IS NULL
BEGIN
  SELECT RAISE(ABORT, 'platform_staff_sessions rows cannot be un-revoked');
END;
-- next statement

-- 5. Bounded Staff Login & Enrollment Attempt Throttling (final sentinel table for CONTROL_D1_MIGRATIONS)
CREATE TABLE IF NOT EXISTS platform_staff_login_attempts (
  attempt_id TEXT PRIMARY KEY CHECK(length(attempt_id) = 36),
  staff_id TEXT REFERENCES platform_staff(staff_id) ON DELETE RESTRICT,
  binding_hash TEXT NOT NULL
    CHECK(length(binding_hash) = 64 AND binding_hash NOT GLOB '*[^0-9a-f]*'),
  surface TEXT NOT NULL CHECK(surface IN ('ENROLL', 'LOGIN', 'STEP_UP')),
  attempted_at_ms INTEGER NOT NULL CHECK(attempted_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_staff_login_attempts_window
  ON platform_staff_login_attempts(binding_hash, attempted_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_staff_login_attempts_staff_window
  ON platform_staff_login_attempts(staff_id, attempted_at_ms DESC)
  WHERE staff_id IS NOT NULL;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_platform_staff_login_attempts_no_delete
BEFORE DELETE ON platform_staff_login_attempts
BEGIN
  SELECT RAISE(ABORT, 'platform_staff_login_attempts rows are append-only');
END;
