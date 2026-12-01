-- M04/M03 Issue #867: Business-scoped Shop staff sessions, login throttling,
-- and single-use 15-minute staff activation tickets.
-- Additive Shop D1 migration extending 0021_owner_staff_and_vendors.sql;
-- idempotent on re-apply and never stores raw bearer tokens or passwords.
CREATE TABLE IF NOT EXISTS owner_staff_sessions (
  token_hash TEXT PRIMARY KEY
    CHECK(length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  shop_id TEXT NOT NULL CHECK(length(shop_id) = 36),
  user_id TEXT NOT NULL REFERENCES owner_staff_users(user_id) ON DELETE RESTRICT,
  user_auth_version INTEGER NOT NULL CHECK(user_auth_version >= 1),
  role_name TEXT NOT NULL CHECK(length(trim(role_name)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  last_activity_at_ms INTEGER NOT NULL CHECK(last_activity_at_ms >= created_at_ms),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > created_at_ms),
  revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms >= created_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_staff_sessions_user
  ON owner_staff_sessions(user_id, revoked_at_ms);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_staff_sessions_shop_expires
  ON owner_staff_sessions(shop_id, expires_at_ms);
-- next statement
CREATE TABLE IF NOT EXISTS owner_staff_login_attempts (
  login_hash TEXT PRIMARY KEY
    CHECK(length(login_hash) = 64 AND login_hash NOT GLOB '*[^0-9a-f]*'),
  failure_count INTEGER NOT NULL CHECK(failure_count BETWEEN 1 AND 5),
  locked_until_ms INTEGER NOT NULL DEFAULT 0 CHECK(locked_until_ms >= 0),
  reset_at_ms INTEGER NOT NULL CHECK(reset_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_staff_activation_tickets (
  token_hash TEXT PRIMARY KEY
    CHECK(length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  shop_id TEXT NOT NULL CHECK(length(shop_id) = 36),
  user_id TEXT NOT NULL UNIQUE REFERENCES owner_staff_users(user_id) ON DELETE RESTRICT,
  issuer_subject TEXT NOT NULL CHECK(length(trim(issuer_subject)) BETWEEN 1 AND 255),
  target_auth_version INTEGER NOT NULL CHECK(target_auth_version >= 1),
  role_name TEXT NOT NULL CHECK(length(trim(role_name)) > 0 AND lower(trim(role_name)) <> 'administrator'),
  issued_at_ms INTEGER NOT NULL CHECK(issued_at_ms > 0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > issued_at_ms AND expires_at_ms - issued_at_ms <= 900000),
  consumed_at_ms INTEGER CHECK(consumed_at_ms IS NULL OR consumed_at_ms >= issued_at_ms),
  consumed_nonce TEXT UNIQUE
    CHECK(consumed_nonce IS NULL OR (length(consumed_nonce) = 64 AND consumed_nonce NOT GLOB '*[^0-9a-f]*')),
  CHECK((consumed_at_ms IS NULL) = (consumed_nonce IS NULL))
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_staff_activation_shop_expiry
  ON owner_staff_activation_tickets(shop_id, expires_at_ms);
