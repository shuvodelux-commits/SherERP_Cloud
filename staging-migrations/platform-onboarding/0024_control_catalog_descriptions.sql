-- M14 Catalog Enhancements: Short descriptions for SaaS Plans and Add-ons.
-- Additive, STRICT, 100% idempotent Control D1 migration; zero ALTER TABLE on existing tables.

CREATE TABLE IF NOT EXISTS saas_catalog_descriptions (
  entity TEXT NOT NULL CHECK(entity IN ('plan', 'addon')),
  code TEXT NOT NULL CHECK(length(trim(code)) BETWEEN 2 AND 48 AND code = upper(code)),
  description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 240),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  PRIMARY KEY (entity, code)
) STRICT;
