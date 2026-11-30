-- M07 Owner Returns additive secondary indexes for owner_return_batches and owner_purchase_returns.
-- Eliminates full table scans on invoice return ceilings, purchase return ceilings, supplier credit ledgers, and stock history.
-- Additive Shop D1 migration; idempotent on re-apply.
CREATE INDEX IF NOT EXISTS idx_owner_return_batches_invoice_status
  ON owner_return_batches(invoice_id, status, sequence);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_return_batches_status_time
  ON owner_return_batches(status, created_at_ms DESC, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_purchase_returns_purchase_status
  ON owner_purchase_returns(purchase_sequence, status, sequence);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_purchase_returns_supplier_status
  ON owner_purchase_returns(supplier_id, status, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_purchase_returns_status_time
  ON owner_purchase_returns(status, created_at_ms DESC, sequence DESC);
