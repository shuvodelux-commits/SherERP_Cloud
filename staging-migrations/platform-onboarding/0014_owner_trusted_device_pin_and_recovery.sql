-- M03/M04 Phase 3: Device-Bound Quick Login (Trusted Devices + 6-Digit PIN via
-- 100k native WebCrypto PBKDF2-SHA256) and Immutable Owner Recovery/Freeze Audit.
-- Additive Control D1 migration; idempotent on re-apply.
CREATE TABLE IF NOT EXISTS platform_shop_trusted_devices (
  device_id TEXT PRIMARY KEY CHECK(length(device_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  owner_subject TEXT NOT NULL CHECK(length(trim(owner_subject)) BETWEEN 1 AND 255),
  device_label TEXT NOT NULL CHECK(length(trim(device_label)) BETWEEN 1 AND 120),
  device_token_hash TEXT NOT NULL UNIQUE
    CHECK(length(device_token_hash) = 64 AND device_token_hash NOT GLOB '*[^0-9a-f]*'),
  security_epoch INTEGER NOT NULL DEFAULT 1 CHECK(security_epoch >= 1),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Revoked')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  last_seen_at_ms INTEGER NOT NULL CHECK(last_seen_at_ms >= created_at_ms),
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms > created_at_ms),
  revoked_at_ms INTEGER CHECK(revoked_at_ms IS NULL OR revoked_at_ms >= created_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_trusted_devices_shop_status
  ON platform_shop_trusted_devices(shop_id, status, expires_at_ms);
-- next statement
CREATE TABLE IF NOT EXISTS platform_owner_quick_pins (
  shop_id TEXT PRIMARY KEY REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  mobile_key TEXT NOT NULL
    CHECK(length(mobile_key) = 11 AND substr(mobile_key, 1, 2) = '01'
      AND substr(mobile_key, 3, 1) BETWEEN '3' AND '9'
      AND mobile_key NOT GLOB '*[^0-9]*'),
  pin_hash TEXT NOT NULL CHECK(length(pin_hash) BETWEEN 80 AND 200),
  security_epoch INTEGER NOT NULL DEFAULT 1 CHECK(security_epoch >= 1),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK(failed_attempts BETWEEN 0 AND 5),
  locked_until_ms INTEGER NOT NULL DEFAULT 0 CHECK(locked_until_ms >= 0),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Revoked')),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_owner_quick_pins_mobile
  ON platform_owner_quick_pins(mobile_key, status);
-- next statement
CREATE TABLE IF NOT EXISTS platform_owner_recovery_events (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK(action IN (
    'FREEZE_SHOP', 'UNFREEZE_SHOP', 'RECOVER_OWNER_GMAIL', 'REVOKE_ALL_DEVICES'
  )),
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 255),
  previous_gmail TEXT NOT NULL DEFAULT '' CHECK(length(previous_gmail) <= 74),
  new_gmail TEXT NOT NULL DEFAULT '' CHECK(length(new_gmail) <= 74),
  new_security_epoch INTEGER NOT NULL CHECK(new_security_epoch >= 1),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 250),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_owner_recovery_events_shop
  ON platform_owner_recovery_events(shop_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_owner_recovery_events_no_update
BEFORE UPDATE ON platform_owner_recovery_events
BEGIN
  SELECT RAISE(ABORT, 'owner recovery audit is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_owner_recovery_events_no_delete
BEFORE DELETE ON platform_owner_recovery_events
BEGIN
  SELECT RAISE(ABORT, 'owner recovery audit is immutable');
END;
