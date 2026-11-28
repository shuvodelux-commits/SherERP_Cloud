-- M03/M08 0024: Unified immutable Owner Cash Book + atomic Cash Session drawer
-- and Close Day reconciliation across MVP Cash Sale, Cash Return, Supplier Cash Pay,
-- and extended Owner Cash movements (Expenses, Finance, Customer/Vendor cash legs).
-- Also installs a SQL-level unique reversal guard on owner_bank_book.
-- Additive Shop D1 migration; idempotent on re-apply. No remote D1 mutation here.
CREATE TABLE IF NOT EXISTS owner_cash_book (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  entry_id TEXT NOT NULL UNIQUE CHECK(length(entry_id) BETWEEN 8 AND 36),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  cash_sequence INTEGER NOT NULL REFERENCES owner_mvp_cash_sessions(sequence) ON DELETE RESTRICT,
  entry_date TEXT NOT NULL CHECK(length(entry_date) = 10),
  source_module TEXT NOT NULL CHECK(source_module IN (
    'Expense','Expense Update','Expense Delete',
    'Finance','Finance Edit','Finance Delete',
    'Customer Payment','Customer Advance Refund','Customer Payment Edit','Customer Payment Delete',
    'Supplier Payment Edit','Supplier Payment Delete',
    'Vendor Pay','Vendor Receipt','Vendor Edit','Vendor Delete',
    'Purchase Return','Sales Return Batch','Return Reversal','Manual Adjustment'
  )),
  source_id TEXT NOT NULL CHECK(length(trim(source_id)) > 0),
  debit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(debit_paisa BETWEEN 0 AND 1000000000000),
  credit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(credit_paisa BETWEEN 0 AND 1000000000000),
  description_text TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  CHECK((debit_paisa > 0 AND credit_paisa = 0) OR (credit_paisa > 0 AND debit_paisa = 0))
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cash_book_session_date
  ON owner_cash_book(cash_sequence, entry_date, sequence);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_cash_book_source
  ON owner_cash_book(source_module, source_id);
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_owner_bank_book_unique_reversal
  ON owner_bank_book(reversal_of) WHERE reversal_of <> '';
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_cash_book_validate
BEFORE INSERT ON owner_cash_book
BEGIN
  SELECT RAISE(ABORT,'OWNER_CASH_SESSION_REQUIRED')
  WHERE NOT EXISTS(
    SELECT 1 FROM owner_mvp_cash_sessions s
    WHERE s.sequence=NEW.cash_sequence AND s.status='Open'
  );
  SELECT RAISE(ABORT,'OWNER_CASH_INSUFFICIENT_DRAWER')
  WHERE NEW.debit_paisa > 0 AND COALESCE((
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
CREATE TRIGGER IF NOT EXISTS owner_cash_book_no_update
BEFORE UPDATE ON owner_cash_book
BEGIN
  SELECT RAISE(ABORT,'OWNER_CASH_BOOK_IMMUTABLE');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_cash_book_no_delete
BEFORE DELETE ON owner_cash_book
BEGIN
  SELECT RAISE(ABORT,'OWNER_CASH_BOOK_IMMUTABLE');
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
  SELECT RAISE(ABORT,'MVP_CLOSE_EXPECTED_CASH_CHANGED')
  WHERE NEW.expected_paisa != OLD.opening_paisa + OLD.carried_opening_paisa
    + COALESCE((SELECT SUM(b.received_paisa)
      FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=OLD.sequence),0)
    - COALESCE((SELECT SUM(r.debit_paisa)
      FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=OLD.sequence),0)
    - COALESCE((SELECT SUM(p.paid_paisa)
      FROM owner_mvp_supplier_payment_cash_book p
      WHERE p.cash_sequence=OLD.sequence),0)
    + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
      FROM owner_cash_book u WHERE u.cash_sequence=OLD.sequence),0);
  SELECT RAISE(ABORT,'MVP_CLOSE_COUNT_VARIANCE_CHANGED')
  WHERE NEW.variance_paisa != NEW.counted_paisa - NEW.expected_paisa;
END;
-- next statement
DROP TRIGGER IF EXISTS owner_mvp_cash_return_drawer_guard;
-- next statement
CREATE TRIGGER owner_mvp_cash_return_drawer_guard
BEFORE INSERT ON owner_mvp_sale_return_receipts
BEGIN
  SELECT RAISE(ABORT,'MVP_RETURN_INSUFFICIENT_DRAWER')
  WHERE COALESCE((
    SELECT s.opening_paisa + s.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b WHERE b.cash_sequence=s.sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r WHERE r.cash_sequence=s.sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p
        WHERE p.cash_sequence=s.sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u WHERE u.cash_sequence=s.sequence),0)
    FROM owner_mvp_cash_sessions s
    WHERE s.sequence=NEW.cash_sequence AND s.status='Open'
  ),-1) < NEW.total_paisa;
