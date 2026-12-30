-- M03/M08 Wave 1 0044: Additive Cash <-> Bank Transfers, Optional Transfer Fees,
-- Owner/Admin-Only SQL Cash Drawer Overdraft Guard & Negative-Expected Cash Session Close.
-- Strictly additive (0017 and 0024 untouched; zero table rebuilds).
CREATE TABLE IF NOT EXISTS owner_cash_bank_transfers (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  transfer_id TEXT NOT NULL UNIQUE CHECK(length(transfer_id) BETWEEN 8 AND 36),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  direction TEXT NOT NULL CHECK(direction IN ('CashToBank','BankToCash','BankToBank')),
  from_account_id TEXT NOT NULL CHECK(length(trim(from_account_id)) BETWEEN 4 AND 36),
  to_account_id TEXT NOT NULL CHECK(length(trim(to_account_id)) BETWEEN 4 AND 36),
  bank_account_id TEXT NOT NULL REFERENCES owner_bank_accounts(account_id) ON DELETE RESTRICT,
  bank_entry_id TEXT NOT NULL DEFAULT '',
  counter_bank_entry_id TEXT NOT NULL DEFAULT '',
  cash_entry_id TEXT NOT NULL DEFAULT '',
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa BETWEEN 1 AND 1000000000000),
  charge_paisa INTEGER NOT NULL DEFAULT 0 CHECK(charge_paisa BETWEEN 0 AND 1000000000000),
  charge_entry_id TEXT NOT NULL DEFAULT '',
  transfer_date TEXT NOT NULL CHECK(length(transfer_date) = 10),
  backdate_reason TEXT NOT NULL DEFAULT '' CHECK(length(backdate_reason) <= 250),
  reference_text TEXT NOT NULL DEFAULT '' CHECK(length(reference_text) <= 120),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 250),
  is_reversed INTEGER NOT NULL DEFAULT 0 CHECK(is_reversed IN (0,1)),
  reversal_id TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cash_bank_transfers_date
  ON owner_cash_bank_transfers(transfer_date DESC, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cash_bank_transfers_bank_entry
  ON owner_cash_bank_transfers(bank_entry_id);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cash_bank_transfers_cash_entry
  ON owner_cash_bank_transfers(cash_entry_id);
-- next statement
ALTER TABLE owner_cash_book
  ADD COLUMN allow_overdraft INTEGER NOT NULL DEFAULT 0 CHECK(allow_overdraft IN (0,1));
-- next statement
ALTER TABLE owner_mvp_cash_sessions
  ADD COLUMN signed_expected_paisa INTEGER
    CHECK(signed_expected_paisa IS NULL OR signed_expected_paisa BETWEEN -1000000000000 AND 1000000000000);
-- next statement
DROP TRIGGER IF EXISTS owner_cash_book_validate;
-- next statement
CREATE TRIGGER owner_cash_book_validate
BEFORE INSERT ON owner_cash_book
BEGIN
  SELECT RAISE(ABORT,'OWNER_CASH_SESSION_REQUIRED')
  WHERE NOT EXISTS(
    SELECT 1 FROM owner_mvp_cash_sessions s
    WHERE s.sequence=NEW.cash_sequence AND s.status='Open'
  );
  -- SQL-time authority gate: allow_overdraft = 1 is strictly limited to active Owner or active Administrator.
  SELECT RAISE(ABORT,'OWNER_CASH_INSUFFICIENT_DRAWER')
  WHERE NEW.allow_overdraft = 1 AND NOT (
    (
      NEW.actor_id NOT LIKE 'staff:%'
      AND EXISTS(
        SELECT 1 FROM shop_owner_write_grant g
        WHERE g.singleton=1 AND g.enabled=1
          AND g.expires_at_ms > CAST(unixepoch('subsec')*1000 AS INTEGER)
      )
    )
    OR (
      NEW.actor_id LIKE 'staff:%'
      AND EXISTS(
        SELECT 1 FROM owner_staff_users u
        JOIN owner_staff_sessions s ON s.user_id=u.user_id
        WHERE ('staff:' || u.user_id)=NEW.actor_id
          AND u.status='Active'
          AND u.role_name='Administrator'
          AND s.revoked_at_ms IS NULL
          AND s.expires_at_ms > CAST(unixepoch('subsec')*1000 AS INTEGER)
      )
    )
  );
  -- Standard drawer sufficiency check when allow_overdraft = 0
  SELECT RAISE(ABORT,'OWNER_CASH_INSUFFICIENT_DRAWER')
  WHERE NEW.allow_overdraft = 0 AND NEW.debit_paisa > 0 AND COALESCE((
    SELECT cs.opening_paisa + cs.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=NEW.cash_sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=NEW.cash_sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p WHERE p.cash_sequence=NEW.cash_sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u WHERE u.cash_sequence=NEW.cash_sequence),0)
    FROM owner_mvp_cash_sessions cs
    WHERE cs.sequence=NEW.cash_sequence AND cs.status='Open'
  ),-1) < NEW.debit_paisa;
