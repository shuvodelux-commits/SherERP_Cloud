-- M05/M07 0042: Purchase Extra Costs (Landed Costs), By-Value Line Cost Allocations,
-- Purchase Return Extensions (Due-First + Landed Cost Reversal Split), and Lot Cost Audit Events.
-- Strictly additive, STRICT, and 100% idempotent on re-apply (zero ALTER TABLE / DROP).

CREATE TABLE IF NOT EXISTS owner_v2_purchase_extra_costs (
  cost_id TEXT PRIMARY KEY CHECK(length(cost_id) BETWEEN 4 AND 48),
  purchase_sequence INTEGER NOT NULL CHECK(purchase_sequence BETWEEN 1 AND 9007199254740991),
  purchase_id TEXT NOT NULL CHECK(length(purchase_id) BETWEEN 4 AND 48),
  category TEXT NOT NULL CHECK(category IN ('Transport','Labour','Delivery','Other')),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  method TEXT NOT NULL CHECK(method IN ('Cash','Bank','Mobile Banking')),
  bank_account_id TEXT NOT NULL DEFAULT '' CHECK(length(bank_account_id) <= 48),
  payee_name TEXT NOT NULL DEFAULT '' CHECK(length(payee_name) <= 180),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 500),
  cash_entry_id TEXT NOT NULL DEFAULT '' CHECK(length(cash_entry_id) <= 48),
  bank_entry_id TEXT NOT NULL DEFAULT '' CHECK(length(bank_entry_id) <= 48),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Voided')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_purchase_extra_costs_pur
  ON owner_v2_purchase_extra_costs(purchase_sequence, status);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_purchase_extra_costs_pid
  ON owner_v2_purchase_extra_costs(purchase_id, status);
-- next statement
CREATE TABLE IF NOT EXISTS owner_v2_purchase_line_cost_allocations (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  purchase_sequence INTEGER NOT NULL CHECK(purchase_sequence BETWEEN 1 AND 9007199254740991),
  line_number INTEGER NOT NULL CHECK(line_number >= 1),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  qty_micro INTEGER NOT NULL CHECK(qty_micro > 0),
  base_subtotal_paisa INTEGER NOT NULL CHECK(base_subtotal_paisa >= 0),
  bill_discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(bill_discount_paisa >= 0),
  allocated_extra_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(allocated_extra_cost_paisa >= 0),
  landed_total_paisa INTEGER NOT NULL CHECK(landed_total_paisa >= 0),
  net_invoice_unit_paisa INTEGER NOT NULL CHECK(net_invoice_unit_paisa >= 0),
  effective_unit_cost_paisa INTEGER NOT NULL CHECK(effective_unit_cost_paisa >= 0),
  UNIQUE(purchase_sequence, line_number)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_v2_purchase_line_cost_prod
  ON owner_v2_purchase_line_cost_allocations(product_id, purchase_sequence);
-- next statement
CREATE TABLE IF NOT EXISTS owner_purchase_return_extensions (
  return_id TEXT PRIMARY KEY CHECK(length(return_id) BETWEEN 4 AND 48),
  purchase_id TEXT NOT NULL CHECK(length(purchase_id) BETWEEN 4 AND 48),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  due_reduced_paisa INTEGER NOT NULL DEFAULT 0 CHECK(due_reduced_paisa >= 0),
  excess_refund_paisa INTEGER NOT NULL DEFAULT 0 CHECK(excess_refund_paisa >= 0),
  supplier_invoice_credit_paisa INTEGER NOT NULL DEFAULT 0 CHECK(supplier_invoice_credit_paisa >= 0),
  landed_cost_reversed_paisa INTEGER NOT NULL DEFAULT 0 CHECK(landed_cost_reversed_paisa >= 0),
  landed_cost_refund_method TEXT NOT NULL DEFAULT ''
    CHECK(landed_cost_refund_method IN ('','Cash','Bank','Mobile Banking','Supplier')),
  landed_cost_bank_account_id TEXT NOT NULL DEFAULT '' CHECK(length(landed_cost_bank_account_id) <= 48),
  supplier_reimburses_landed_cost INTEGER NOT NULL DEFAULT 0 CHECK(supplier_reimburses_landed_cost IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Deleted')),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_purchase_return_ext_pur
  ON owner_purchase_return_extensions(purchase_id, status);
-- next statement
CREATE TABLE IF NOT EXISTS owner_lot_cost_audit_events (
  audit_id TEXT PRIMARY KEY CHECK(length(audit_id) BETWEEN 4 AND 48),
  lot_origin TEXT NOT NULL CHECK(lot_origin IN ('v1','v2')),
  lot_sequence INTEGER NOT NULL CHECK(lot_sequence BETWEEN 1 AND 9007199254740991),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  purchase_id TEXT NOT NULL DEFAULT '' CHECK(length(purchase_id) <= 48),
  old_unit_cost_paisa INTEGER NOT NULL CHECK(old_unit_cost_paisa >= 0),
  new_unit_cost_paisa INTEGER NOT NULL CHECK(new_unit_cost_paisa >= 0),
  remaining_micro INTEGER NOT NULL CHECK(remaining_micro >= 0),
  sold_micro INTEGER NOT NULL CHECK(sold_micro >= 0),
  cogs_variance_paisa INTEGER NOT NULL,
  reason_text TEXT NOT NULL CHECK(length(trim(reason_text)) BETWEEN 1 AND 500),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) > 0),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_lot_cost_audit_lot
  ON owner_lot_cost_audit_events(lot_origin, lot_sequence, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_lot_cost_audit_prod
  ON owner_lot_cost_audit_events(product_id, created_at_ms DESC);
