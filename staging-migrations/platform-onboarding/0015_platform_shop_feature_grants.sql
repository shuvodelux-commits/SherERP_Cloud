-- M03/M09 Phase 6: SaaS Control Center Per-Shop Feature Entitlements &
-- Premium Invoice Unlock Permission Grants (`invoices.premium`).
-- Additive Control D1 migration; idempotent on re-apply.

CREATE TABLE IF NOT EXISTS platform_shop_feature_grants (
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(feature_key IN ('invoices.premium')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  grant_type TEXT NOT NULL DEFAULT 'GRANT' CHECK(grant_type IN ('GRANT', 'TRIAL', 'PLAN')),
  expires_at_ms INTEGER CHECK(expires_at_ms IS NULL OR expires_at_ms > 0),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 250),
  granted_by TEXT NOT NULL CHECK(length(trim(granted_by)) BETWEEN 1 AND 255),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  PRIMARY KEY (shop_id, feature_key)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_shop_feature_grants_feature
  ON platform_shop_feature_grants(feature_key, enabled, expires_at_ms);
-- next statement
CREATE TABLE IF NOT EXISTS platform_shop_feature_grant_events (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(feature_key IN ('invoices.premium')),
  action TEXT NOT NULL CHECK(action IN ('GRANT', 'REVOKE')),
  grant_type TEXT NOT NULL DEFAULT 'GRANT' CHECK(grant_type IN ('GRANT', 'TRIAL', 'PLAN')),
  expires_at_ms INTEGER CHECK(expires_at_ms IS NULL OR expires_at_ms > 0),
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 255),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 250),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_shop_feature_grant_events_shop
  ON platform_shop_feature_grant_events(shop_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_feature_grant_events_no_update
BEFORE UPDATE ON platform_shop_feature_grant_events
BEGIN
  SELECT RAISE(ABORT, 'shop feature grant audit is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_feature_grant_events_no_delete
BEFORE DELETE ON platform_shop_feature_grant_events
BEGIN
  SELECT RAISE(ABORT, 'shop feature grant audit is immutable');
END;
