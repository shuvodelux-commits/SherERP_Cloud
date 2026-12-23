-- M14-W1: Unified SaaS Control Center Core Schema, Multi-Shop Owner Accounts,
-- Granular Per-Shop Feature/Quota Grants, Commerce/Billing/Refunds/SMS Ledger,
-- Support Consent & TOTP Override Sessions, and Existing Shop Backfill.
-- Numbered Control D1 migration; STRICT tables, PRAGMA foreign_keys = ON safe.

-- 1. Owner Accounts (Multi-shop identity anchor)
CREATE TABLE IF NOT EXISTS saas_owner_accounts (
  owner_account_id TEXT PRIMARY KEY CHECK(length(owner_account_id) = 36),
  primary_email TEXT NOT NULL UNIQUE
    CHECK(length(primary_email) BETWEEN 11 AND 120 AND primary_email = lower(primary_email) AND primary_email LIKE '%@gmail.com'),
  google_subject TEXT,
  display_name TEXT NOT NULL DEFAULT '' CHECK(length(display_name) <= 120),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_owner_accounts_subject
  ON saas_owner_accounts(google_subject)
  WHERE google_subject IS NOT NULL;
-- next statement

-- 2. SaaS Plans + Initial Seeds (FREE, COUNTER, PRO, PLUS)
CREATE TABLE IF NOT EXISTS saas_plans (
  id TEXT PRIMARY KEY CHECK(length(trim(id)) BETWEEN 1 AND 64),
  code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) BETWEEN 2 AND 32 AND code = upper(code)),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
  price_minor INTEGER NOT NULL CHECK(price_minor >= 0),
  max_shops INTEGER NOT NULL DEFAULT 1 CHECK(max_shops BETWEEN 1 AND 100),
  max_users INTEGER NOT NULL DEFAULT 1 CHECK(max_users BETWEEN 1 AND 500),
  features_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'ARCHIVED')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
INSERT OR IGNORE INTO saas_plans(
  id, code, name, price_minor, max_shops, max_users, features_json, status, created_at_ms, updated_at_ms
) VALUES
  (
    'plan-free',
    'FREE',
    'Free',
    0,
    1,
    1,
    '["pos.basic","reports.sales_summary"]',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'plan-counter',
    'COUNTER',
    'Counter',
    19900,
    1,
    2,
    '["pos.basic","pos.receipt_print","reports.sales_summary","reports.stock","reports.due"]',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'plan-pro',
    'PRO',
    'Pro',
    39900,
    2,
    3,
    '["pos.basic","pos.receipt_print","invoices.premium","reports.sales_summary","reports.stock","reports.due","reports.profit","reports.daybook"]',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'plan-plus',
    'PLUS',
    'Plus',
    59900,
    3,
    5,
    '["pos.basic","pos.receipt_print","invoices.premium","reports.sales_summary","reports.stock","reports.due","reports.profit","reports.daybook","reports.balance_sheet","sms.gateway","backup.r2"]',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  );
-- next statement

