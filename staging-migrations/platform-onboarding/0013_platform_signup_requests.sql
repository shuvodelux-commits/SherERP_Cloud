-- M03/M04 Phase 1: Public Business Signup Queue, Multi-Channel Owner Identities
-- (Google Gmail now + Bangladesh SMS OTP later), and OTP Challenge storage.
-- Additive Control D1 migration; idempotent on re-apply and strictly guarded.
CREATE TABLE IF NOT EXISTS platform_signup_requests (
  signup_id TEXT PRIMARY KEY CHECK(length(signup_id) = 36),
  gmail TEXT NOT NULL
    CHECK(length(gmail) BETWEEN 11 AND 74 AND gmail = lower(gmail) AND gmail LIKE '%@gmail.com'),
  mobile_key TEXT NOT NULL
    CHECK(length(mobile_key) = 11 AND substr(mobile_key, 1, 2) = '01'
      AND substr(mobile_key, 3, 1) BETWEEN '3' AND '9'
      AND mobile_key NOT GLOB '*[^0-9]*'),
  business_name TEXT NOT NULL CHECK(length(trim(business_name)) BETWEEN 1 AND 120),
  business_category TEXT NOT NULL CHECK(length(trim(business_category)) BETWEEN 1 AND 64),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
  shop_id TEXT UNIQUE CHECK(shop_id IS NULL OR length(shop_id) = 36),
  rejection_reason TEXT NOT NULL DEFAULT '' CHECK(length(rejection_reason) <= 250),
  reviewed_by_subject TEXT CHECK(reviewed_by_subject IS NULL OR length(trim(reviewed_by_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  reviewed_at_ms INTEGER CHECK(reviewed_at_ms IS NULL OR reviewed_at_ms >= created_at_ms),
  CHECK((status = 'PENDING') = (reviewed_at_ms IS NULL)),
  CHECK(status <> 'APPROVED' OR shop_id IS NOT NULL)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_signup_requests_status_time
  ON platform_signup_requests(status, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_signup_requests_gmail
  ON platform_signup_requests(gmail, status);
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_signup_requests_mobile
  ON platform_signup_requests(mobile_key, status);
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_signup_requests_no_delete
BEFORE DELETE ON platform_signup_requests
BEGIN
  SELECT RAISE(ABORT, 'signup request history is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_signup_requests_no_revert
BEFORE UPDATE ON platform_signup_requests
WHEN OLD.status <> 'PENDING'
BEGIN
  SELECT RAISE(ABORT, 'reviewed signup request is immutable');
END;
-- next statement
CREATE TABLE IF NOT EXISTS platform_owner_identities (
  identity_id TEXT PRIMARY KEY CHECK(length(identity_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  identity_type TEXT NOT NULL CHECK(identity_type IN ('google_sub', 'google_gmail', 'bd_mobile_otp')),
  identity_key TEXT NOT NULL CHECK(length(trim(identity_key)) BETWEEN 1 AND 255),
  mobile_key TEXT CHECK(
    mobile_key IS NULL OR (
      length(mobile_key) = 11 AND substr(mobile_key, 1, 2) = '01'
      AND substr(mobile_key, 3, 1) BETWEEN '3' AND '9'
      AND mobile_key NOT GLOB '*[^0-9]*'
    )
  ),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Revoked')),
  security_epoch INTEGER NOT NULL DEFAULT 1 CHECK(security_epoch >= 1),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms >= created_at_ms),
  UNIQUE(identity_type, identity_key, shop_id)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_owner_identities_shop_status
  ON platform_owner_identities(shop_id, status);
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_owner_identities_mobile
  ON platform_owner_identities(mobile_key, status);
-- next statement
CREATE TABLE IF NOT EXISTS platform_otp_challenges (
  challenge_hash TEXT PRIMARY KEY
    CHECK(length(challenge_hash) = 64 AND challenge_hash NOT GLOB '*[^0-9a-f]*'),
  channel TEXT NOT NULL CHECK(channel IN ('sms_bd', 'email')),
  destination_key TEXT NOT NULL CHECK(length(trim(destination_key)) BETWEEN 1 AND 128),
  code_hash TEXT NOT NULL
    CHECK(length(code_hash) = 64 AND code_hash NOT GLOB '*[^0-9a-f]*'),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  issued_at_ms INTEGER NOT NULL CHECK(issued_at_ms > 0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > issued_at_ms AND expires_at_ms - issued_at_ms <= 600000),
  consumed_at_ms INTEGER CHECK(consumed_at_ms IS NULL OR consumed_at_ms >= issued_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_otp_challenges_dest_expiry
  ON platform_otp_challenges(channel, destination_key, expires_at_ms);
