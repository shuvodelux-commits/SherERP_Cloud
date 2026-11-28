-- M03/ADR-008 Unified Owner Party profiles, non-legacy role links, and idempotent create receipts.
-- Additive, idempotent Shop D1 migration. Never touches party_legacy_links so legacy
-- Supplier/Customer CLEAN_SOURCE guards remain intact.
CREATE TABLE IF NOT EXISTS owner_party_profiles (
  party_id TEXT PRIMARY KEY NOT NULL REFERENCES parties(party_id) ON DELETE RESTRICT,
  name_bn TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE TABLE IF NOT EXISTS owner_party_role_links (
  party_id TEXT NOT NULL REFERENCES parties(party_id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK(role IN ('Vendor','Owner','Lender','Borrower','Payee')),
  source_id TEXT NOT NULL CHECK(length(trim(source_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  PRIMARY KEY (party_id, role),
  UNIQUE (role, source_id)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_party_role_links_source
ON owner_party_role_links(role, source_id);
-- next statement
CREATE TABLE IF NOT EXISTS owner_party_create_receipts (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 499999),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) = 36),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  intent_hash TEXT NOT NULL CHECK(length(intent_hash) = 64),
  party_id TEXT NOT NULL UNIQUE CHECK(length(trim(party_id)) > 0),
  source_ids_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(source_ids_json)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_party_create_receipts_no_update
BEFORE UPDATE ON owner_party_create_receipts
BEGIN SELECT RAISE(ABORT,'OWNER_PARTY_RECEIPT_IMMUTABLE'); END;
-- next statement
CREATE TRIGGER IF NOT EXISTS owner_party_create_receipts_no_delete
BEFORE DELETE ON owner_party_create_receipts
BEGIN SELECT RAISE(ABORT,'OWNER_PARTY_RECEIPT_IMMUTABLE'); END;
