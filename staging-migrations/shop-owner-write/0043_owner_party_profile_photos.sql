-- M03/SB-RECEIPT-03 0043: Additive Party Profile Photos storage (STRICT, raster-only <= 96 KB).
-- Strictly additive and 100% idempotent on double-apply (create-only statements).
-- Fits Cloudflare Workers Free-plan D1 storage with zero R2 dependency.
CREATE TABLE IF NOT EXISTS owner_party_profile_photos (
  party_id TEXT PRIMARY KEY NOT NULL REFERENCES parties(party_id) ON DELETE RESTRICT,
  photo_data_url TEXT NOT NULL CHECK(length(photo_data_url) BETWEEN 24 AND 136000),
  mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 98304),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
