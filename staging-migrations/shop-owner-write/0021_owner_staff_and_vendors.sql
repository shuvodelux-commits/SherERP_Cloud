-- M04/M08 Owner Staff Roles, Staff Users & Vendors D1 tables.
-- Additive Shop D1 migration; preserves last-Administrator guard and gross Vendor balances.
CREATE TABLE owner_staff_roles (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  role_id TEXT NOT NULL UNIQUE CHECK(length(role_id) BETWEEN 6 AND 32),
  role_name TEXT NOT NULL UNIQUE CHECK(length(trim(role_name)) > 0),
  permissions_json TEXT NOT NULL CHECK(json_valid(permissions_json)),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Inactive')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_staff_users (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  user_id TEXT NOT NULL UNIQUE CHECK(length(user_id) BETWEEN 6 AND 32),
  full_name TEXT NOT NULL CHECK(length(trim(full_name)) > 0),
  mobile TEXT NOT NULL UNIQUE CHECK(length(trim(mobile)) >= 7),
  role_name TEXT NOT NULL CHECK(length(trim(role_name)) > 0),
  password_hash TEXT NOT NULL CHECK(length(password_hash) >= 32),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Inactive')),
  auth_version INTEGER NOT NULL DEFAULT 1 CHECK(auth_version >= 1),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_vendors (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  vendor_id TEXT NOT NULL UNIQUE CHECK(length(vendor_id) BETWEEN 8 AND 32),
  vendor_name TEXT NOT NULL CHECK(length(trim(vendor_name)) > 0),
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  payable_paisa INTEGER NOT NULL DEFAULT 0 CHECK(payable_paisa >= 0),
  receivable_paisa INTEGER NOT NULL DEFAULT 0 CHECK(receivable_paisa >= 0),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Inactive')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_vendor_ledger (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  entry_id TEXT NOT NULL UNIQUE CHECK(length(entry_id) BETWEEN 8 AND 32),
  vendor_id TEXT NOT NULL REFERENCES owner_vendors(vendor_id) ON DELETE RESTRICT,
  entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
  entry_type TEXT NOT NULL CHECK(entry_type IN ('Vendor Pay','Vendor Return','Vendor Issue','Vendor Receipt','Vendor Return Received')),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa >= 0),
  payment_method TEXT NOT NULL DEFAULT '',
  bank_account_id TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(items_json)),
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_vendor_ledger_vendor_date ON owner_vendor_ledger(vendor_id, entry_date, sequence);
