-- M08 Owner Expense Payees, Expenses, Finance Persons & Finance Transactions.
-- Additive Shop D1 migration; exact integer paisa accounting and gross role tracking.
CREATE TABLE owner_expense_payees (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  payee_id TEXT NOT NULL UNIQUE CHECK(length(payee_id) BETWEEN 8 AND 32),
  payee_name TEXT NOT NULL CHECK(length(trim(payee_name)) > 0),
  phone TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Inactive')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_expenses (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  expense_id TEXT NOT NULL UNIQUE CHECK(length(expense_id) BETWEEN 8 AND 32),
  expense_date TEXT NOT NULL CHECK(length(expense_date) = 10),
  category_id TEXT NOT NULL DEFAULT '',
  category_name TEXT NOT NULL CHECK(length(trim(category_name)) > 0),
  payee_id TEXT NOT NULL DEFAULT '',
  payee_name TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  payment_method TEXT NOT NULL DEFAULT 'Cash' CHECK(payment_method IN ('Cash','Bank')),
  bank_account_id TEXT NOT NULL DEFAULT '',
  reference_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Cancelled')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_expenses_date ON owner_expenses(expense_date, sequence);
-- next statement
CREATE TABLE owner_finance_persons (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  person_id TEXT NOT NULL UNIQUE CHECK(length(person_id) BETWEEN 8 AND 32),
  person_name TEXT NOT NULL CHECK(length(trim(person_name)) > 0),
  roles_json TEXT NOT NULL CHECK(json_valid(roles_json)),
  phone TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Inactive')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE owner_finance_transactions (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  finance_id TEXT NOT NULL UNIQUE CHECK(length(finance_id) BETWEEN 8 AND 32),
  tx_date TEXT NOT NULL CHECK(length(tx_date) = 10),
  person_id TEXT NOT NULL REFERENCES owner_finance_persons(person_id) ON DELETE RESTRICT,
  role_type TEXT NOT NULL CHECK(role_type IN ('Lender','Borrower','Owner')),
  tx_type TEXT NOT NULL CHECK(length(trim(tx_type)) > 0),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  payment_method TEXT NOT NULL DEFAULT 'Cash' CHECK(payment_method IN ('Cash','Bank')),
  bank_account_id TEXT NOT NULL DEFAULT '',
  reference_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Cancelled')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX idx_owner_finance_tx_person_date ON owner_finance_transactions(person_id, tx_date, sequence);
