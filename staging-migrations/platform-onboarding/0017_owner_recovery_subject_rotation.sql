-- M03/M04 Phase 7: Owner Recovery Subject Rotation & Superseded-Subject Ejection.
-- Keeps `platform_first_shop_owners` (0004) strictly immutable while letting Super
-- Admin Gmail recovery eject a superseded Google `sub` and atomically bind the
-- verified replacement Gmail's `(issuer, subject)` on first post-recovery sign-in.
-- Additive Control D1 migration; idempotent on re-apply.
CREATE TABLE IF NOT EXISTS platform_owner_recovery_overrides (
  shop_id TEXT PRIMARY KEY NOT NULL REFERENCES platform_shop_bindings(shop_id) ON DELETE RESTRICT,
  recovery_event_id TEXT NOT NULL REFERENCES platform_owner_recovery_events(event_id) ON DELETE RESTRICT,
  approved_email TEXT NOT NULL
    CHECK(length(approved_email) BETWEEN 11 AND 74 AND approved_email = lower(approved_email) AND approved_email LIKE '%@gmail.com'),
  issuer TEXT CHECK(issuer IS NULL OR issuer = 'https://accounts.google.com'),
  subject TEXT CHECK(subject IS NULL OR length(trim(subject)) BETWEEN 1 AND 255),
  security_epoch INTEGER NOT NULL CHECK(security_epoch >= 1),
  status TEXT NOT NULL CHECK(status IN ('PENDING_REENROLL', 'ACTIVE')),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  CHECK(
    (status = 'PENDING_REENROLL' AND issuer IS NULL AND subject IS NULL) OR
    (status = 'ACTIVE' AND issuer = 'https://accounts.google.com' AND subject IS NOT NULL AND length(trim(subject)) BETWEEN 1 AND 255)
  )
) STRICT;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_owner_recovery_overrides_active_subject
  ON platform_owner_recovery_overrides(issuer, subject)
  WHERE status = 'ACTIVE' AND issuer IS NOT NULL AND subject IS NOT NULL;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_owner_recovery_overrides_pending_email
  ON platform_owner_recovery_overrides(approved_email, status)
  WHERE status = 'PENDING_REENROLL';
