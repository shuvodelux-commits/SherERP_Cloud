-- M05/M07 0039: Per-Lot Selling Prices, Exact V2 Sale-to-Lot Draw Ledger,
-- and Exact Return-to-Lot Restorations (additive Shop D1 migration).
-- Preserves all immutable V1/V2 tables and triggers. Idempotent on re-apply.

CREATE TABLE IF NOT EXISTS owner_v2_stock_lot_pricing (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  lot_origin TEXT NOT NULL CHECK(lot_origin IN ('v1','v2')),
  lot_sequence INTEGER NOT NULL CHECK(lot_sequence BETWEEN 1 AND 9007199254740991),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  unit_sell_paisa INTEGER NOT NULL CHECK(unit_sell_paisa >= 0),
  reason_text TEXT NOT NULL DEFAULT '' CHECK(length(reason_text) <= 250),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  UNIQUE(lot_origin, lot_sequence)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_stock_lot_pricing_prod
  ON owner_v2_stock_lot_pricing(product_id, lot_origin, lot_sequence);
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_sale_lot_draws (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  sale_sequence INTEGER NOT NULL CHECK(sale_sequence BETWEEN 1 AND 9007199254740991),
  invoice_id TEXT NOT NULL CHECK(length(invoice_id) BETWEEN 4 AND 48),
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 200),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  lot_origin TEXT NOT NULL CHECK(lot_origin IN ('v1','v2')),
  lot_sequence INTEGER NOT NULL CHECK(lot_sequence BETWEEN 1 AND 9007199254740991),
  qty_micro INTEGER NOT NULL CHECK(qty_micro > 0),
  returned_micro INTEGER NOT NULL DEFAULT 0 CHECK(returned_micro >= 0 AND returned_micro <= qty_micro),
  unit_cost_paisa INTEGER NOT NULL CHECK(unit_cost_paisa >= 0),
  unit_sell_paisa INTEGER NOT NULL DEFAULT 0 CHECK(unit_sell_paisa >= 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sale_lot_draws_inv_prod
  ON owner_v2_sale_lot_draws(invoice_id, product_id, sequence ASC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_sale_lot_draws_sale
  ON owner_v2_sale_lot_draws(sale_sequence, line_number ASC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_return_lot_restorations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  batch_id TEXT NOT NULL CHECK(length(batch_id) BETWEEN 4 AND 48),
  invoice_id TEXT NOT NULL CHECK(length(invoice_id) BETWEEN 4 AND 48),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  sale_draw_sequence INTEGER NOT NULL DEFAULT 0 CHECK(sale_draw_sequence >= 0),
  lot_origin TEXT NOT NULL CHECK(lot_origin IN ('v1','v2')),
  lot_sequence INTEGER NOT NULL CHECK(lot_sequence BETWEEN 1 AND 9007199254740991),
  qty_micro INTEGER NOT NULL CHECK(qty_micro > 0),
  unit_cost_paisa INTEGER NOT NULL CHECK(unit_cost_paisa >= 0),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_return_lot_restorations_batch
  ON owner_return_lot_restorations(batch_id, status);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_return_lot_restorations_prod
  ON owner_return_lot_restorations(product_id, status, created_at_ms DESC);
