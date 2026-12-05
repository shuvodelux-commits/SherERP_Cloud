-- M05/M06 0036: Live Shop Tile Square-Feet (Sqft) Measurement Specs & Immutable
-- V2 Sale / Quotation Line Tile Snapshots.
-- Additive Shop D1 migration; idempotent on re-apply.
-- Preserves products.current_unit_revision = 0 and all existing triggers intact.

CREATE TABLE IF NOT EXISTS owner_product_tile_specs (
  product_id TEXT PRIMARY KEY REFERENCES products(product_id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  length_text TEXT NOT NULL CHECK(length(trim(length_text)) BETWEEN 1 AND 37),
  width_text TEXT NOT NULL CHECK(length(trim(width_text)) BETWEEN 1 AND 37),
  dimension_unit TEXT NOT NULL DEFAULT 'in' CHECK(dimension_unit IN ('in', 'cm', 'mm')),
  pieces_per_box INTEGER NOT NULL CHECK(pieces_per_box BETWEEN 1 AND 9007199254740991),
  box_unit_name TEXT NOT NULL DEFAULT 'Box' CHECK(length(trim(box_unit_name)) BETWEEN 1 AND 40),
  coverage_policy TEXT NOT NULL DEFAULT 'nominal' CHECK(coverage_policy IN ('nominal', 'manufacturer')),
  manufacturer_sqft_per_box_text TEXT NOT NULL DEFAULT '' CHECK(length(manufacturer_sqft_per_box_text) <= 37),
  default_fulfillment TEXT NOT NULL DEFAULT 'loose' CHECK(default_fulfillment IN ('loose', 'box-only')),
  selling_pricing_unit TEXT NOT NULL DEFAULT 'Sqft' CHECK(selling_pricing_unit IN ('Sqft', 'Box', 'Pcs')),
  purchase_pricing_unit TEXT NOT NULL DEFAULT 'Sqft' CHECK(purchase_pricing_unit IN ('Sqft', 'Box', 'Pcs')),
  selling_sqft_price_paisa INTEGER CHECK(selling_sqft_price_paisa IS NULL OR selling_sqft_price_paisa >= 0),
  purchase_sqft_price_paisa INTEGER CHECK(purchase_sqft_price_paisa IS NULL OR purchase_sqft_price_paisa >= 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms >= 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_sale_line_tiles (
  sale_sequence INTEGER NOT NULL,
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
  tile_snapshot_json TEXT NOT NULL CHECK(json_valid(tile_snapshot_json)),
  PRIMARY KEY(sale_sequence, line_number),
  FOREIGN KEY(sale_sequence, line_number)
    REFERENCES owner_v2_sale_lines(sale_sequence, line_number) ON DELETE CASCADE
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_quotation_line_tiles (
  quote_sequence INTEGER NOT NULL,
  line_number INTEGER NOT NULL CHECK(line_number BETWEEN 1 AND 100),
  tile_snapshot_json TEXT NOT NULL CHECK(json_valid(tile_snapshot_json)),
  PRIMARY KEY(quote_sequence, line_number),
  FOREIGN KEY(quote_sequence, line_number)
    REFERENCES owner_quotation_lines(quote_sequence, line_number) ON DELETE CASCADE
) STRICT;
