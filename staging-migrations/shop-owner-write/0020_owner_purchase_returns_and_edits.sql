-- M07 Owner Purchase Returns, Batch Sales Returns & Transaction Edit Audit Log.
-- Additive Shop D1 migration; exact integer paisa accounting.
CREATE TABLE owner_purchase_returns (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  return_id TEXT NOT NULL UNIQUE CHECK(length(return_id) BETWEEN 8 AND 32),
  purchase_sequence INTEGER NOT NULL CHECK(purchase_sequence >= 1),
  supplier_id TEXT NOT NULL CHECK(length(trim(supplier_id)) > 0),
  return_date TEXT NOT NULL CHECK(length(return_date) = 10),
  refund_method TEXT NOT NULL DEFAULT 'Supplier Credit' CHECK(refund_method IN ('Supplier Credit','Cash','Bank')),
  total_paisa INTEGER NOT NULL CHECK(total_paisa > 0),
  items_json TEXT NOT NULL CHECK(json_valid(items_json)),
  reason_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_return_batches (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  batch_id TEXT NOT NULL UNIQUE CHECK(length(batch_id) BETWEEN 8 AND 32),
  invoice_id TEXT NOT NULL CHECK(length(trim(invoice_id)) > 0),
  return_date TEXT NOT NULL CHECK(length(return_date) = 10),
  refund_method TEXT NOT NULL DEFAULT 'Cash' CHECK(refund_method IN ('Cash','Store Credit','Bank')),
  total_paisa INTEGER NOT NULL CHECK(total_paisa > 0),
  items_json TEXT NOT NULL CHECK(json_valid(items_json)),
  reason_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_transaction_edit_log (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  log_id TEXT NOT NULL UNIQUE CHECK(length(log_id) BETWEEN 8 AND 36),
  entity_type TEXT NOT NULL CHECK(entity_type IN ('Purchase','Sale','SalesReturn')),
  entity_id TEXT NOT NULL CHECK(length(trim(entity_id)) > 0),
  action TEXT NOT NULL CHECK(action IN ('UPDATED','DELETED')),
  reason_text TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
