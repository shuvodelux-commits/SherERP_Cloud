-- M08 Owner DeleteEngine immutable deletion audit log (`owner_delete_log`).
-- Additive Shop D1 migration; idempotent on re-apply. No remote D1 mutation here.
CREATE TABLE IF NOT EXISTS owner_delete_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  delete_id TEXT NOT NULL UNIQUE CHECK(length(delete_id) BETWEEN 8 AND 36),
  module_key TEXT NOT NULL CHECK(length(trim(module_key)) > 0),
  record_id TEXT NOT NULL CHECK(length(trim(record_id)) > 0),
  record_date TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL DEFAULT '',
  reason_text TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(snapshot_json)),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_delete_log_module_time
  ON owner_delete_log(module_key, created_at_ms DESC, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_delete_log_time
  ON owner_delete_log(created_at_ms DESC, sequence DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_delete_log_no_update
BEFORE UPDATE ON owner_delete_log
BEGIN
  SELECT RAISE(ABORT,'OWNER_DELETE_LOG_IMMUTABLE');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_delete_log_no_delete
BEFORE DELETE ON owner_delete_log
BEGIN
  SELECT RAISE(ABORT,'OWNER_DELETE_LOG_IMMUTABLE');
END;
