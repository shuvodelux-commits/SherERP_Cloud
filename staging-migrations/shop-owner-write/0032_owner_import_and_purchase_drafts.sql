-- M03/M05 0032: Bulk Excel/CSV Import Batches & Persistent Purchase Drafts.
-- Additive, idempotent Shop D1 migration.
CREATE TABLE IF NOT EXISTS owner_import_batches (
  batch_id TEXT PRIMARY KEY CHECK(length(batch_id) BETWEEN 8 AND 36),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  import_kind TEXT NOT NULL CHECK(import_kind IN ('products','opening_stock','parties')),
  file_name TEXT NOT NULL DEFAULT '' CHECK(length(file_name) <= 160),
  total_rows INTEGER NOT NULL CHECK(total_rows BETWEEN 0 AND 10000),
  imported_rows INTEGER NOT NULL CHECK(imported_rows BETWEEN 0 AND total_rows),
  skipped_rows INTEGER NOT NULL CHECK(skipped_rows BETWEEN 0 AND total_rows),
  error_rows INTEGER NOT NULL CHECK(error_rows BETWEEN 0 AND total_rows),
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json)),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_import_batches_time
  ON owner_import_batches(created_at_ms DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_purchase_drafts (
  draft_id TEXT PRIMARY KEY CHECK(length(draft_id) BETWEEN 8 AND 36),
  supplier_id TEXT NOT NULL DEFAULT '' CHECK(length(supplier_id) <= 36),
  supplier_name TEXT NOT NULL DEFAULT '' CHECK(length(supplier_name) <= 120),
  purchase_date TEXT NOT NULL DEFAULT '' CHECK(purchase_date = '' OR length(purchase_date) = 10),
  items_json TEXT NOT NULL CHECK(json_valid(items_json)),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa BETWEEN 0 AND 1000000000000),
  paid_paisa INTEGER NOT NULL DEFAULT 0 CHECK(paid_paisa BETWEEN 0 AND 1000000000000),
  payment_method TEXT NOT NULL DEFAULT 'Credit'
    CHECK(payment_method IN ('Credit','Cash','Bank','MFS','Partial')),
  bank_account_id TEXT NOT NULL DEFAULT '' CHECK(length(bank_account_id) <= 36),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 500),
  status TEXT NOT NULL DEFAULT 'Draft'
    CHECK(status IN ('Draft','Converted','Deleted')),
  converted_purchase_ref TEXT NOT NULL DEFAULT '' CHECK(length(converted_purchase_ref) <= 64),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= created_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_purchase_drafts_status_time
  ON owner_purchase_drafts(status, updated_at_ms DESC);
