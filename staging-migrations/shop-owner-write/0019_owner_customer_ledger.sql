-- M08 Owner Customer Ledger for payments and customer advance refunds.
-- Additive Shop D1 migration; exact integer paisa accounting, strictly gross per role.
CREATE TABLE owner_customer_ledger (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  entry_id TEXT NOT NULL UNIQUE CHECK(length(entry_id) BETWEEN 8 AND 32),
  customer_id TEXT NOT NULL REFERENCES owner_customer_master(customer_id) ON DELETE RESTRICT,
  entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
  entry_type TEXT NOT NULL CHECK(entry_type IN ('Payment','Advance Refund','Sale','Return')),
  debit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(debit_paisa >= 0),
  credit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(credit_paisa >= 0),
  discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(discount_paisa >= 0),
  payment_method TEXT NOT NULL DEFAULT 'Cash' CHECK(payment_method IN ('Cash','Bank','Store Credit','')),
  bank_account_id TEXT NOT NULL DEFAULT '',
  invoice_id TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Cancelled')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_customer_ledger_cust_date
ON owner_customer_ledger(customer_id, entry_date, sequence);
