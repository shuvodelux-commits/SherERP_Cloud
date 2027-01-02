-- M03/M08 Wave 3 0046: Additive Multi-Leg Finance Payments, Operation Idempotency & Reversal Audit
-- Strictly additive (0018 untouched; owner_finance_transactions.status stays in ('Active','Cancelled');
-- owner_finance_transactions.payment_method stays in ('Cash','Bank')).
ALTER TABLE owner_finance_transactions
  ADD COLUMN operation_id TEXT CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64);
-- next statement
ALTER TABLE owner_finance_transactions
  ADD COLUMN payments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(payments_json));
-- next statement
ALTER TABLE owner_finance_transactions
  ADD COLUMN reversed_at_ms INTEGER NOT NULL DEFAULT 0 CHECK(reversed_at_ms >= 0);
-- next statement
ALTER TABLE owner_finance_transactions
  ADD COLUMN reversal_reason TEXT NOT NULL DEFAULT '';
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_finance_tx_operation_id
  ON owner_finance_transactions(operation_id) WHERE operation_id IS NOT NULL;
-- next statement
CREATE TABLE IF NOT EXISTS owner_finance_payments (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  payment_id TEXT NOT NULL UNIQUE CHECK(length(payment_id) BETWEEN 8 AND 40),
  finance_id TEXT NOT NULL REFERENCES owner_finance_transactions(finance_id) ON DELETE RESTRICT,
  operation_id TEXT CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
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
CREATE INDEX IF NOT EXISTS idx_owner_finance_payments_finance
  ON owner_finance_payments(finance_id, status, sequence);
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_finance_payments_operation_id
  ON owner_finance_payments(operation_id) WHERE operation_id IS NOT NULL;
