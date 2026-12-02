-- M03/M05/M07 0031: Warranty Case Management & Serial/IMEI Unit Tracking.
-- Additive, idempotent Shop D1 migration.
CREATE TABLE IF NOT EXISTS owner_product_serials (
  serial_id TEXT PRIMARY KEY CHECK(length(serial_id) BETWEEN 8 AND 36),
  product_id TEXT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
  serial_number TEXT NOT NULL UNIQUE CHECK(length(trim(serial_number)) BETWEEN 2 AND 120),
  imei_number TEXT NOT NULL DEFAULT '' CHECK(length(imei_number) <= 64),
  status TEXT NOT NULL DEFAULT 'In Stock'
    CHECK(status IN ('In Stock','Sold','Under Warranty','Replaced','Returned','Defective')),
  purchase_ref TEXT NOT NULL DEFAULT '' CHECK(length(purchase_ref) <= 64),
  sale_invoice_id TEXT NOT NULL DEFAULT '' CHECK(length(sale_invoice_id) <= 64),
  customer_name TEXT NOT NULL DEFAULT '' CHECK(length(customer_name) <= 120),
  customer_phone TEXT NOT NULL DEFAULT '' CHECK(length(customer_phone) <= 40),
  warranty_months INTEGER NOT NULL DEFAULT 0 CHECK(warranty_months BETWEEN 0 AND 120),
  warranty_expires_on TEXT NOT NULL DEFAULT '' CHECK(warranty_expires_on = '' OR length(warranty_expires_on) = 10),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 500),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= created_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_product_serials_product_status
  ON owner_product_serials(product_id, status, updated_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_product_serials_imei
  ON owner_product_serials(imei_number) WHERE imei_number <> '';
-- next statement
CREATE TABLE IF NOT EXISTS owner_warranty_cases (
  case_id TEXT PRIMARY KEY CHECK(length(case_id) BETWEEN 8 AND 36),
  received_at_ms INTEGER NOT NULL CHECK(received_at_ms > 0),
  customer_name TEXT NOT NULL CHECK(length(trim(customer_name)) BETWEEN 1 AND 120),
  customer_phone TEXT NOT NULL DEFAULT '' CHECK(length(customer_phone) <= 40),
  invoice_id TEXT NOT NULL DEFAULT '' CHECK(length(invoice_id) <= 64),
  product_id TEXT NOT NULL DEFAULT '' CHECK(length(product_id) <= 36),
  product_name TEXT NOT NULL CHECK(length(trim(product_name)) BETWEEN 1 AND 160),
  serial_number TEXT NOT NULL DEFAULT '' CHECK(length(serial_number) <= 120),
  issue_text TEXT NOT NULL CHECK(length(trim(issue_text)) BETWEEN 1 AND 500),
  status TEXT NOT NULL DEFAULT 'Received'
    CHECK(status IN ('Received','Diagnosing','Sent to Supplier','Ready for Pickup','Delivered','Rejected')),
  route TEXT NOT NULL DEFAULT 'In-House Repair'
    CHECK(route IN ('In-House Repair','Supplier Warranty','Direct Replacement')),
  supplier_name TEXT NOT NULL DEFAULT '' CHECK(length(supplier_name) <= 120),
  supplier_ref TEXT NOT NULL DEFAULT '' CHECK(length(supplier_ref) <= 80),
  expected_date TEXT NOT NULL DEFAULT '' CHECK(expected_date = '' OR length(expected_date) = 10),
  resolution_notes TEXT NOT NULL DEFAULT '' CHECK(length(resolution_notes) <= 500),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= received_at_ms)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_warranty_cases_status_date
  ON owner_warranty_cases(status, expected_date, received_at_ms DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_warranty_events (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  case_id TEXT NOT NULL REFERENCES owner_warranty_cases(case_id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK(length(trim(action)) BETWEEN 1 AND 64),
  from_status TEXT NOT NULL DEFAULT '',
  to_status TEXT NOT NULL CHECK(length(trim(to_status)) BETWEEN 1 AND 40),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 500),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_warranty_events_no_update
BEFORE UPDATE ON owner_warranty_events
BEGIN
  SELECT RAISE(ABORT,'Warranty audit event is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_warranty_events_no_delete
BEFORE DELETE ON owner_warranty_events
BEGIN
  SELECT RAISE(ABORT,'Warranty audit event is immutable');
END;
