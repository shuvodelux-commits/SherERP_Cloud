-- M03/M04 Funnel Polish: Optional Demo-to-Trial metadata for public business signups.
-- Additive Control D1 migration; idempotent on re-apply and zero-downtime for existing Control DBs.
CREATE TABLE IF NOT EXISTS platform_signup_funnel_metadata (
  signup_id TEXT PRIMARY KEY
    REFERENCES platform_signup_requests(signup_id) ON DELETE RESTRICT
    CHECK(length(signup_id) = 36),
  trial_days INTEGER CHECK(trial_days IS NULL OR trial_days BETWEEN 1 AND 90),
  source TEXT NOT NULL DEFAULT '' CHECK(length(source) <= 40),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_signup_funnel_source_time
  ON platform_signup_funnel_metadata(source, created_at_ms DESC);
