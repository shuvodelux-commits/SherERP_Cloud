-- M08 Owner Bank Accounts, Bank Book, Bank Transfers & Cash Reconciliation Explanations.
-- Additive Shop D1 migration; exact integer paisa accounting.
CREATE TABLE owner_bank_accounts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  account_id TEXT NOT NULL UNIQUE CHECK(length(account_id) BETWEEN 8 AND 32),
  account_name TEXT NOT NULL CHECK(length(trim(account_name)) > 0),
  bank_name TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL DEFAULT 'Bank' CHECK(account_type IN ('Bank','MFS','CashEquivalent','Other')),
  account_number TEXT NOT NULL DEFAULT '',
  opening_paisa INTEGER NOT NULL DEFAULT 0,
  current_balance_paisa INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Inactive')),
  notes TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_bank_book (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  entry_id TEXT NOT NULL UNIQUE CHECK(length(entry_id) BETWEEN 8 AND 32),
  bank_account_id TEXT NOT NULL REFERENCES owner_bank_accounts(account_id) ON DELETE RESTRICT,
  entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
  entry_type TEXT NOT NULL CHECK(length(trim(entry_type)) > 0),
  debit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(debit_paisa >= 0),
  credit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(credit_paisa >= 0),
  reference_text TEXT NOT NULL DEFAULT '',
  description_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  reversal_of TEXT NOT NULL DEFAULT '',
  is_reversed INTEGER NOT NULL DEFAULT 0 CHECK(is_reversed IN (0,1)),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_bank_book_account_date
ON owner_bank_book(bank_account_id, entry_date, sequence);
-- next statement
CREATE TABLE owner_bank_transfers (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  transfer_id TEXT NOT NULL UNIQUE CHECK(length(transfer_id) BETWEEN 8 AND 32),
  from_account_id TEXT NOT NULL REFERENCES owner_bank_accounts(account_id) ON DELETE RESTRICT,
  to_account_id TEXT NOT NULL REFERENCES owner_bank_accounts(account_id) ON DELETE RESTRICT,
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  transfer_date TEXT NOT NULL CHECK(length(transfer_date) = 10),
  reference_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  CHECK(from_account_id <> to_account_id)
) STRICT;
-- next statement
CREATE TABLE owner_cash_reconciliation_explanations (
  session_id TEXT NOT NULL CHECK(length(trim(session_id)) > 0),
  phase TEXT NOT NULL CHECK(phase IN ('Opening','Closing')),
  entry_ids_json TEXT NOT NULL CHECK(json_valid(entry_ids_json)),
  actor_id TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  PRIMARY KEY (session_id, phase)
) STRICT;
