-- M03/M05/M08 Additive Shop D1 migration:
-- 1) Ensure expense_categories exists on clean/pilot Shops (canonical 0005 DDL).
-- 2) Append-only owner_stock_lot_cost_corrections preserving owner_mvp_lot_identity_immutable.
CREATE TABLE IF NOT EXISTS expense_categories (
  row_id INTEGER PRIMARY KEY AUTOINCREMENT,
  legacy_sheet_row INTEGER UNIQUE
    CHECK (legacy_sheet_row IS NULL OR legacy_sheet_row >= 2),
  category_id TEXT NOT NULL UNIQUE CHECK (length(trim(category_id)) > 0),
  category_name TEXT NOT NULL CHECK (length(trim(category_name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Active'
    CHECK (status IN ('Active','Inactive','')),
  created_at TEXT NOT NULL DEFAULT ''
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_expense_categories_name
  ON expense_categories(category_name COLLATE NOCASE);
-- next statement
CREATE TABLE IF NOT EXISTS owner_stock_lot_cost_corrections (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  lot_sequence INTEGER NOT NULL REFERENCES owner_mvp_stock_lots(sequence) ON DELETE RESTRICT,
  old_unit_cost_paisa INTEGER NOT NULL CHECK(old_unit_cost_paisa >= 0),
  new_unit_cost_paisa INTEGER NOT NULL CHECK(new_unit_cost_paisa > 0),
  reason_text TEXT NOT NULL CHECK(length(trim(reason_text)) > 0),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_lot_cost_corrections_lot
  ON owner_stock_lot_cost_corrections(lot_sequence, sequence DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_stock_lot_cost_corrections_no_update
BEFORE UPDATE ON owner_stock_lot_cost_corrections
BEGIN
  SELECT RAISE(ABORT,'Owner stock lot cost correction is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_stock_lot_cost_corrections_no_delete
BEFORE DELETE ON owner_stock_lot_cost_corrections
BEGIN
  SELECT RAISE(ABORT,'Owner stock lot cost correction is immutable');
END;
