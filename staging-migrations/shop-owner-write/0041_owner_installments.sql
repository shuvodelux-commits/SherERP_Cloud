-- M06/M07 0041: Real D1 Installments / EMI Engine (Agreements, Schedules, Receipts, Events)
-- and Warranty Replacement FIFO COGS Ledger.
-- Strictly additive & idempotent on re-apply; preserves all existing V1/V2 tables & triggers.

CREATE TABLE IF NOT EXISTS owner_installment_agreements (
  agreement_id TEXT PRIMARY KEY CHECK(length(agreement_id) BETWEEN 4 AND 48),
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  invoice_id TEXT NOT NULL UNIQUE CHECK(length(invoice_id) BETWEEN 4 AND 48),
  customer_id TEXT NOT NULL CHECK(length(trim(customer_id)) > 0),
  customer_name TEXT NOT NULL DEFAULT '' CHECK(length(customer_name) <= 180),
  cash_total_paisa INTEGER NOT NULL CHECK(cash_total_paisa >= 0),
  markup_mode TEXT NOT NULL DEFAULT 'direct' CHECK(markup_mode IN ('direct','amount','percent')),
  markup_value_text TEXT NOT NULL DEFAULT '0' CHECK(length(markup_value_text) <= 40),
  markup_paisa INTEGER NOT NULL DEFAULT 0 CHECK(markup_paisa >= 0),
  agreement_total_paisa INTEGER NOT NULL CHECK(agreement_total_paisa >= 0),
  down_payment_paisa INTEGER NOT NULL DEFAULT 0 CHECK(down_payment_paisa >= 0),
  settlement_discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(settlement_discount_paisa >= 0),
  return_adjustment_paisa INTEGER NOT NULL DEFAULT 0 CHECK(return_adjustment_paisa >= 0),
  frequency TEXT NOT NULL DEFAULT 'Monthly' CHECK(frequency IN ('Monthly','Weekly')),
  first_due_date TEXT NOT NULL CHECK(length(first_due_date) = 10),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Settled','Voided')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  last_operation_id TEXT NOT NULL DEFAULT '' CHECK(length(last_operation_id) <= 64),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 500),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_installment_agreements_customer
  ON owner_installment_agreements(customer_id, status, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_installment_agreements_status
  ON owner_installment_agreements(status, updated_at_ms DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_installment_schedules (
  schedule_id TEXT PRIMARY KEY CHECK(length(schedule_id) BETWEEN 4 AND 48),
  agreement_id TEXT NOT NULL REFERENCES owner_installment_agreements(agreement_id) ON DELETE CASCADE,
  seq_no INTEGER NOT NULL CHECK(seq_no BETWEEN 1 AND 120),
  due_date TEXT NOT NULL CHECK(length(due_date) = 10),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa >= 0),
  paid_paisa INTEGER NOT NULL DEFAULT 0 CHECK(paid_paisa >= 0 AND paid_paisa <= amount_paisa),
  edited_amount INTEGER NOT NULL DEFAULT 0 CHECK(edited_amount IN (0, 1)),
  edited_date INTEGER NOT NULL DEFAULT 0 CHECK(edited_date IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'Unpaid'
    CHECK(status IN ('Unpaid','Partial','Paid','Waived','Adjusted','Voided')),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  UNIQUE(agreement_id, seq_no)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_installment_schedules_agr
  ON owner_installment_schedules(agreement_id, seq_no ASC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_installment_receipts (
  receipt_id TEXT PRIMARY KEY CHECK(length(receipt_id) BETWEEN 4 AND 48),
  agreement_id TEXT NOT NULL REFERENCES owner_installment_agreements(agreement_id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL UNIQUE CHECK(length(operation_id) BETWEEN 8 AND 64),
  paid_date TEXT NOT NULL CHECK(length(paid_date) = 10),
  method TEXT NOT NULL CHECK(method IN ('Cash','Bank','Mobile Banking','Cheque')),
  bank_account_id TEXT NOT NULL DEFAULT '' CHECK(length(bank_account_id) <= 48),
  cheque_id TEXT NOT NULL DEFAULT '' CHECK(length(cheque_id) <= 48),
  amount_paisa INTEGER NOT NULL CHECK(amount_paisa > 0),
  allocations_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(allocations_json)),
  status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Reversed')),
  reversal_reason TEXT NOT NULL DEFAULT '' CHECK(length(reversal_reason) <= 300),
  notes_text TEXT NOT NULL DEFAULT '' CHECK(length(notes_text) <= 400),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_installment_receipts_agr
  ON owner_installment_receipts(agreement_id, status, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_installment_receipts_cheque
  ON owner_installment_receipts(cheque_id) WHERE cheque_id <> '';
-- next statement
CREATE TABLE IF NOT EXISTS owner_installment_events (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) BETWEEN 4 AND 48),
  agreement_id TEXT NOT NULL REFERENCES owner_installment_agreements(agreement_id) ON DELETE CASCADE,
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  event_type TEXT NOT NULL
    CHECK(event_type IN ('SCHEDULE_REVISION','EARLY_SETTLEMENT','RETURN_ADJUSTMENT','RECEIPT_REVERSAL','CHEQUE_BOUNCE')),
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json)),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 300),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_installment_events_agr
  ON owner_installment_events(agreement_id, created_at_ms DESC);
-- next statement
CREATE TABLE IF NOT EXISTS owner_warranty_replacements (
  replacement_id TEXT PRIMARY KEY CHECK(length(replacement_id) BETWEEN 4 AND 48),
  case_id TEXT NOT NULL CHECK(length(trim(case_id)) > 0),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  product_id TEXT NOT NULL CHECK(length(trim(product_id)) > 0),
  lot_origin TEXT NOT NULL CHECK(lot_origin IN ('v1','v2','fallback')),
  lot_sequence INTEGER NOT NULL DEFAULT 0 CHECK(lot_sequence >= 0),
  qty_micro INTEGER NOT NULL CHECK(qty_micro > 0),
  cogs_paisa INTEGER NOT NULL DEFAULT 0 CHECK(cogs_paisa >= 0),
  actor_id TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_warranty_replacements_case
  ON owner_warranty_replacements(case_id, created_at_ms DESC);
