-- M03/M05/M06/M08 0034: Full Daily Transaction Engine (V2 Multi-Item POS Sales,
-- Full Purchases with Cash/Bank/MFS/Split/Discount/Backdating, and Multi-Method
-- Supplier Payments). Additive Shop D1 migration; idempotent on re-apply.
-- Preserves all legacy MVP 0006/0007/0010/0024 tables and triggers untouched.

CREATE TABLE IF NOT EXISTS owner_v2_sales (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  invoice_id TEXT NOT NULL UNIQUE CHECK(length(invoice_id) BETWEEN 4 AND 48),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  sale_date TEXT NOT NULL CHECK(length(sale_date) = 10),
  customer_id TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL CHECK(length(trim(customer_name)) > 0),
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  subtotal_paisa INTEGER NOT NULL CHECK(subtotal_paisa >= 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa >= 0),
  total_paisa INTEGER NOT NULL CHECK(total_paisa >= 0),
  paid_paisa INTEGER NOT NULL DEFAULT 0 CHECK(paid_paisa >= 0),
  due_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_paisa >= 0),
  cogs_paisa INTEGER NOT NULL DEFAULT 0 CHECK(cogs_paisa >= 0),
  payment_method TEXT NOT NULL DEFAULT 'Cash',
  payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json)),
  notes_text TEXT NOT NULL DEFAULT '',
  backdate_reason TEXT NOT NULL DEFAULT '',
  origin_mode TEXT NOT NULL DEFAULT 'ONLINE' CHECK(origin_mode IN ('ONLINE','OFFLINE')),
  status TEXT NOT NULL DEFAULT 'Posted' CHECK(status IN ('Posted','Voided')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sales_date_status
  ON owner_v2_sales(sale_date DESC, status, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sales_customer
  ON owner_v2_sales(customer_id, sale_date DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_sale_lines (
  sale_sequence INTEGER NOT NULL REFERENCES owner_v2_sales(sequence) ON DELETE CASCADE,
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
  product_id TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL CHECK(length(trim(product_name)) > 0),
  unit_name TEXT NOT NULL DEFAULT 'pcs',
  quantity_micro INTEGER NOT NULL CHECK(quantity_micro > 0),
  unit_price_paisa INTEGER NOT NULL CHECK(unit_price_paisa >= 0),
  unit_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_paisa >= 0),
  line_total_paisa INTEGER NOT NULL CHECK(line_total_paisa >= 0),
  serial_number TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(sale_sequence, line_number)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sale_lines_product
  ON owner_v2_sale_lines(product_id, sale_sequence);
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_purchases (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  purchase_id TEXT NOT NULL UNIQUE CHECK(length(purchase_id) BETWEEN 4 AND 48),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  purchase_date TEXT NOT NULL CHECK(length(purchase_date) = 10),
  supplier_id TEXT NOT NULL DEFAULT '',
  supplier_name TEXT NOT NULL CHECK(length(trim(supplier_name)) > 0),
  supplier_bill_ref TEXT NOT NULL DEFAULT '',
  subtotal_paisa INTEGER NOT NULL CHECK(subtotal_paisa >= 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa >= 0),
  total_paisa INTEGER NOT NULL CHECK(total_paisa >= 0),
  paid_paisa INTEGER NOT NULL DEFAULT 0 CHECK(paid_paisa >= 0),
  due_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_paisa >= 0),
  payment_method TEXT NOT NULL DEFAULT 'Credit',
  payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json)),
  notes_text TEXT NOT NULL DEFAULT '',
  backdate_reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Posted' CHECK(status IN ('Posted','Voided')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_purchases_date_status
  ON owner_v2_purchases(purchase_date DESC, status, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_purchases_supplier
  ON owner_v2_purchases(supplier_id, purchase_date DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_purchase_lines (
  purchase_sequence INTEGER NOT NULL REFERENCES owner_v2_purchases(sequence) ON DELETE CASCADE,
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
  product_id TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL CHECK(length(trim(product_name)) > 0),
  unit_name TEXT NOT NULL DEFAULT 'pcs',
  quantity_micro INTEGER NOT NULL CHECK(quantity_micro > 0),
  unit_cost_paisa INTEGER NOT NULL CHECK(unit_cost_paisa >= 0),
  unit_sell_paisa INTEGER NOT NULL DEFAULT 0 CHECK(unit_sell_paisa >= 0),
  line_total_paisa INTEGER NOT NULL CHECK(line_total_paisa >= 0),
  PRIMARY KEY(purchase_sequence, line_number)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_purchase_lines_product
  ON owner_v2_purchase_lines(product_id, purchase_sequence);
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_supplier_payments (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  payment_id TEXT NOT NULL UNIQUE CHECK(length(payment_id) BETWEEN 4 AND 48),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  supplier_id TEXT NOT NULL CHECK(length(trim(supplier_id)) > 0),
  supplier_name TEXT NOT NULL DEFAULT '',
  paid_date TEXT NOT NULL CHECK(length(paid_date) = 10),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa >= 0),
  payment_method TEXT NOT NULL DEFAULT 'Cash',
  bank_account_id TEXT NOT NULL DEFAULT '',
  payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json)),
  reference_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Posted' CHECK(status IN ('Posted','Voided')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_supplier_payments_date
  ON owner_v2_supplier_payments(supplier_id, paid_date DESC, sequence DESC);
