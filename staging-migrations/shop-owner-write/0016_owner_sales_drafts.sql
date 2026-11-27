-- M06 Owner POS Sales Drafts persistence (non-financial unfinished drafts only).
-- Additive Shop D1 migration; no posted sale, stock lot, or Cash Book impact.
CREATE TABLE owner_sales_drafts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  draft_id TEXT NOT NULL UNIQUE CHECK(length(draft_id) BETWEEN 8 AND 32),
  draft_no TEXT NOT NULL UNIQUE CHECK(length(draft_no) BETWEEN 8 AND 32),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  item_count INTEGER NOT NULL DEFAULT 0 CHECK(item_count >= 0),
  grand_total_paisa INTEGER NOT NULL DEFAULT 0 CHECK(grand_total_paisa >= 0),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted','Posted')),
  deleted_reason TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_sales_drafts_status_updated
ON owner_sales_drafts(status, updated_at_ms DESC);