END;
-- next statement
DROP TRIGGER IF EXISTS owner_mvp_supplier_cash_validate;
-- next statement
CREATE TRIGGER owner_mvp_supplier_cash_validate
BEFORE INSERT ON owner_mvp_supplier_cash_payment_receipts
BEGIN
  SELECT RAISE(ABORT,'MVP_SUPPLIER_CASH_OWNER_REQUIRED')
  WHERE NOT EXISTS(
    SELECT 1 FROM shop_identity i
      JOIN shop_owner_write_grant g ON g.singleton=i.singleton
    WHERE i.singleton=1 AND i.shop_id=NEW.shop_id
      AND i.database_id=NEW.database_id
      AND i.database_marker=NEW.database_marker
      AND g.enabled=1 AND g.token_hash=NEW.token_hash
      AND g.expires_at_ms>CAST(unixepoch('subsec')*1000 AS INTEGER)
  );
  SELECT RAISE(ABORT,'MVP_SUPPLIER_CASH_SESSION_REQUIRED')
  WHERE NOT EXISTS(SELECT 1 FROM owner_mvp_cash_sessions s
    WHERE s.sequence=NEW.cash_sequence AND s.status='Open');
  SELECT RAISE(ABORT,'MVP_SUPPLIER_CASH_SUPPLIER_INVALID')
  WHERE NOT EXISTS(
    SELECT 1 FROM owner_supplier_master s
      JOIN parties p ON p.party_id=s.party_id AND p.status='ACTIVE'
      JOIN party_roles r ON r.party_id=s.party_id
        AND r.role='Supplier' AND r.status='ACTIVE'
    WHERE s.supplier_id=NEW.supplier_id AND s.status='Active'
      AND s.current_due_paisa>=NEW.paid_paisa
  );
  SELECT RAISE(ABORT,'MVP_SUPPLIER_CASH_INSUFFICIENT_DRAWER')
  WHERE COALESCE((
    SELECT cs.opening_paisa + cs.carried_opening_paisa
      + COALESCE((SELECT SUM(b.received_paisa)
        FROM owner_mvp_sale_cash_book b
        WHERE b.cash_sequence=NEW.cash_sequence),0)
      - COALESCE((SELECT SUM(r.debit_paisa)
        FROM owner_mvp_return_cash_book r
        WHERE r.cash_sequence=NEW.cash_sequence),0)
      - COALESCE((SELECT SUM(p.paid_paisa)
        FROM owner_mvp_supplier_payment_cash_book p
        WHERE p.cash_sequence=NEW.cash_sequence),0)
      + COALESCE((SELECT SUM(u.credit_paisa - u.debit_paisa)
        FROM owner_cash_book u
        WHERE u.cash_sequence=NEW.cash_sequence),0)
    FROM owner_mvp_cash_sessions cs WHERE cs.sequence=NEW.cash_sequence
  ),-1) < NEW.paid_paisa;
  SELECT RAISE(ABORT,'MVP_SUPPLIER_CASH_NOT_CURRENT_DAY')
  WHERE NEW.paid_date!=date('now','+6 hours');
END;
