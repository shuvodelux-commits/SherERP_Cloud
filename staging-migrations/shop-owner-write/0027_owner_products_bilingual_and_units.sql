-- M05 Owner Products bilingual metadata (Bangla names, Unit short names),
-- multi-unit display/pricing configs, and immutable stock movement history.
-- Purely additive sidecar tables: preserves products.current_unit_revision=0
-- so existing Purchase, Sale, Return, and DeleteEngine triggers remain intact.

CREATE TABLE IF NOT EXISTS owner_product_metadata (
  product_id TEXT PRIMARY KEY REFERENCES products(product_id) ON DELETE RESTRICT,
  name_bn TEXT NOT NULL DEFAULT '' CHECK(length(name_bn) <= 160),
  unit_config_json TEXT NOT NULL DEFAULT '' CHECK(unit_config_json = '' OR json_valid(unit_config_json)),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_category_metadata (
  category_id TEXT PRIMARY KEY REFERENCES product_categories(category_id) ON DELETE RESTRICT,
  name_bn TEXT NOT NULL DEFAULT '' CHECK(length(name_bn) <= 160),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_unit_metadata (
  unit_id TEXT PRIMARY KEY REFERENCES product_units(unit_id) ON DELETE RESTRICT,
  name_bn TEXT NOT NULL DEFAULT '' CHECK(length(name_bn) <= 160),
  short_name TEXT NOT NULL DEFAULT '' CHECK(length(short_name) <= 12),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_stock_movements (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  product_id TEXT NOT NULL REFERENCES products(product_id) ON DELETE RESTRICT,
  movement_date TEXT NOT NULL CHECK(length(movement_date) = 10),
  movement_type TEXT NOT NULL CHECK(movement_type IN ('Opening','Adjustment','Damage','Audit')),
  qty_delta_micro INTEGER NOT NULL CHECK(qty_delta_micro <> 0),
  balance_after_micro INTEGER NOT NULL CHECK(balance_after_micro BETWEEN 0 AND 9007199254740991),
  unit_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(unit_cost_paisa >= 0),
  reference_id TEXT NOT NULL CHECK(length(trim(reference_id)) BETWEEN 1 AND 64),
  reason_text TEXT NOT NULL DEFAULT '' CHECK(length(reason_text) <= 120),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 250),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_stock_movements_product
ON owner_stock_movements(product_id, sequence DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_stock_movements_no_update
BEFORE UPDATE ON owner_stock_movements
BEGIN
  SELECT RAISE(ABORT,'Owner stock movement is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_stock_movements_no_delete
BEFORE DELETE ON owner_stock_movements
BEGIN
  SELECT RAISE(ABORT,'Owner stock movement is immutable');
END;
