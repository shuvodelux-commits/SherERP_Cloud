-- Wave 1 · Lane 4: Additive Control D1 Migration for Dynamic 4-Plan Entitlements & Quotas.
-- Preserves canonical `saas_plans` codes (`FREE`, `COUNTER`, `PRO`, `PLUS`) from `0019_control_saas_core.sql`
-- without renaming or dropping any existing table or column. 100% idempotent on re-apply; STRICT.

CREATE TABLE IF NOT EXISTS saas_plan_quotas (
  plan_code TEXT PRIMARY KEY REFERENCES saas_plans(code) ON DELETE CASCADE,
  max_bank_accounts INTEGER CHECK(max_bank_accounts IS NULL OR max_bank_accounts >= 0),
  max_staff INTEGER CHECK(max_staff IS NULL OR max_staff >= 0),
  max_shops INTEGER CHECK(max_shops IS NULL OR max_shops >= 1),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
INSERT OR IGNORE INTO saas_plan_quotas(
  plan_code, max_bank_accounts, max_staff, max_shops, updated_at_ms
) VALUES
  ('FREE', 0, 0, 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  ('COUNTER', 2, 0, 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  ('PRO', NULL, 10, 2, CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  ('PLUS', NULL, NULL, NULL, CAST(unixepoch('subsec') * 1000 AS INTEGER));
-- next statement
UPDATE saas_plans
SET
  max_users = 1,
  features_json = '["pos.basic","reports.sales_summary"]',
  updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE code = 'FREE'
  AND features_json = '["pos.basic","reports.sales_summary"]';
-- next statement
UPDATE saas_plans
SET
  max_users = 1,
  features_json = '["pos.basic","pos.receipt_print","bank.accounts","settings.daily_essentials","reports.sales_summary","reports.stock","reports.due"]',
  updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE code = 'COUNTER'
  AND features_json = '["pos.basic","pos.receipt_print","reports.sales_summary","reports.stock","reports.due"]';
-- next statement
UPDATE saas_plans
SET
  max_users = 11,
  features_json = '["pos.basic","pos.receipt_print","bank.accounts","bank.transfers","settings.daily_essentials","settings.mfs_fee","settings.backdate_days","cheques.manage","returns.manage","vendors.manage","installments.manage","staff.rbac","print.design","invoices.premium","reports.sales_summary","reports.stock","reports.due","reports.profit","reports.daybook"]',
  updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE code = 'PRO'
  AND features_json = '["pos.basic","pos.receipt_print","invoices.premium","reports.sales_summary","reports.stock","reports.due","reports.profit","reports.daybook"]';
-- next statement
UPDATE saas_plans
SET
  max_users = 500,
  features_json = '["pos.basic","pos.receipt_print","bank.accounts","bank.transfers","settings.daily_essentials","settings.mfs_fee","settings.backdate_days","settings.lock_date","cheques.manage","returns.manage","vendors.manage","installments.manage","staff.rbac","print.design","invoices.premium","parties.unified_7role","parties.profile_photo","receipts.multi_role_balance","cash.reconciliation","cash.overdraft_owner","audit.log","sms.gateway","whatsapp.alerts","offline.sync","backup.r2","reports.sales_summary","reports.stock","reports.due","reports.profit","reports.daybook","reports.balance_sheet"]',
  updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
WHERE code = 'PLUS'
  AND features_json = '["pos.basic","pos.receipt_print","invoices.premium","reports.sales_summary","reports.stock","reports.due","reports.profit","reports.daybook","reports.balance_sheet","sms.gateway","backup.r2"]';
