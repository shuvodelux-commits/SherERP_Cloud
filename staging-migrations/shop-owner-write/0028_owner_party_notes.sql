-- M03/M01 Owner Party Notes (add, edit, delete persistent notes per Party).
-- Purely additive Shop D1 migration. Supports both unified PTY-500001+ parties
-- and standalone Vendor/Finance/Payee parties without touching legacy source tables.

CREATE TABLE IF NOT EXISTS owner_party_notes (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  note_id TEXT NOT NULL UNIQUE CHECK(length(trim(note_id)) BETWEEN 4 AND 48),
  party_id TEXT NOT NULL CHECK(length(trim(party_id)) BETWEEN 4 AND 40),
  role_scope TEXT NOT NULL DEFAULT '' CHECK(role_scope = '' OR role_scope IN ('Customer','Supplier','Vendor','Lender','Borrower','Payee','Owner')),
  note_text TEXT NOT NULL CHECK(length(trim(note_text)) BETWEEN 1 AND 500),
  note_date TEXT NOT NULL CHECK(length(note_date) = 10),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK(is_deleted IN (0, 1))
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_party_notes_party
ON owner_party_notes(party_id, is_deleted, sequence DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_customer_openings (
  customer_id TEXT PRIMARY KEY NOT NULL REFERENCES owner_customer_master(customer_id) ON DELETE RESTRICT,
  signed_opening_paisa INTEGER NOT NULL DEFAULT 0 CHECK(signed_opening_paisa BETWEEN -9007199254740991 AND 9007199254740991),
  as_of_date TEXT NOT NULL CHECK(length(as_of_date) = 10),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 250),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
