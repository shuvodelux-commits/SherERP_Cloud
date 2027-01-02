-- M14 Wave 3 0026: Additive & Idempotent Control D1 Feature Keys for Finance Loans, Bulk Payee Pay Due & Counter Cockpit
-- Preserves all custom admin toggles on saas_plans.features_json and reuses 0025 key 'parties.unified_7role' on PLUS.
CREATE TABLE IF NOT EXISTS saas_plan_feature_catalog (
  feature_key TEXT PRIMARY KEY CHECK(length(trim(feature_key)) > 0),
  min_plan_code TEXT NOT NULL CHECK(min_plan_code IN ('FREE','COUNTER','PRO','PLUS')),
  label_en TEXT NOT NULL CHECK(length(trim(label_en)) > 0),
  label_bn TEXT NOT NULL CHECK(length(trim(label_bn)) > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
INSERT OR IGNORE INTO saas_plan_feature_catalog (feature_key, min_plan_code, label_en, label_bn, updated_at_ms)
VALUES
  ('finance.loans', 'PRO', 'Finance Loans (Multi-Leg Edit & Reverse)', 'ফাইন্যান্স লোন (মাল্টি-লেগ এডিট ও রিভার্স)', 1798848000000),
  ('expenses.bulk_pay_due', 'PRO', 'Payee Bulk Pay Due Settlement', 'পেয়ি বাল্ক বকেয়া পরিশোধ', 1798848000000),
  ('counter.cockpit', 'PRO', 'Live Counter Daily Cash-Desk Cockpit', 'লাইভ কাউন্টার ডেইলি ক্যাশ-ডেস্ক ককপিট', 1798848000000),
  ('parties.unified_7role', 'PLUS', '7-Role Unified Party Combined Ledger', '৭-রোল ইউনিফাইড পার্টি কম্বাইন্ড লেজার', 1798848000000);
-- next statement
UPDATE saas_plans
SET features_json = json_insert(features_json, '$[#]', 'finance.loans')
WHERE code IN ('PRO', 'PLUS')
  AND json_valid(features_json)
  AND json_type(features_json) = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(features_json) WHERE value = 'finance.loans');
-- next statement
UPDATE saas_plans
SET features_json = json_insert(features_json, '$[#]', 'expenses.bulk_pay_due')
WHERE code IN ('PRO', 'PLUS')
  AND json_valid(features_json)
  AND json_type(features_json) = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(features_json) WHERE value = 'expenses.bulk_pay_due');
-- next statement
UPDATE saas_plans
SET features_json = json_insert(features_json, '$[#]', 'counter.cockpit')
WHERE code IN ('PRO', 'PLUS')
  AND json_valid(features_json)
  AND json_type(features_json) = 'array'
  AND NOT EXISTS (SELECT 1 FROM json_each(features_json) WHERE value = 'counter.cockpit');
