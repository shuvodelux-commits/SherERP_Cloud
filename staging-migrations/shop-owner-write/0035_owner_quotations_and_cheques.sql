-- M06/M08 0035: Quotations & Estimates (with 1-click Convert to V2 Sale) and
-- Cheque Register (Received/Issued lifecycle with automatic Bank Book posting).
-- Additive Shop D1 migration; idempotent on re-apply.

CREATE TABLE IF NOT EXISTS owner_quotations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  quote_id TEXT NOT NULL UNIQUE CHECK(length(quote_id) BETWEEN 4 AND 64),
  quote_number TEXT NOT NULL UNIQUE CHECK(length(quote_number) BETWEEN 4 AND 48),
  quote_date TEXT NOT NULL CHECK(length(quote_date) = 10),
  valid_until TEXT NOT NULL CHECK(length(valid_until) = 10),
  party_id TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL CHECK(length(trim(customer_name)) > 0),
  customer_phone TEXT NOT NULL DEFAULT '',
  subtotal_paisa INTEGER NOT NULL CHECK(subtotal_paisa >= 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa >= 0),
  total_paisa INTEGER NOT NULL CHECK(total_paisa >= 0),
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Draft'
    CHECK(status IN ('Draft','Sent','Accepted','Declined','Converted','Deleted')),
  converted_invoice_id TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_quotations_status_date
  ON owner_quotations(status, quote_date DESC, sequence DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_quotation_lines (
  quote_sequence INTEGER NOT NULL REFERENCES owner_quotations(sequence) ON DELETE CASCADE,
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
  product_id TEXT NOT NULL DEFAULT '',
  product_name TEXT NOT NULL CHECK(length(trim(product_name)) > 0),
  unit_name TEXT NOT NULL DEFAULT 'pcs',
  quantity_micro INTEGER NOT NULL CHECK(quantity_micro > 0),
  unit_price_paisa INTEGER NOT NULL CHECK(unit_price_paisa >= 0),
  line_total_paisa INTEGER NOT NULL CHECK(line_total_paisa >= 0),
  PRIMARY KEY(quote_sequence, line_number)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_cheques (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  cheque_id TEXT NOT NULL UNIQUE CHECK(length(cheque_id) BETWEEN 4 AND 48),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  direction TEXT NOT NULL CHECK(direction IN ('Received','Issued')),
  cheque_number TEXT NOT NULL CHECK(length(trim(cheque_number)) > 0),
  bank_name TEXT NOT NULL CHECK(length(trim(bank_name)) > 0),
  branch_name TEXT NOT NULL DEFAULT '',
  account_holder TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  party_id TEXT NOT NULL DEFAULT '',
  party_name TEXT NOT NULL CHECK(length(trim(party_name)) > 0),
  issue_date TEXT NOT NULL CHECK(length(issue_date) = 10),
  cheque_date TEXT NOT NULL CHECK(length(cheque_date) = 10),
  deposit_account_id TEXT NOT NULL DEFAULT '',
  deposit_account_name TEXT NOT NULL DEFAULT '',
  reference_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Received'
    CHECK(status IN ('Received','Issued','Deposited','Presented','Cleared','Bounced','Returned','Cancelled','Stopped')),
  bank_entry_id TEXT NOT NULL DEFAULT '',
  status_reason TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cheques_status_date
  ON owner_cheques(status, cheque_date DESC, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cheques_party
  ON owner_cheques(party_id, cheque_date DESC);