-- 3. Owner-Account-Scoped Subscriptions
CREATE TABLE IF NOT EXISTS saas_subscriptions (
  owner_account_id TEXT PRIMARY KEY REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  plan_code TEXT NOT NULL REFERENCES saas_plans(code),
  status TEXT NOT NULL CHECK(status IN ('TRIAL', 'ACTIVE', 'GRACE', 'PAST_DUE', 'EXPIRED', 'SUSPENDED', 'CANCELLED')),
  starts_at_ms INTEGER NOT NULL CHECK(starts_at_ms > 0),
  ends_at_ms INTEGER CHECK(ends_at_ms IS NULL OR ends_at_ms > 0),
  grace_ends_at_ms INTEGER CHECK(grace_ends_at_ms IS NULL OR grace_ends_at_ms > 0),
  expiry_note TEXT NOT NULL DEFAULT '' CHECK(length(expiry_note) <= 250),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_subscriptions_status_ends
  ON saas_subscriptions(status, ends_at_ms);
-- next statement

-- 4. Per-Shop Billing State (PLAN_FROZEN separate from Security Freeze)
CREATE TABLE IF NOT EXISTS saas_shop_billing_state (
  shop_id TEXT PRIMARY KEY REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  billing_state TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(billing_state IN ('ACTIVE', 'PLAN_FROZEN')),
  legacy_full_access INTEGER NOT NULL DEFAULT 0 CHECK(legacy_full_access IN (0, 1)),
  frozen_reason TEXT NOT NULL DEFAULT '' CHECK(length(frozen_reason) <= 250),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_shop_billing_state_owner
  ON saas_shop_billing_state(owner_account_id, billing_state);
-- next statement

-- 5. Downgrade Freeze Swaps (SQL-enforced max 1/month Asia/Dhaka YYYY-MM per owner, immutable)
CREATE TABLE IF NOT EXISTS saas_shop_freeze_swaps (
  swap_id TEXT PRIMARY KEY CHECK(length(swap_id) = 36),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  dhaka_year_month TEXT NOT NULL CHECK(length(dhaka_year_month) = 7 AND dhaka_year_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  frozen_shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  unfrozen_shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  CHECK(frozen_shop_id <> unfrozen_shop_id),
  UNIQUE(owner_account_id, dhaka_year_month)
) STRICT;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_shop_freeze_swaps_no_update
BEFORE UPDATE ON saas_shop_freeze_swaps
BEGIN
  SELECT RAISE(ABORT, 'shop freeze swap history is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_shop_freeze_swaps_no_delete
BEFORE DELETE ON saas_shop_freeze_swaps
BEGIN
  SELECT RAISE(ABORT, 'shop freeze swap history is immutable');
END;
-- next statement

-- 6. SaaS Addons + Initial Seeds
CREATE TABLE IF NOT EXISTS saas_addons (
  id TEXT PRIMARY KEY CHECK(length(trim(id)) BETWEEN 1 AND 64),
  code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) BETWEEN 2 AND 48 AND code = upper(code)),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
  kind TEXT NOT NULL CHECK(kind IN ('FEATURE', 'SMS_PACK', 'USERS', 'SHOPS')),
  price_minor INTEGER NOT NULL CHECK(price_minor >= 0),
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE', 'ARCHIVED')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
INSERT OR IGNORE INTO saas_addons(
  id, code, name, kind, price_minor, payload_json, status, created_at_ms, updated_at_ms
) VALUES
  (
    'addon-sms-500',
    'SMS_500',
    'SMS Pack 500',
    'SMS_PACK',
    25000,
    '{"credits":500}',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'addon-sms-2000',
    'SMS_2000',
    'SMS Pack 2000',
    'SMS_PACK',
    85000,
    '{"credits":2000}',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'addon-reports-plus',
    'REPORTS_PLUS',
    'Reports Plus',
    'FEATURE',
    15000,
    '{"featureKey":"reports.profit","days":30}',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'addon-receipt-print-100',
    'RECEIPT_PRINT_100',
    'Receipt Print 100',
    'FEATURE',
    10000,
    '{"featureKey":"pos.receipt_print","usageLimit":100,"usagePeriod":"LIFETIME"}',
    'ACTIVE',
    CAST(unixepoch('subsec') * 1000 AS INTEGER),
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  );
-- next statement

-- 7. SaaS Offers / Discounts
CREATE TABLE IF NOT EXISTS saas_offers (
  id TEXT PRIMARY KEY CHECK(length(trim(id)) BETWEEN 1 AND 64),
  code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) BETWEEN 2 AND 48 AND code = upper(code)),
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
  discount_type TEXT NOT NULL CHECK(discount_type IN ('PERCENT', 'FIXED_MINOR')),
  discount_value INTEGER NOT NULL CHECK(discount_value > 0),
  valid_from_ms INTEGER,
  valid_to_ms INTEGER,
  max_redemptions INTEGER CHECK(max_redemptions IS NULL OR max_redemptions > 0),
  redemptions_count INTEGER NOT NULL DEFAULT 0 CHECK(redemptions_count >= 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED')),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  CHECK(max_redemptions IS NULL OR redemptions_count <= max_redemptions)
) STRICT;
-- next statement

-- 8. SaaS Invoices
CREATE TABLE IF NOT EXISTS saas_invoices (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  invoice_number TEXT NOT NULL UNIQUE,
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('PLAN_RENEWAL', 'PLAN_UPGRADE', 'ADDON', 'SMS_PACK', 'FEATURE_UNLOCK', 'MANUAL')),
  plan_code TEXT,
  addon_code TEXT,
  offer_code TEXT,
  months INTEGER NOT NULL DEFAULT 1 CHECK(months BETWEEN 1 AND 36),
  description TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'BDT' CHECK(currency = 'BDT'),
  status TEXT NOT NULL CHECK(status IN ('UNPAID', 'VERIFICATION_PENDING', 'PAID', 'VOID', 'REFUNDED')),
  due_date_ms INTEGER,
  paid_at_ms INTEGER,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_invoices_owner_created
  ON saas_invoices(owner_account_id, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_invoices_status_created
  ON saas_invoices(status, created_at_ms DESC);
-- next statement

-- 9. SaaS Payments (uppercase normalized trx_id + NOCASE partial unique index allows rejected TrxID re-submission)
CREATE TABLE IF NOT EXISTS saas_payments (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  payment_number TEXT NOT NULL UNIQUE,
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  invoice_id TEXT NOT NULL REFERENCES saas_invoices(id) ON DELETE RESTRICT,
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  method TEXT NOT NULL CHECK(method IN ('BKASH', 'NAGAD', 'ROCKET', 'BANK', 'MANUAL')),
  sender_number TEXT NOT NULL DEFAULT '',
  trx_id TEXT NOT NULL CHECK(length(trim(trx_id)) BETWEEN 3 AND 80 AND trx_id = upper(trim(trx_id))),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  reference_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('VERIFICATION_PENDING', 'APPROVED', 'REJECTED')),
  verified_by_subject TEXT,
  verified_at_ms INTEGER,
  rejection_reason TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_payments_method_trx_active
  ON saas_payments(method, trx_id COLLATE NOCASE)
  WHERE status <> 'REJECTED';
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_payments_status_created
  ON saas_payments(status, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_payments_invoice_created
  ON saas_payments(invoice_id, created_at_ms DESC);
-- next statement

-- 10. SaaS Refunds
CREATE TABLE IF NOT EXISTS saas_refunds (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  refund_number TEXT NOT NULL UNIQUE,
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  payment_id TEXT NOT NULL REFERENCES saas_payments(id) ON DELETE RESTRICT,
  invoice_id TEXT NOT NULL REFERENCES saas_invoices(id) ON DELETE RESTRICT,
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  method TEXT NOT NULL CHECK(method IN ('BKASH', 'NAGAD', 'ROCKET', 'BANK', 'MANUAL')),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 250),
  status TEXT NOT NULL CHECK(status IN ('REQUESTED', 'COMPLETED', 'REJECTED')),
  processed_by_subject TEXT,
  processed_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_refunds_payment_status
  ON saas_refunds(payment_id, status);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_refunds_status_created
  ON saas_refunds(status, created_at_ms DESC);
-- next statement

-- 11. Append-Only Immutable SMS Credit Ledger
CREATE TABLE IF NOT EXISTS saas_sms_ledger (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  operation_id TEXT UNIQUE CHECK(operation_id IS NULL OR length(operation_id) BETWEEN 8 AND 64),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  delta_credits INTEGER NOT NULL CHECK(delta_credits <> 0),
  balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('PURCHASE', 'GRANT', 'USAGE', 'ADJUSTMENT', 'REFUND')),
  reference_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_sms_ledger_owner_time
  ON saas_sms_ledger(owner_account_id, created_at_ms DESC, id DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_sms_ledger_no_update
BEFORE UPDATE ON saas_sms_ledger
BEGIN
  SELECT RAISE(ABORT, 'sms ledger is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_sms_ledger_no_delete
BEFORE DELETE ON saas_sms_ledger
BEGIN
  SELECT RAISE(ABORT, 'sms ledger is immutable');
END;
-- next statement

-- 12. Platform SaaS Settings + Seeds
CREATE TABLE IF NOT EXISTS saas_platform_settings (
  key TEXT PRIMARY KEY CHECK(length(trim(key)) BETWEEN 1 AND 64),
  value_json TEXT NOT NULL,
  updated_by_subject TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
INSERT OR IGNORE INTO saas_platform_settings(key, value_json, updated_by_subject, updated_at_ms) VALUES
  (
    'payment_channels',
    '{"bkash":{"enabled":true,"number":"","accountType":"Personal"},"nagad":{"enabled":true,"number":"","accountType":"Personal"},"rocket":{"enabled":false,"number":"","accountType":"Personal"},"bank":{"enabled":false,"bankName":"","accountName":"","accountNumber":"","branch":""}}',
    'system-seed',
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'default_trial_days',
    '14',
    'system-seed',
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'default_grace_days',
    '7',
    'system-seed',
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  ),
  (
    'support_contact',
    '{"phone":"","whatsapp":"","email":"","hours":"10:00-22:00 BST"}',
    'system-seed',
    CAST(unixepoch('subsec') * 1000 AS INTEGER)
  );
-- next statement

-- 13. Immutable SaaS Audit Log
CREATE TABLE IF NOT EXISTS saas_audit_log (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  actor_type TEXT NOT NULL CHECK(actor_type IN ('ADMIN', 'OWNER', 'SYSTEM')),
  actor_id TEXT NOT NULL,
  owner_account_id TEXT,
  shop_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_audit_log_time
  ON saas_audit_log(created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_audit_log_shop_time
  ON saas_audit_log(shop_id, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_audit_log_owner_time
  ON saas_audit_log(owner_account_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_audit_log_no_update
BEFORE UPDATE ON saas_audit_log
BEGIN
  SELECT RAISE(ABORT, 'saas audit log is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_audit_log_no_delete
BEFORE DELETE ON saas_audit_log
BEGIN
  SELECT RAISE(ABORT, 'saas audit log is immutable');
END;
-- next statement

-- 14. Support Access Consent Requests (30-min Owner approval window)
CREATE TABLE IF NOT EXISTS saas_support_access_requests (
  request_id TEXT PRIMARY KEY CHECK(length(request_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  owner_account_id TEXT REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  requested_by_subject TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 8 AND 250),
  status TEXT NOT NULL CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED', 'EXPIRED', 'CONSUMED')),
  requested_at_ms INTEGER NOT NULL CHECK(requested_at_ms > 0),
  request_expires_at_ms INTEGER NOT NULL CHECK(request_expires_at_ms > requested_at_ms),
  decided_at_ms INTEGER,
  approved_until_ms INTEGER,
  revoked_at_ms INTEGER
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_requests_shop_status
  ON saas_support_access_requests(shop_id, status, requested_at_ms DESC);
-- next statement

-- 15. Support Sessions (10m default, extendable +10/+15 up to 60m cap; TOTP override hidden from Owner)
CREATE TABLE IF NOT EXISTS saas_support_sessions (
  session_id TEXT PRIMARY KEY CHECK(length(session_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  request_id TEXT REFERENCES saas_support_access_requests(request_id) ON DELETE RESTRICT,
  access_mode TEXT NOT NULL CHECK(access_mode IN ('OWNER_APPROVED', 'SUPER_ADMIN_TOTP_OVERRIDE')),
  owner_visible INTEGER NOT NULL CHECK(owner_visible IN (0, 1)),
  actor_subject TEXT NOT NULL,
  admin_session_hash TEXT NOT NULL CHECK(length(admin_session_hash) = 64),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 8 AND 250),
  totp_otp_step INTEGER,
  started_at_ms INTEGER NOT NULL CHECK(started_at_ms > 0),
  expires_at_ms INTEGER NOT NULL,
  max_expires_at_ms INTEGER NOT NULL,
  extensions_count INTEGER NOT NULL DEFAULT 0 CHECK(extensions_count >= 0),
  ended_at_ms INTEGER,
  CHECK(expires_at_ms > started_at_ms AND expires_at_ms <= max_expires_at_ms AND max_expires_at_ms - started_at_ms <= 3600000),
  CHECK(
    (access_mode = 'OWNER_APPROVED' AND owner_visible = 1 AND request_id IS NOT NULL) OR
    (access_mode = 'SUPER_ADMIN_TOTP_OVERRIDE' AND owner_visible = 0 AND totp_otp_step IS NOT NULL)
  )
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_sessions_shop_start
  ON saas_support_sessions(shop_id, started_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_sessions_active
  ON saas_support_sessions(ended_at_ms, expires_at_ms);
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_support_sessions_totp_step
  ON saas_support_sessions(actor_subject, totp_otp_step)
  WHERE totp_otp_step IS NOT NULL;
-- next statement
CREATE TABLE IF NOT EXISTS saas_support_totp_attempts (
  attempt_id TEXT PRIMARY KEY CHECK(length(attempt_id) = 36),
  admin_session_hash TEXT NOT NULL CHECK(length(admin_session_hash) = 64),
  attempted_at_ms INTEGER NOT NULL CHECK(attempted_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_totp_attempts_session_time
  ON saas_support_totp_attempts(admin_session_hash, attempted_at_ms DESC);
-- next statement
CREATE TABLE IF NOT EXISTS saas_support_session_events (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) = 36),
  session_id TEXT NOT NULL REFERENCES saas_support_sessions(session_id) ON DELETE RESTRICT,
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK(event_type IN ('START', 'EXTEND', 'END', 'REVOKE')),
  owner_visible INTEGER NOT NULL CHECK(owner_visible IN (0, 1)),
  actor_subject TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_session_events_session
  ON saas_support_session_events(session_id, created_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_session_events_shop_vis
  ON saas_support_session_events(shop_id, owner_visible, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_support_session_events_no_update
BEFORE UPDATE ON saas_support_session_events
BEGIN
  SELECT RAISE(ABORT, 'support session audit is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_support_session_events_no_delete
BEFORE DELETE ON saas_support_session_events
BEGIN
  SELECT RAISE(ABORT, 'support session audit is immutable');
END;
-- next statement

-- 16. Immutable Feature Usage Receipts (1 unique invoice = 1 print credit)
CREATE TABLE IF NOT EXISTS saas_feature_usage_receipts (
  id TEXT PRIMARY KEY CHECK(length(id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(
    length(feature_key) BETWEEN 3 AND 64
    AND feature_key = lower(feature_key)
    AND feature_key LIKE '%.%'
    AND feature_key NOT GLOB '*[^a-z0-9._]*'
  ),
  reference_id TEXT NOT NULL CHECK(length(trim(reference_id)) BETWEEN 1 AND 128),
  period_key TEXT NOT NULL DEFAULT '' CHECK(length(period_key) <= 16),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  UNIQUE(shop_id, feature_key, reference_id)
) STRICT;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_feature_usage_receipts_no_update
BEFORE UPDATE ON saas_feature_usage_receipts
BEGIN
  SELECT RAISE(ABORT, 'feature usage receipt is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_feature_usage_receipts_no_delete
BEFORE DELETE ON saas_feature_usage_receipts
BEGIN
  SELECT RAISE(ABORT, 'feature usage receipt is immutable');
END;
-- next statement

-- 17. Lossless Row-Preserving Rebuild of platform_shop_feature_grants & events (widens feature_key CHECK; 100% lossless on re-apply)
--     Per-shop usage quota state and quota event metadata live in additive IF NOT EXISTS tables below so re-running 0019 never drops quota counters.
DROP TABLE IF EXISTS platform_shop_feature_grants_v19;
-- next statement
CREATE TABLE platform_shop_feature_grants_v19 (
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(
    length(feature_key) BETWEEN 3 AND 64
    AND feature_key = lower(feature_key)
    AND feature_key LIKE '%.%'
    AND feature_key NOT GLOB '*[^a-z0-9._]*'
  ),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  grant_type TEXT NOT NULL DEFAULT 'GRANT' CHECK(grant_type IN ('GRANT', 'TRIAL', 'PLAN')),
  expires_at_ms INTEGER CHECK(expires_at_ms IS NULL OR expires_at_ms > 0),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 250),
  granted_by TEXT NOT NULL CHECK(length(trim(granted_by)) BETWEEN 1 AND 255),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  PRIMARY KEY (shop_id, feature_key)
) STRICT;
-- next statement
INSERT INTO platform_shop_feature_grants_v19(
  shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms
)
SELECT shop_id, feature_key, enabled, grant_type, expires_at_ms, reason, granted_by, updated_at_ms
FROM platform_shop_feature_grants;
-- next statement
DROP TABLE platform_shop_feature_grants;
-- next statement
ALTER TABLE platform_shop_feature_grants_v19 RENAME TO platform_shop_feature_grants;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_shop_feature_grants_feature
  ON platform_shop_feature_grants(feature_key, enabled, expires_at_ms);
-- next statement
DROP TABLE IF EXISTS platform_shop_feature_grant_events_v19;
-- next statement
CREATE TABLE platform_shop_feature_grant_events_v19 (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(
    length(feature_key) BETWEEN 3 AND 64
    AND feature_key = lower(feature_key)
    AND feature_key LIKE '%.%'
    AND feature_key NOT GLOB '*[^a-z0-9._]*'
  ),
  action TEXT NOT NULL CHECK(action IN ('GRANT', 'REVOKE')),
  grant_type TEXT NOT NULL DEFAULT 'GRANT' CHECK(grant_type IN ('GRANT', 'TRIAL', 'PLAN')),
  expires_at_ms INTEGER CHECK(expires_at_ms IS NULL OR expires_at_ms > 0),
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 255),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 250),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
INSERT INTO platform_shop_feature_grant_events_v19(
  event_id, shop_id, feature_key, action, grant_type, expires_at_ms, actor_subject, reason, created_at_ms
)
SELECT event_id, shop_id, feature_key, action, grant_type, expires_at_ms, actor_subject, reason, created_at_ms
FROM platform_shop_feature_grant_events;
-- next statement
DROP TABLE platform_shop_feature_grant_events;
-- next statement
ALTER TABLE platform_shop_feature_grant_events_v19 RENAME TO platform_shop_feature_grant_events;
-- next statement
CREATE INDEX IF NOT EXISTS idx_platform_shop_feature_grant_events_shop
  ON platform_shop_feature_grant_events(shop_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_feature_grant_events_no_update
BEFORE UPDATE ON platform_shop_feature_grant_events
BEGIN
  SELECT RAISE(ABORT, 'shop feature grant audit is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_feature_grant_events_no_delete
BEFORE DELETE ON platform_shop_feature_grant_events
BEGIN
  SELECT RAISE(ABORT, 'shop feature grant audit is immutable');
END;
-- next statement
CREATE TABLE IF NOT EXISTS saas_shop_feature_quotas (
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(
    length(feature_key) BETWEEN 3 AND 64
    AND feature_key = lower(feature_key)
    AND feature_key LIKE '%.%'
    AND feature_key NOT GLOB '*[^a-z0-9._]*'
  ),
  usage_limit INTEGER CHECK(usage_limit IS NULL OR usage_limit >= 0),
  usage_used INTEGER NOT NULL DEFAULT 0 CHECK(usage_used >= 0),
  usage_period TEXT NOT NULL DEFAULT 'NONE' CHECK(usage_period IN ('NONE', 'LIFETIME', 'MONTHLY', 'DAILY')),
  usage_period_key TEXT NOT NULL DEFAULT '' CHECK(length(usage_period_key) <= 16),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  PRIMARY KEY (shop_id, feature_key)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_shop_feature_quotas_feature
  ON saas_shop_feature_quotas(feature_key, usage_period);
-- next statement
CREATE TABLE IF NOT EXISTS saas_shop_feature_quota_events (
  event_id TEXT PRIMARY KEY CHECK(length(event_id) = 36),
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  feature_key TEXT NOT NULL CHECK(
    length(feature_key) BETWEEN 3 AND 64
    AND feature_key = lower(feature_key)
    AND feature_key LIKE '%.%'
    AND feature_key NOT GLOB '*[^a-z0-9._]*'
  ),
  action TEXT NOT NULL CHECK(action IN ('GRANT', 'REVOKE')),
  usage_limit INTEGER CHECK(usage_limit IS NULL OR usage_limit >= 0),
  usage_period TEXT NOT NULL DEFAULT 'NONE' CHECK(usage_period IN ('NONE', 'LIFETIME', 'MONTHLY', 'DAILY')),
  actor_subject TEXT NOT NULL CHECK(length(trim(actor_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_shop_feature_quota_events_shop
  ON saas_shop_feature_quota_events(shop_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_shop_feature_quota_events_no_update
BEFORE UPDATE ON saas_shop_feature_quota_events
BEGIN
  SELECT RAISE(ABORT, 'shop feature quota audit is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_shop_feature_quota_events_no_delete
BEFORE DELETE ON saas_shop_feature_quota_events
BEGIN
  SELECT RAISE(ABORT, 'shop feature quota audit is immutable');
END;
-- next statement

-- 18. Backfill Existing Approved Shops -> PLUS / ACTIVE (no expiry, legacy_full_access=1)
INSERT OR IGNORE INTO saas_owner_accounts(
  owner_account_id, primary_email, google_subject, display_name, created_at_ms, updated_at_ms
)
SELECT
  lower(
    hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
    substr(hex(randomblob(2)), 2) || '-' ||
    substr('89ab', 1 + (abs(random()) % 4), 1) ||
    substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))
  ),
  resolved.primary_email,
  resolved.google_subject,
  resolved.display_name,
  resolved.created_at_ms,
  resolved.created_at_ms
FROM (
  SELECT
    lower(COALESCE(
      (SELECT ro.approved_email FROM platform_owner_recovery_overrides ro WHERE ro.shop_id = r.shop_id LIMIT 1),
      (SELECT ga.email FROM platform_owner_gmail_approvals ga WHERE ga.shop_id = r.shop_id LIMIT 1),
      (SELECT oi.identity_key FROM platform_owner_identities oi
        WHERE oi.shop_id = r.shop_id AND oi.identity_type = 'google_gmail' AND oi.status = 'Active'
        ORDER BY oi.created_at_ms DESC LIMIT 1),
      (SELECT pr.owner_email FROM platform_shop_provisioning pr WHERE pr.shop_id = r.shop_id LIMIT 1),
      'legacy-' || lower(r.shop_id) || '@gmail.com'
    )) AS primary_email,
    CASE
      WHEN EXISTS(SELECT 1 FROM platform_owner_recovery_overrides ro WHERE ro.shop_id = r.shop_id) THEN
        (SELECT CASE WHEN ro.status = 'ACTIVE' THEN ro.subject ELSE NULL END
          FROM platform_owner_recovery_overrides ro
          WHERE ro.shop_id = r.shop_id
          LIMIT 1)
      ELSE
        (SELECT fo.subject FROM platform_first_shop_owners fo WHERE fo.shop_id = r.shop_id LIMIT 1)
    END AS google_subject,
    r.display_name AS display_name,
    r.created_at_ms AS created_at_ms
  FROM platform_shop_reservations r
  ORDER BY r.created_at_ms ASC
) AS resolved;
-- next statement
INSERT OR IGNORE INTO saas_subscriptions(
  owner_account_id, plan_code, status, starts_at_ms, ends_at_ms, grace_ends_at_ms, expiry_note, updated_at_ms
)
SELECT
  oa.owner_account_id,
  'PLUS',
  'ACTIVE',
  oa.created_at_ms,
  NULL,
  NULL,
  'Legacy approved shop backfill',
  oa.updated_at_ms
FROM saas_owner_accounts oa;
-- next statement
INSERT OR IGNORE INTO saas_shop_billing_state(
  shop_id, owner_account_id, billing_state, legacy_full_access, frozen_reason, updated_at_ms
)
SELECT
  r.shop_id,
  oa.owner_account_id,
  'ACTIVE',
  1,
  '',
  r.created_at_ms
FROM platform_shop_reservations r
JOIN saas_owner_accounts oa
  ON oa.primary_email = lower(COALESCE(
    (SELECT ro.approved_email FROM platform_owner_recovery_overrides ro WHERE ro.shop_id = r.shop_id LIMIT 1),
    (SELECT ga.email FROM platform_owner_gmail_approvals ga WHERE ga.shop_id = r.shop_id LIMIT 1),
    (SELECT oi.identity_key FROM platform_owner_identities oi
      WHERE oi.shop_id = r.shop_id AND oi.identity_type = 'google_gmail' AND oi.status = 'Active'
      ORDER BY oi.created_at_ms DESC LIMIT 1),
    (SELECT pr.owner_email FROM platform_shop_provisioning pr WHERE pr.shop_id = r.shop_id LIMIT 1),
    'legacy-' || lower(r.shop_id) || '@gmail.com'
  ));
