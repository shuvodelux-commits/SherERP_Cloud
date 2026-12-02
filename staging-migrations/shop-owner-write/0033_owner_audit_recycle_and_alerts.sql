-- M03/M09 0033: Unified Immutable Business Audit Ledger & Operational Alert Dismissals.
-- Additive, idempotent Shop D1 migration.
CREATE TABLE IF NOT EXISTS owner_audit_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  event_id TEXT NOT NULL UNIQUE CHECK(length(event_id) BETWEEN 8 AND 36),
  source_module TEXT NOT NULL CHECK(length(trim(source_module)) BETWEEN 1 AND 64),
  action TEXT NOT NULL CHECK(length(trim(action)) BETWEEN 1 AND 64),
  reference_id TEXT NOT NULL DEFAULT '' CHECK(length(reference_id) <= 64),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  summary_text TEXT NOT NULL CHECK(length(trim(summary_text)) BETWEEN 1 AND 300),
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_audit_events_module_time
  ON owner_audit_events(source_module, created_at_ms DESC, sequence DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_audit_events_no_update
BEFORE UPDATE ON owner_audit_events
BEGIN
  SELECT RAISE(ABORT,'Owner audit event is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_audit_events_no_delete
BEFORE DELETE ON owner_audit_events
BEGIN
  SELECT RAISE(ABORT,'Owner audit event is immutable');
END;
-- next statement
CREATE TABLE IF NOT EXISTS owner_alert_dismissals (
  alert_key TEXT PRIMARY KEY CHECK(length(trim(alert_key)) BETWEEN 3 AND 160),
  dismissed_by TEXT NOT NULL CHECK(length(trim(dismissed_by)) > 0),
  dismissed_at_ms INTEGER NOT NULL CHECK(dismissed_at_ms > 0),
  snooze_until_ms INTEGER NOT NULL DEFAULT 0 CHECK(snooze_until_ms >= 0)
) STRICT;
