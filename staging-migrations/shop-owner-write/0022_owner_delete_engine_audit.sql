-- M08 Owner DeleteEngine immutable edit/correction audit trail across all 10 editable entity kinds.
-- Additive Shop D1 migration; append-only audit log.
CREATE TABLE owner_delete_engine_audit (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  audit_id TEXT NOT NULL UNIQUE CHECK(length(audit_id) BETWEEN 8 AND 36),
  entity_kind TEXT NOT NULL CHECK(entity_kind IN (
    'customer-payment','supplier-payment','finance-transaction',
    'vendor-payment','vendor-receipt','vendor-return','vendor-return-received',
    'vendor-issue','vendor-issue-memo','vendor-sourcing'
  )),
  record_id TEXT NOT NULL CHECK(length(trim(record_id)) > 0),
  reason_text TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_delete_engine_audit_kind_rec
ON owner_delete_engine_audit(entity_kind, record_id, sequence DESC);
