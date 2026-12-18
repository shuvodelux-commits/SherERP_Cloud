-- M03/M05/M09 0038: V2 Purchase FIFO Stock Lots (additive Shop D1 migration).
-- Tracks per-purchase FIFO lots for `owner_v2_purchases` without altering
-- immutable V1 `0006` tables or triggers. Idempotent on re-apply.

CREATE TABLE IF NOT EXISTS owner_v2_stock_lots (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  purchase_sequence INTEGER NOT NULL REFERENCES owner_v2_purchases(sequence) ON DELETE CASCADE,
  purchase_id TEXT NOT NULL CHECK(length(purchase_id) BETWEEN 4 AND 48),
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  received_micro INTEGER NOT NULL CHECK(received_micro > 0),
  qty_micro INTEGER NOT NULL CHECK(qty_micro >= 0 AND qty_micro <= received_micro),
  unit_cost_paisa INTEGER NOT NULL CHECK(unit_cost_paisa >= 0),
  purchased_on TEXT NOT NULL CHECK(length(purchased_on) = 10),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  UNIQUE(purchase_sequence, line_number)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_stock_lots_fifo
  ON owner_v2_stock_lots(product_id, status, purchased_on ASC, sequence ASC);
