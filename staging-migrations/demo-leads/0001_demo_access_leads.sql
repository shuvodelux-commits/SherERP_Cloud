-- Isolated Demo Access Leads & OTP Challenge schema (hisabiq-demo-leads D1).
-- Strictly isolated from production Control & Shop D1 databases.
-- Enforces permanent 1-category-per-Gmail / per-BD-mobile lock, 60s OTP cooldown,
-- and 5-OTP per 24h cap for the gated HisabIQ interactive demo Worker.

CREATE TABLE IF NOT EXISTS demo_access_leads (
  canonical_gmail TEXT PRIMARY KEY CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
  gmail TEXT NOT NULL CHECK(length(gmail) BETWEEN 11 AND 128),
  mobile_key TEXT NOT NULL UNIQUE CHECK(length(mobile_key) = 11),
  locked_category TEXT NOT NULL CHECK(locked_category IN ('hardware','pharmacy','fabric','tiles','electronics','grocery')),
  shop_name TEXT NOT NULL CHECK(length(shop_name) BETWEEN 2 AND 120),
  owner_name TEXT NOT NULL DEFAULT '' CHECK(length(owner_name) <= 80),
  verified_at_ms INTEGER NOT NULL CHECK(verified_at_ms > 0),
  last_visit_ms INTEGER NOT NULL CHECK(last_visit_ms > 0),
  visit_count INTEGER NOT NULL DEFAULT 1 CHECK(visit_count >= 1)
) STRICT;

CREATE TABLE IF NOT EXISTS demo_otp_challenges (
  challenge_id TEXT PRIMARY KEY CHECK(length(challenge_id) BETWEEN 16 AND 64),
  canonical_gmail TEXT NOT NULL CHECK(length(canonical_gmail) BETWEEN 11 AND 128),
  mobile_key TEXT NOT NULL CHECK(length(mobile_key) = 11),
  category TEXT NOT NULL CHECK(category IN ('hardware','pharmacy','fabric','tiles','electronics','grocery')),
  code_hash TEXT NOT NULL CHECK(length(code_hash) = 64),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  issued_at_ms INTEGER NOT NULL CHECK(issued_at_ms > 0),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > issued_at_ms),
  consumed_at_ms INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS idx_demo_otp_gmail_time
  ON demo_otp_challenges(canonical_gmail, issued_at_ms DESC);
