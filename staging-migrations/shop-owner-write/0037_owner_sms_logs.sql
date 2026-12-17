-- M09 0037: Owner SMS Alerts & Due/Loan Reminder Delivery Log.
-- Additive Shop D1 migration; idempotent on re-apply.
-- SMS gateway credentials remain exclusively in Cloudflare Worker secrets;
-- Shop D1 stores only non-secret preferences (`settings` key `HisabIQ SMS Config v1`)
-- and per-shop SMS outbox/delivery history below.

CREATE TABLE IF NOT EXISTS owner_sms_logs (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT CHECK(sequence BETWEEN 1 AND 9007199254740991),
  log_id TEXT NOT NULL UNIQUE CHECK(length(log_id) BETWEEN 8 AND 48),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  party_id TEXT NOT NULL DEFAULT '' CHECK(length(party_id) <= 64),
  party_name TEXT NOT NULL CHECK(length(trim(party_name)) BETWEEN 1 AND 180),
  party_role TEXT NOT NULL DEFAULT 'Customer'
    CHECK(party_role IN ('Customer','Borrower','Lender','Supplier','Vendor','Owner','Payee')),
  phone TEXT NOT NULL DEFAULT '' CHECK(length(phone) <= 24),
  alert_type TEXT NOT NULL DEFAULT 'customer_due'
    CHECK(alert_type IN (
      'customer_due','customer_overdue','borrower_due',
      'lender_repayment','supplier_payment','payment_received'
    )),
  language TEXT NOT NULL DEFAULT 'bn' CHECK(language IN ('bn','en')),
  message_text TEXT NOT NULL CHECK(length(trim(message_text)) BETWEEN 1 AND 800),
  segments INTEGER NOT NULL DEFAULT 1 CHECK(segments BETWEEN 1 AND 20),
  encoding TEXT NOT NULL DEFAULT 'UCS-2' CHECK(encoding IN ('GSM-7','UCS-2')),
  delivery_status TEXT NOT NULL DEFAULT 'queued_provider_pending'
    CHECK(delivery_status IN (
      'queued_provider_pending','sent_via_gateway','sent_via_phone','copied','failed'
    )),
  provider_id TEXT NOT NULL DEFAULT 'none' CHECK(length(provider_id) <= 32),
  provider_message_id TEXT NOT NULL DEFAULT '' CHECK(length(provider_message_id) <= 128),
  error_text TEXT NOT NULL DEFAULT '' CHECK(length(error_text) <= 240),
  actor_id TEXT NOT NULL DEFAULT '' CHECK(length(actor_id) <= 128),
  is_cleared INTEGER NOT NULL DEFAULT 0 CHECK(is_cleared IN (0, 1)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_sms_logs_active_time
  ON owner_sms_logs(is_cleared, created_at_ms DESC, sequence DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_owner_sms_logs_party
  ON owner_sms_logs(party_id, created_at_ms DESC);