END;
-- next statement
DROP TRIGGER IF EXISTS owner_mvp_cash_close_guard;
-- next statement
CREATE TRIGGER owner_mvp_cash_close_guard
BEFORE UPDATE OF status ON owner_mvp_cash_sessions
WHEN OLD.status='Open' AND NEW.status='Closed'
BEGIN
  SELECT RAISE(ABORT,'MVP_CLOSE_RECONCILIATION_REQUIRED')
  WHERE NEW.expected_paisa IS NULL OR NEW.counted_paisa IS NULL
    OR NEW.variance_paisa IS NULL OR NEW.close_intent_hash IS NULL
    OR NEW.close_actor_id IS NULL OR length(NEW.close_actor_id)<8
    OR NEW.closed_operation_id IS NULL OR length(NEW.closed_operation_id)!=36
    OR NEW.closed_at_ms IS NULL OR NEW.closed_at_ms<OLD.started_at_ms
    OR NEW.opening_paisa != OLD.opening_paisa
    OR NEW.carried_opening_paisa != OLD.carried_opening_paisa;

  -- When expected cash is negative (due to Owner/Admin cash overdraft), require non-empty close_notes
  SELECT RAISE(ABORT,'MVP_CLOSE_OVERDRAFT_NOTE_REQUIRED')
  WHERE (
    OLD.opening_paisa + OLD.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p
        WHERE p.cash_sequence=OLD.sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u WHERE u.cash_sequence=OLD.sequence),0)
  ) < 0 AND length(trim(COALESCE(NEW.close_notes,''))) = 0;

  -- Non-negative expected cash: exact match with NEW.expected_paisa
  SELECT RAISE(ABORT,'MVP_CLOSE_EXPECTED_CASH_CHANGED')
  WHERE (
    OLD.opening_paisa + OLD.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p
        WHERE p.cash_sequence=OLD.sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u WHERE u.cash_sequence=OLD.sequence),0)
  ) >= 0 AND NEW.expected_paisa != (
    OLD.opening_paisa + OLD.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p
        WHERE p.cash_sequence=OLD.sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u WHERE u.cash_sequence=OLD.sequence),0)
  );

  -- Negative expected cash: expected_paisa = 0 and signed_expected_paisa = exact negative total
  SELECT RAISE(ABORT,'MVP_CLOSE_EXPECTED_CASH_CHANGED')
  WHERE (
    OLD.opening_paisa + OLD.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=OLD.sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p
        WHERE p.cash_sequence=OLD.sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u WHERE u.cash_sequence=OLD.sequence),0)
  ) < 0 AND (
    NEW.expected_paisa != 0
    OR NEW.signed_expected_paisa IS NULL
    OR NEW.signed_expected_paisa != (
      OLD.opening_paisa + OLD.carried_opening_paisa
        + COALESCE((SELECT SUM(b.received_paisa)
          FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=OLD.sequence),0)
        - COALESCE((SELECT SUM(r.debit_paisa)
          FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=OLD.sequence),0)
        - COALESCE((SELECT SUM(p.paid_paisa)
          FROM owner_mvp_supplier_payment_cash_book p
          WHERE p.cash_sequence=OLD.sequence),0)
        + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
          FROM owner_cash_book u WHERE u.cash_sequence=OLD.sequence),0)
    )
  );

  -- Variance must equal counted_paisa - effective_expected
  SELECT RAISE(ABORT,'MVP_CLOSE_COUNT_VARIANCE_CHANGED')
  WHERE NEW.variance_paisa != NEW.counted_paisa - COALESCE(NEW.signed_expected_paisa, NEW.expected_paisa);
END;
