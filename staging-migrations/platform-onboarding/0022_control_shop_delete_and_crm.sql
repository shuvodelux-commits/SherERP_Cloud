-- M15-W1: Two-Stage Safe Shop Delete / Pool D1 Recycle, Demo+Trial CRM Leads,
-- Append-Only CRM Activities, Per-Admin In-App Notifications & Outreach Templates (Issue #1195).
-- Numbered Control D1 migration; STRICT tables, PRAGMA foreign_keys = ON safe.

-- 1. Two-Stage Shop Lifecycle (ACTIVE -> SOFT_DELETED -> PURGED; no SQL DELETE; PURGED is irreversible)
CREATE TABLE IF NOT EXISTS saas_shop_lifecycle (
  shop_id TEXT PRIMARY KEY
    REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT
    CHECK(length(shop_id) = 36),
  state TEXT NOT NULL DEFAULT 'ACTIVE'
    CHECK(state IN ('ACTIVE', 'SOFT_DELETED', 'PURGED')),
  deleted_at_ms INTEGER CHECK(deleted_at_ms IS NULL OR deleted_at_ms > 0),
  deleted_by_subject TEXT CHECK(deleted_by_subject IS NULL OR length(trim(deleted_by_subject)) BETWEEN 1 AND 255),
  delete_reason TEXT NOT NULL DEFAULT '' CHECK(length(delete_reason) <= 250),
  restored_at_ms INTEGER CHECK(restored_at_ms IS NULL OR restored_at_ms > 0),
  restored_by_subject TEXT CHECK(restored_by_subject IS NULL OR length(trim(restored_by_subject)) BETWEEN 1 AND 255),
  purged_at_ms INTEGER CHECK(purged_at_ms IS NULL OR purged_at_ms > 0),
  purged_by_subject TEXT CHECK(purged_by_subject IS NULL OR length(trim(purged_by_subject)) BETWEEN 1 AND 255),
  purge_reason TEXT NOT NULL DEFAULT '' CHECK(length(purge_reason) <= 250),
  released_binding_key TEXT CHECK(released_binding_key IS NULL OR length(trim(released_binding_key)) BETWEEN 1 AND 64),
  released_database_id TEXT CHECK(released_database_id IS NULL OR length(released_database_id) = 36),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0),
  CHECK(state <> 'SOFT_DELETED' OR (deleted_at_ms IS NOT NULL AND deleted_by_subject IS NOT NULL)),
  CHECK(state <> 'PURGED' OR (purged_at_ms IS NOT NULL AND purged_by_subject IS NOT NULL))
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_shop_lifecycle_state_updated
  ON saas_shop_lifecycle(state, updated_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_shop_lifecycle_no_delete
BEFORE DELETE ON saas_shop_lifecycle
BEGIN
  SELECT RAISE(ABORT, 'shop lifecycle history is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_shop_lifecycle_no_revert_purged
BEFORE UPDATE ON saas_shop_lifecycle
WHEN OLD.state = 'PURGED'
BEGIN
  SELECT RAISE(ABORT, 'purged shop lifecycle state is irreversible');
END;
-- next statement

-- 2. Safe Table Rebuild of platform_shop_bindings & platform_shop_provisioning
-- Converts table-level UNIQUE(database_id) / UNIQUE(binding_key) into partial unique indexes
-- (WHERE released_at_ms IS NULL) so purged pool D1 slots can be safely recycled while keeping
-- platform_shop_reservations and historical shop records 100% immutable.
PRAGMA foreign_keys = OFF;
-- next statement
PRAGMA defer_foreign_keys = ON;
-- next statement
DROP TRIGGER IF EXISTS platform_shop_provisioning_ready;
-- next statement
DROP TABLE IF EXISTS platform_shop_bindings_v22;
-- next statement
CREATE TABLE platform_shop_bindings_v22 (
  shop_id TEXT PRIMARY KEY NOT NULL REFERENCES platform_shop_reservations(shop_id),
  database_id TEXT NOT NULL CHECK(length(database_id) = 36),
  database_marker TEXT NOT NULL UNIQUE CHECK(length(database_marker) = 36),
  verified_by_subject TEXT NOT NULL CHECK(length(verified_by_subject) BETWEEN 1 AND 255),
  verified_at_ms INTEGER NOT NULL CHECK(verified_at_ms > 0),
  released_at_ms INTEGER CHECK(released_at_ms IS NULL OR released_at_ms > 0),
  released_reason TEXT NOT NULL DEFAULT '' CHECK(length(released_reason) <= 250)
) STRICT;
-- next statement
INSERT INTO platform_shop_bindings_v22(
  shop_id, database_id, database_marker, verified_by_subject, verified_at_ms, released_at_ms, released_reason
)
SELECT shop_id, database_id, database_marker, verified_by_subject, verified_at_ms, NULL, ''
FROM platform_shop_bindings;
-- next statement
DROP TABLE platform_shop_bindings;
-- next statement
ALTER TABLE platform_shop_bindings_v22 RENAME TO platform_shop_bindings;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_shop_bindings_active_database_id
  ON platform_shop_bindings(database_id)
  WHERE released_at_ms IS NULL;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_bindings_no_replace
BEFORE INSERT ON platform_shop_bindings
WHEN EXISTS(
  SELECT 1 FROM platform_shop_bindings
  WHERE shop_id = NEW.shop_id
     OR (database_id = NEW.database_id AND released_at_ms IS NULL)
     OR database_marker = NEW.database_marker
)
BEGIN
  SELECT RAISE(ABORT, 'shop binding verification is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_bindings_no_update
BEFORE UPDATE ON platform_shop_bindings
WHEN NOT (
  OLD.released_at_ms IS NULL
  AND NEW.released_at_ms IS NOT NULL
  AND NEW.shop_id = OLD.shop_id
  AND NEW.database_id = OLD.database_id
  AND NEW.database_marker = OLD.database_marker
  AND NEW.verified_by_subject = OLD.verified_by_subject
  AND NEW.verified_at_ms = OLD.verified_at_ms
  AND EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = OLD.shop_id AND lc.state = 'PURGED')
)
BEGIN
  SELECT RAISE(ABORT, 'shop binding verification is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_bindings_no_delete
BEFORE DELETE ON platform_shop_bindings
BEGIN
  SELECT RAISE(ABORT, 'shop binding verification is immutable');
END;
-- next statement
DROP TABLE IF EXISTS platform_shop_provisioning_v22;
-- next statement
CREATE TABLE platform_shop_provisioning_v22 (
  shop_id TEXT PRIMARY KEY REFERENCES platform_shop_reservations(shop_id),
  owner_email TEXT NOT NULL CHECK(length(owner_email) BETWEEN 11 AND 74 AND owner_email = lower(owner_email) AND owner_email LIKE '%@gmail.com'),
  database_marker TEXT NOT NULL UNIQUE CHECK(length(database_marker) = 36),
  stage TEXT NOT NULL CHECK(stage IN ('reserved', 'allocating', 'allocated', 'ready')),
  database_id TEXT CHECK(database_id IS NULL OR length(database_id) = 36),
  binding_key TEXT,
  allocation_evidence TEXT,
  failed_stage TEXT CHECK(failed_stage IS NULL OR failed_stage IN ('database-creation', 'binding-verification', 'schema-migrations', 'owner-readiness')),
  released_at_ms INTEGER CHECK(released_at_ms IS NULL OR released_at_ms > 0),
  released_reason TEXT NOT NULL DEFAULT '' CHECK(length(released_reason) <= 250),
  CHECK((stage IN ('allocated', 'ready')) = (database_id IS NOT NULL)),
  CHECK((database_id IS NULL) = (binding_key IS NULL) AND (database_id IS NULL) = (allocation_evidence IS NULL)),
  CHECK(stage <> 'ready' OR failed_stage IS NULL)
) STRICT;
-- next statement
INSERT INTO platform_shop_provisioning_v22(
  shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence, failed_stage, released_at_ms, released_reason
)
SELECT shop_id, owner_email, database_marker, stage, database_id, binding_key, allocation_evidence, failed_stage, NULL, ''
FROM platform_shop_provisioning;
-- next statement
DROP TABLE platform_shop_provisioning;
-- next statement
ALTER TABLE platform_shop_provisioning_v22 RENAME TO platform_shop_provisioning;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_shop_provisioning_active_database_id
  ON platform_shop_provisioning(database_id)
  WHERE database_id IS NOT NULL AND released_at_ms IS NULL;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_shop_provisioning_active_binding_key
  ON platform_shop_provisioning(binding_key)
  WHERE binding_key IS NOT NULL AND released_at_ms IS NULL;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_provisioning_no_replace
BEFORE INSERT ON platform_shop_provisioning
WHEN EXISTS(
  SELECT 1 FROM platform_shop_provisioning
  WHERE shop_id = NEW.shop_id
     OR database_marker = NEW.database_marker
     OR (NEW.database_id IS NOT NULL AND database_id = NEW.database_id AND released_at_ms IS NULL)
     OR (NEW.binding_key IS NOT NULL AND binding_key = NEW.binding_key AND released_at_ms IS NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'provisioning intent or receipt already exists');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_provisioning_immutable
BEFORE UPDATE ON platform_shop_provisioning
WHEN NOT (
  OLD.released_at_ms IS NULL
  AND NEW.released_at_ms IS NOT NULL
  AND NEW.shop_id = OLD.shop_id
  AND NEW.owner_email = OLD.owner_email
  AND NEW.database_marker = OLD.database_marker
  AND NEW.stage = OLD.stage
  AND NEW.database_id IS OLD.database_id
  AND NEW.binding_key IS OLD.binding_key
  AND NEW.allocation_evidence IS OLD.allocation_evidence
  AND NEW.failed_stage IS OLD.failed_stage
  AND EXISTS(SELECT 1 FROM saas_shop_lifecycle lc WHERE lc.shop_id = OLD.shop_id AND lc.state = 'PURGED')
)
AND (
  NEW.shop_id <> OLD.shop_id
  OR NEW.owner_email <> OLD.owner_email
  OR NEW.database_marker <> OLD.database_marker
  OR NEW.released_at_ms IS NOT OLD.released_at_ms
  OR NEW.released_reason <> OLD.released_reason
  OR (OLD.database_id IS NOT NULL AND (
    NEW.database_id IS NOT OLD.database_id
    OR NEW.binding_key IS NOT OLD.binding_key
    OR NEW.allocation_evidence IS NOT OLD.allocation_evidence
  ))
  OR OLD.stage = 'ready'
)
BEGIN
  SELECT RAISE(ABORT, 'provisioning intent or receipt is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_provisioning_no_delete
BEFORE DELETE ON platform_shop_provisioning
BEGIN
  SELECT RAISE(ABORT, 'provisioning history is immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS platform_shop_provisioning_ready
AFTER UPDATE OF stage ON platform_shop_provisioning
WHEN NEW.stage = 'ready'
BEGIN
  INSERT INTO platform_shop_bindings(shop_id, database_id, database_marker, verified_by_subject, verified_at_ms)
  SELECT NEW.shop_id, NEW.database_id, NEW.database_marker, created_by_subject, CAST(unixepoch('subsec') * 1000 AS INTEGER)
  FROM platform_shop_reservations WHERE shop_id = NEW.shop_id;
  INSERT INTO platform_owner_gmail_approvals(shop_id, email, approved_by_subject, approved_at_ms)
  SELECT NEW.shop_id, NEW.owner_email, created_by_subject, CAST(unixepoch('subsec') * 1000 AS INTEGER)
  FROM platform_shop_reservations WHERE shop_id = NEW.shop_id;
  SELECT RAISE(ABORT, 'provisioning approval incomplete') WHERE NOT EXISTS(
    SELECT 1 FROM platform_shop_bindings b JOIN platform_owner_gmail_approvals a ON a.shop_id = b.shop_id
    WHERE b.shop_id = NEW.shop_id AND b.database_id = NEW.database_id
      AND b.database_marker = NEW.database_marker AND a.email = NEW.owner_email
  );
END;
-- next statement
PRAGMA foreign_keys = ON;
-- next statement

-- 3. CRM Leads Pipeline (Auto-merged Demo + Trial + Manual leads)
CREATE TABLE IF NOT EXISTS saas_crm_leads (
  lead_id TEXT PRIMARY KEY CHECK(length(lead_id) = 36),
  source TEXT NOT NULL CHECK(source IN ('DEMO', 'TRIAL', 'MANUAL')),
  sources_seen_json TEXT NOT NULL DEFAULT '[]',
  stage TEXT NOT NULL DEFAULT 'NEW_LEAD'
    CHECK(stage IN (
      'NEW_LEAD',
      'CONTACTED',
      'DEMO_ACTIVE',
      'TRIAL_ACTIVE',
      'FOLLOW_UP',
      'NEGOTIATING',
      'CONVERTED_PAID',
      'LOST'
    )),
  shop_name TEXT NOT NULL CHECK(length(trim(shop_name)) BETWEEN 1 AND 120),
  owner_name TEXT NOT NULL DEFAULT '' CHECK(length(owner_name) <= 120),
  gmail TEXT CHECK(gmail IS NULL OR (length(gmail) BETWEEN 5 AND 128 AND gmail = lower(gmail))),
  canonical_gmail TEXT CHECK(canonical_gmail IS NULL OR (length(canonical_gmail) BETWEEN 5 AND 128 AND canonical_gmail = lower(canonical_gmail))),
  mobile_key TEXT CHECK(
    mobile_key IS NULL OR (
      length(mobile_key) = 11
      AND substr(mobile_key, 1, 2) = '01'
      AND substr(mobile_key, 3, 1) BETWEEN '3' AND '9'
      AND mobile_key NOT GLOB '*[^0-9]*'
    )
  ),
  whatsapp_number TEXT NOT NULL DEFAULT '' CHECK(length(whatsapp_number) <= 24),
  business_category TEXT NOT NULL DEFAULT '' CHECK(length(business_category) <= 64),
  district TEXT NOT NULL DEFAULT '' CHECK(length(district) <= 80),
  target_plan TEXT NOT NULL DEFAULT '' CHECK(length(target_plan) <= 32),
  demo_verified_at_ms INTEGER CHECK(demo_verified_at_ms IS NULL OR demo_verified_at_ms > 0),
  demo_last_visit_ms INTEGER CHECK(demo_last_visit_ms IS NULL OR demo_last_visit_ms > 0),
  demo_visit_count INTEGER NOT NULL DEFAULT 0 CHECK(demo_visit_count >= 0),
  signup_id TEXT CHECK(signup_id IS NULL OR length(signup_id) = 36),
  shop_id TEXT CHECK(shop_id IS NULL OR length(shop_id) = 36),
  next_followup_at_ms INTEGER CHECK(next_followup_at_ms IS NULL OR next_followup_at_ms > 0),
  last_contacted_at_ms INTEGER CHECK(last_contacted_at_ms IS NULL OR last_contacted_at_ms > 0),
  last_contact_channel TEXT CHECK(last_contact_channel IS NULL OR last_contact_channel IN ('CALL', 'WHATSAPP', 'SMS', 'NOTE')),
  notes_summary TEXT NOT NULL DEFAULT '' CHECK(length(notes_summary) <= 2000),
  assigned_admin_id TEXT CHECK(assigned_admin_id IS NULL OR length(trim(assigned_admin_id)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_crm_leads_canonical_gmail
  ON saas_crm_leads(canonical_gmail)
  WHERE canonical_gmail IS NOT NULL;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_crm_leads_mobile_key
  ON saas_crm_leads(mobile_key)
  WHERE mobile_key IS NOT NULL;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_crm_leads_stage_updated
  ON saas_crm_leads(stage, updated_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_crm_leads_followup
  ON saas_crm_leads(next_followup_at_ms)
  WHERE next_followup_at_ms IS NOT NULL;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_crm_leads_shop_id
  ON saas_crm_leads(shop_id)
  WHERE shop_id IS NOT NULL;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_crm_leads_no_delete
BEFORE DELETE ON saas_crm_leads
BEGIN
  SELECT RAISE(ABORT, 'crm leads cannot be hard deleted');
END;
-- next statement

-- 4. Append-Only Immutable CRM Activity Log
CREATE TABLE IF NOT EXISTS saas_crm_activities (
  activity_id TEXT PRIMARY KEY CHECK(length(activity_id) = 36),
  lead_id TEXT NOT NULL REFERENCES saas_crm_leads(lead_id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK(channel IN ('CALL', 'WHATSAPP', 'SMS', 'NOTE', 'STAGE_CHANGE', 'SYSTEM_EVENT')),
  outcome TEXT NOT NULL DEFAULT 'NONE'
    CHECK(outcome IN ('ANSWERED', 'NO_ANSWER', 'BUSY', 'CALLBACK', 'INTERESTED', 'NOT_INTERESTED', 'SENT', 'NONE')),
  message_preview TEXT NOT NULL DEFAULT '' CHECK(length(message_preview) <= 1000),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note) <= 2000),
  next_followup_at_ms INTEGER CHECK(next_followup_at_ms IS NULL OR next_followup_at_ms > 0),
  actor_id TEXT NOT NULL CHECK(length(trim(actor_id)) BETWEEN 1 AND 255),
  actor_name TEXT NOT NULL DEFAULT '' CHECK(length(actor_name) <= 120),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_crm_activities_lead_time
  ON saas_crm_activities(lead_id, created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_crm_activities_no_update
BEFORE UPDATE ON saas_crm_activities
BEGIN
  SELECT RAISE(ABORT, 'crm activities are immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_crm_activities_no_delete
BEFORE DELETE ON saas_crm_activities
BEGIN
  SELECT RAISE(ABORT, 'crm activities are immutable');
END;
-- next statement

-- 5. Per-Admin In-App Notifications (Zero Email Alerts)
CREATE TABLE IF NOT EXISTS saas_admin_notifications (
  notification_id TEXT PRIMARY KEY CHECK(length(notification_id) = 36),
  dedupe_key TEXT NOT NULL UNIQUE CHECK(length(trim(dedupe_key)) BETWEEN 1 AND 180),
  kind TEXT NOT NULL CHECK(kind IN ('NEW_DEMO_LEAD', 'NEW_TRIAL_SIGNUP', 'FOLLOWUP_DUE')),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 160),
  title_bn TEXT NOT NULL DEFAULT '' CHECK(length(title_bn) <= 160),
  body TEXT NOT NULL DEFAULT '' CHECK(length(body) <= 500),
  shop_name TEXT NOT NULL DEFAULT '' CHECK(length(shop_name) <= 120),
  mobile_key TEXT,
  gmail TEXT,
  lead_id TEXT REFERENCES saas_crm_leads(lead_id) ON DELETE RESTRICT,
  shop_id TEXT,
  signup_id TEXT,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_admin_notifications_created
  ON saas_admin_notifications(created_at_ms DESC);
-- next statement
CREATE TRIGGER IF NOT EXISTS trg_saas_admin_notifications_no_delete
BEFORE DELETE ON saas_admin_notifications
BEGIN
  SELECT RAISE(ABORT, 'admin notifications cannot be hard deleted');
END;
-- next statement

-- 6. Per-Admin Notification Read State (final sentinel table for CONTROL_D1_MIGRATIONS)
CREATE TABLE IF NOT EXISTS saas_admin_notification_reads (
  notification_id TEXT NOT NULL REFERENCES saas_admin_notifications(notification_id) ON DELETE RESTRICT,
  admin_subject TEXT NOT NULL CHECK(length(trim(admin_subject)) BETWEEN 1 AND 255),
  read_at_ms INTEGER NOT NULL CHECK(read_at_ms > 0),
  PRIMARY KEY (notification_id, admin_subject)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_admin_notification_reads_admin
  ON saas_admin_notification_reads(admin_subject, read_at_ms DESC);
-- next statement

-- 7. Seed Default Bilingual CRM Outreach Templates in saas_platform_settings
INSERT OR IGNORE INTO saas_platform_settings(key, value_json, updated_by_subject, updated_at_ms)
VALUES (
  'crm_outreach_templates',
  '[{"id":"tpl-demo-welcome","key":"demo_welcome","title":"Demo Welcome","titleBn":"ডেমো স্বাগতম","channel":"BOTH","bodyBn":"আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর জন্য HisabIQ ডেমো দেখার জন্য ধন্যবাদ! কোনো সাহায্য বা ফ্রি ট্রায়াল চালু করতে চাইলে রিপ্লাই করুন।","bodyEn":"Assalamu Alaikum {{ownerName}}, thank you for trying the HisabIQ demo for {{shopName}}! Reply here if you would like a quick walkthrough or free trial setup."},{"id":"tpl-trial-onboarding","key":"trial_onboarding","title":"Trial Onboarding","titleBn":"ট্রায়াল চালু ও গাইড","channel":"WHATSAPP","bodyBn":"আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর HisabIQ ফ্রি ট্রায়াল চালু হয়েছে। প্রোডাক্ট বা স্টক সেটআপে সাহায্য লাগলে জানাবেন।","bodyEn":"Assalamu Alaikum {{ownerName}}, your HisabIQ trial for {{shopName}} is live. Let us know if you need help setting up products, stock, or invoices."},{"id":"tpl-trial-expiring","key":"trial_expiring","title":"Trial Expiring Soon","titleBn":"ট্রায়াল শেষ হচ্ছে","channel":"BOTH","bodyBn":"আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর HisabIQ ট্রায়াল শিগগিরই শেষ হবে। নিরবচ্ছিন্ন হিসাব চালিয়ে যেতে পছন্দের প্ল্যান বেছে নিন।","bodyEn":"Assalamu Alaikum {{ownerName}}, your HisabIQ trial for {{shopName}} is ending soon. Pick a plan anytime to keep your POS and ledger running smoothly."},{"id":"tpl-followup-checkin","key":"followup_checkin","title":"Follow-Up Check-In","titleBn":"ফলো-আপ খোঁজখবর","channel":"WHATSAPP","bodyBn":"আসসালামু আলাইকুম {{ownerName}}, {{shopName}}-এর হিসাব-নিকাশে HisabIQ কেমন চলছে? কোনো প্রশ্ন থাকলে এখানে মেসেজ বা কল করতে পারেন।","bodyEn":"Assalamu Alaikum {{ownerName}}, checking in on how HisabIQ is working for {{shopName}}. Feel free to message or call us with any questions."}]',
  'system-seed',
  CAST(unixepoch('subsec') * 1000 AS INTEGER)
);
