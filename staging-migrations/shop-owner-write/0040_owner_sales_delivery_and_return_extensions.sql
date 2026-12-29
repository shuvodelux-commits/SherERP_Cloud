-- M06/M07 0040: Local Delivery & Pre-Print Invoice Snapshots, Return Line/Batch Extensions,
-- Pending Vendor Replacements, Return Delete Stock Shortfalls, and Store Credit Operations.
-- Strictly additive & idempotent on re-apply; preserves all immutable V1/V2 tables & triggers.

CREATE TABLE IF NOT EXISTS owner_v2_sale_delivery_info (
  invoice_id TEXT PRIMARY KEY CHECK(length(invoice_id) BETWEEN 4 AND 48),
  sale_sequence INTEGER NOT NULL DEFAULT 0 CHECK(sale_sequence >= 0),
  delivery_man_payee_id TEXT NOT NULL DEFAULT '' CHECK(length(delivery_man_payee_id) <= 48),
  delivery_man_name TEXT NOT NULL DEFAULT '' CHECK(length(delivery_man_name) <= 180),
  delivery_man_phone TEXT NOT NULL DEFAULT '' CHECK(length(delivery_man_phone) <= 60),
  delivery_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(delivery_cost_paisa >= 0),
  delivery_cost_mode TEXT NOT NULL DEFAULT 'customer_direct'
    CHECK(delivery_cost_mode IN ('shop_owner','customer_add','customer_direct')),
  delivery_expense_id TEXT NOT NULL DEFAULT '' CHECK(length(delivery_expense_id) <= 48),
  courier_name TEXT NOT NULL DEFAULT '' CHECK(length(courier_name) <= 180),
  booking_memo_no TEXT NOT NULL DEFAULT '' CHECK(length(booking_memo_no) <= 120),
  delivery_address TEXT NOT NULL DEFAULT '' CHECK(length(delivery_address) <= 300),
  invoice_note TEXT NOT NULL DEFAULT '' CHECK(length(invoice_note) <= 500),
  last_operation_id TEXT NOT NULL DEFAULT '' CHECK(length(last_operation_id) <= 64),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sale_delivery_payee
  ON owner_v2_sale_delivery_info(delivery_man_payee_id) WHERE delivery_man_payee_id <> '';
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sale_delivery_expense
  ON owner_v2_sale_delivery_info(delivery_expense_id) WHERE delivery_expense_id <> '';
-- next statement
CREATE TABLE IF NOT EXISTS owner_return_batch_extensions (
  batch_id TEXT PRIMARY KEY CHECK(length(batch_id) BETWEEN 8 AND 32),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  last_edit_operation_id TEXT NOT NULL DEFAULT '' CHECK(length(last_edit_operation_id) <= 64),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  customer_id TEXT NOT NULL DEFAULT '' CHECK(length(customer_id) <= 48),
  bank_account_id TEXT NOT NULL DEFAULT '' CHECK(length(bank_account_id) <= 48),
  settlement_mode TEXT NOT NULL DEFAULT 'standard'
    CHECK(settlement_mode IN ('standard','due_first')),
  due_reduced_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_reduced_paisa >= 0),
  excess_refund_paisa INTEGER NOT NULL DEFAULT 0 CHECK(excess_refund_paisa >= 0),
  delivery_deduction_paisa INTEGER NOT NULL DEFAULT 0 CHECK(delivery_deduction_paisa >= 0),
  skip_delivery_deduction INTEGER NOT NULL DEFAULT 0 CHECK(skip_delivery_deduction IN (0, 1)),
  is_full_return INTEGER NOT NULL DEFAULT 0 CHECK(is_full_return IN (0, 1)),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_return_line_extensions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  batch_id TEXT NOT NULL CHECK(length(batch_id) BETWEEN 8 AND 32),
  line_index INTEGER NOT NULL CHECK(line_index >= 0),
  invoice_id TEXT NOT NULL CHECK(length(invoice_id) BETWEEN 4 AND 48),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  bundle_component_id TEXT NOT NULL DEFAULT '' CHECK(length(bundle_component_id) <= 48),
  restock_flag INTEGER NOT NULL DEFAULT 1 CHECK(restock_flag IN (0, 1)),
  vendor_id TEXT NOT NULL DEFAULT '' CHECK(length(vendor_id) <= 48),
  vendor_return_mode TEXT NOT NULL DEFAULT 'own_shop'
    CHECK(vendor_return_mode IN ('own_shop','vendor_due_reduce','vendor_receivable','vendor_replacement_due','damaged')),
  delivery_deduction_paisa INTEGER NOT NULL DEFAULT 0 CHECK(delivery_deduction_paisa >= 0),
  override_price_paisa INTEGER CHECK(override_price_paisa IS NULL OR override_price_paisa >= 0),
  returned_serials_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(returned_serials_json)),
  tile_return_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(tile_return_json)),
  unit_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_paisa >= 0),
  qty_micro INTEGER NOT NULL DEFAULT 0 CHECK(qty_micro >= 0),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_return_line_ext_batch
  ON owner_return_line_extensions(batch_id, status, line_index);
-- next statement
CREATE TABLE IF NOT EXISTS owner_vendor_replacements (
  replacement_id TEXT PRIMARY KEY CHECK(length(replacement_id) BETWEEN 8 AND 48),
  vendor_id TEXT NOT NULL CHECK(length(trim(vendor_id)) > 0),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  return_id TEXT NOT NULL CHECK(length(trim(return_id)) > 0),
  qty_micro INTEGER NOT NULL CHECK(qty_micro > 0),
  unit_cost_paisa INTEGER NOT NULL CHECK(unit_cost_paisa >= 0),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','COLLECTED','VOIDED')),
  collected_lot_sequence INTEGER NOT NULL DEFAULT 0 CHECK(collected_lot_sequence >= 0),
  collected_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(collected_at_ms >= 0),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 300),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_vendor_replacements_vendor_status
  ON owner_vendor_replacements(vendor_id, status, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_vendor_replacements_return
  ON owner_vendor_replacements(return_id, status);
-- next statement
CREATE TABLE IF NOT EXISTS owner_return_stock_shortfalls (
  shortfall_id TEXT PRIMARY KEY CHECK(length(shortfall_id) BETWEEN 8 AND 48),
  return_id TEXT NOT NULL CHECK(length(trim(return_id)) > 0),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  shortfall_micro INTEGER NOT NULL CHECK(shortfall_micro > 0),
  unit_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_paisa >= 0),
  status TEXT NOT NULL DEFAULT 'OVERSOLD' CHECK(status IN ('OVERSOLD','RESOLVED')),
  reason_text TEXT NOT NULL DEFAULT '' CHECK(length(reason_text) <= 300),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_return_shortfalls_prod_status
  ON owner_return_stock_shortfalls(product_id, status);
-- next statement
CREATE TABLE IF NOT EXISTS owner_store_credit_operations (
  operation_id TEXT PRIMARY KEY CHECK(length(operation_id) BETWEEN 8 AND 64),
  op_kind TEXT NOT NULL CHECK(op_kind IN ('APPLY_INVOICE','REFUND','VOID_REFUND','COLLECT_VENDOR_REPLACEMENT','DELIVERY_NOTE')),
  reference_id TEXT NOT NULL CHECK(length(trim(reference_id)) > 0),
  customer_id TEXT NOT NULL DEFAULT '',
  invoice_id TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(amount_paisa >= 0),
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json)),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
