-- M03/M08 Wave 2 0045: Additive Multi-Line Expense Vouchers, Due Expense (Paid/Due),
-- Optional Payee & Multi-Leg Expense Payment Ledger (Initial + DueSettlement).
-- Strictly additive (0018 untouched; owner_expenses.payment_method stays in ('Cash','Bank')).
ALTER TABLE owner_expenses
  ADD COLUMN paid_paisa INTEGER CHECK(paid_paisa IS NULL OR paid_paisa >= 0);
-- next statement
ALTER TABLE owner_expenses
  ADD COLUMN due_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_paisa >= 0);
-- next statement
ALTER TABLE owner_expenses
  ADD COLUMN operation_id TEXT CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64);
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_expenses_operation_id
  ON owner_expenses(operation_id) WHERE operation_id IS NOT NULL;
-- next statement
CREATE TABLE IF NOT EXISTS owner_expense_items (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  item_id TEXT NOT NULL UNIQUE CHECK(length(item_id) BETWEEN 8 AND 40),
  expense_id TEXT NOT NULL REFERENCES owner_expenses(expense_id) ON DELETE RESTRICT,
  line_number INTEGER NOT NULL CHECK(line_number >= 1),
  category_id TEXT NOT NULL DEFAULT '',
  category_name TEXT NOT NULL CHECK(length(trim(category_name)) > 0),
  payee_id TEXT NOT NULL DEFAULT '',
  payee_name TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa BETWEEN 1 AND 1000000000000),
  paid_paisa INTEGER NOT NULL DEFAULT 0 CHECK(paid_paisa >= 0),
  due_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_paisa >= 0),
  notes_text TEXT NOT NULL DEFAULT '',
  payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json)),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Cancelled')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_expense_items_expense
  ON owner_expense_items(expense_id, line_number);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_expense_items_payee
  ON owner_expense_items(payee_id, status);
-- next statement
CREATE TABLE IF NOT EXISTS owner_expense_payments (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  payment_id TEXT NOT NULL UNIQUE CHECK(length(payment_id) BETWEEN 8 AND 40),
  settlement_id TEXT NOT NULL DEFAULT '',
  expense_id TEXT NOT NULL REFERENCES owner_expenses(expense_id) ON DELETE RESTRICT,
  item_id TEXT NOT NULL DEFAULT '',
  operation_id TEXT CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  phase TEXT NOT NULL CHECK(phase IN ('Initial','DueSettlement')),
  payment_date TEXT NOT NULL CHECK(length(payment_date) = 10),
  method TEXT NOT NULL CHECK(length(trim(method)) > 0),
  bank_account_id TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa BETWEEN 1 AND 1000000000000),
  cash_entry_id TEXT NOT NULL DEFAULT '',
  bank_entry_id TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Reversed')),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  reversed_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(reversed_at_ms >= 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_expense_payments_expense
  ON owner_expense_payments(expense_id, status, sequence);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_expense_payments_settlement
  ON owner_expense_payments(settlement_id) WHERE settlement_id <> '';
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_expense_payments_operation_id
  ON owner_expense_payments(operation_id) WHERE operation_id IS NOT NULL;
