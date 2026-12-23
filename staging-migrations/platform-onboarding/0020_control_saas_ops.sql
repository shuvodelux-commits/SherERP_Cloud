-- M14-W6: Secondary SaaS Operations Modules on Real Control D1 (Issue #1181)
-- Tables:
--   1. saas_support_tickets + immutable saas_support_ticket_messages
--   2. saas_announcements
--   3. saas_service_requests
--   4. saas_data_requests
--   5. saas_kb_articles
--   6. saas_sms_sender_requests (final sentinel table for CONTROL_D1_MIGRATIONS)
-- Numbered Control D1 migration; STRICT tables, PRAGMA foreign_keys = ON safe, 100% idempotent.

-- 1. Support Tickets
CREATE TABLE IF NOT EXISTS saas_support_tickets (
  ticket_id TEXT PRIMARY KEY CHECK(length(ticket_id) = 36),
  ticket_number TEXT NOT NULL UNIQUE CHECK(length(trim(ticket_number)) BETWEEN 4 AND 40),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  subject TEXT NOT NULL CHECK(length(trim(subject)) BETWEEN 3 AND 160),
  category TEXT NOT NULL DEFAULT 'GENERAL'
    CHECK(category IN ('GENERAL', 'BILLING_OR_SETUP', 'TECHNICAL', 'FEATURE_REQUEST', 'DATA_OR_BACKUP')),
  priority TEXT NOT NULL DEFAULT 'NORMAL'
    CHECK(priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK(status IN ('OPEN', 'IN_PROGRESS', 'WAITING_OWNER', 'RESOLVED', 'CLOSED')),
  created_by_actor TEXT NOT NULL CHECK(length(trim(created_by_actor)) BETWEEN 1 AND 128),
  assigned_admin TEXT NOT NULL DEFAULT '' CHECK(length(assigned_admin) <= 128),
  last_message_at_ms INTEGER NOT NULL CHECK(last_message_at_ms > 0),
  resolved_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_tickets_owner_updated
  ON saas_support_tickets(owner_account_id, updated_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_tickets_status_updated
  ON saas_support_tickets(status, updated_at_ms DESC);
-- next statement

-- 2. Immutable Support Ticket Messages (append-only; internal notes strictly hidden from Owners)
CREATE TABLE IF NOT EXISTS saas_support_ticket_messages (
  message_id TEXT PRIMARY KEY CHECK(length(message_id) = 36),
  ticket_id TEXT NOT NULL REFERENCES saas_support_tickets(ticket_id) ON DELETE RESTRICT,
  author_type TEXT NOT NULL CHECK(author_type IN ('OWNER', 'ADMIN', 'SYSTEM')),
  author_id TEXT NOT NULL CHECK(length(trim(author_id)) BETWEEN 1 AND 128),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 4000),
  is_internal INTEGER NOT NULL DEFAULT 0 CHECK(is_internal IN (0, 1)),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_support_ticket_messages_ticket_time
  ON saas_support_ticket_messages(ticket_id, created_at_ms ASC);
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_support_ticket_messages_no_update
BEFORE UPDATE ON saas_support_ticket_messages
BEGIN
  SELECT RAISE(ABORT, 'support ticket messages are immutable');
END;
-- next statement
CREATE TRIGGER IF NOT EXISTS saas_support_ticket_messages_no_delete
BEFORE DELETE ON saas_support_ticket_messages
BEGIN
  SELECT RAISE(ABORT, 'support ticket messages are immutable');
END;
-- next statement

-- 3. Platform Announcements
CREATE TABLE IF NOT EXISTS saas_announcements (
  announcement_id TEXT PRIMARY KEY CHECK(length(announcement_id) = 36),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 160),
  title_bn TEXT NOT NULL DEFAULT '' CHECK(length(title_bn) <= 160),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 3 AND 4000),
  body_bn TEXT NOT NULL DEFAULT '' CHECK(length(body_bn) <= 4000),
  audience TEXT NOT NULL DEFAULT 'ALL' CHECK(audience IN ('ALL', 'TRIAL', 'ACTIVE', 'EXPIRED')),
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK(severity IN ('INFO', 'WARNING', 'CRITICAL')),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  starts_at_ms INTEGER,
  ends_at_ms INTEGER,
  created_by_subject TEXT NOT NULL CHECK(length(trim(created_by_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_announcements_status_updated
  ON saas_announcements(status, updated_at_ms DESC);
-- next statement

-- 4. Concierge & Onboarding Service Requests
CREATE TABLE IF NOT EXISTS saas_service_requests (
  service_id TEXT PRIMARY KEY CHECK(length(service_id) = 36),
  service_number TEXT NOT NULL UNIQUE CHECK(length(trim(service_number)) BETWEEN 4 AND 40),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  service_type TEXT NOT NULL
    CHECK(service_type IN ('ONBOARDING', 'DATA_MIGRATION', 'CUSTOM_INVOICE', 'TRAINING', 'OTHER')),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 160),
  details TEXT NOT NULL DEFAULT '' CHECK(length(details) <= 2000),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK(status IN ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  resolution_note TEXT NOT NULL DEFAULT '' CHECK(length(resolution_note) <= 1000),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_service_requests_owner_updated
  ON saas_service_requests(owner_account_id, updated_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_service_requests_status_updated
  ON saas_service_requests(status, updated_at_ms DESC);
-- next statement

-- 5. Tenant Data Requests (Export / Backup / Retention tracking; zero automated deletes)
CREATE TABLE IF NOT EXISTS saas_data_requests (
  request_id TEXT PRIMARY KEY CHECK(length(request_id) = 36),
  request_number TEXT NOT NULL UNIQUE CHECK(length(trim(request_number)) BETWEEN 4 AND 40),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  request_type TEXT NOT NULL
    CHECK(request_type IN ('FULL_EXPORT', 'BACKUP_COPY', 'RETENTION_REVIEW', 'ACCOUNT_CLOSURE_INQUIRY')),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 3 AND 1000),
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK(status IN ('REQUESTED', 'IN_PROGRESS', 'FULFILLED', 'REJECTED')),
  resolution_note TEXT NOT NULL DEFAULT '' CHECK(length(resolution_note) <= 1000),
  handled_by_subject TEXT NOT NULL DEFAULT '' CHECK(length(handled_by_subject) <= 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_data_requests_owner_updated
  ON saas_data_requests(owner_account_id, updated_at_ms DESC);
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_data_requests_status_updated
  ON saas_data_requests(status, updated_at_ms DESC);
-- next statement

-- 6. Bilingual Knowledge Base Articles
CREATE TABLE IF NOT EXISTS saas_kb_articles (
  article_id TEXT PRIMARY KEY CHECK(length(article_id) = 36),
  slug TEXT NOT NULL UNIQUE
    CHECK(length(slug) BETWEEN 2 AND 96 AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*'),
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 3 AND 180),
  title_bn TEXT NOT NULL DEFAULT '' CHECK(length(title_bn) <= 180),
  category TEXT NOT NULL DEFAULT 'GENERAL'
    CHECK(category IN ('GENERAL', 'BILLING', 'POS_SALES', 'INVENTORY', 'BACKUP_SECURITY', 'SMS')),
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 3 AND 12000),
  body_bn TEXT NOT NULL DEFAULT '' CHECK(length(body_bn) <= 12000),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  updated_by_subject TEXT NOT NULL CHECK(length(trim(updated_by_subject)) BETWEEN 1 AND 255),
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_kb_articles_status_cat
  ON saas_kb_articles(status, category, updated_at_ms DESC);
-- next statement

-- 7. SMS Sender ID Approval Requests (final sentinel table for CONTROL_D1_MIGRATIONS)
CREATE TABLE IF NOT EXISTS saas_sms_sender_requests (
  request_id TEXT PRIMARY KEY CHECK(length(request_id) = 36),
  owner_account_id TEXT NOT NULL REFERENCES saas_owner_accounts(owner_account_id) ON DELETE RESTRICT,
  shop_id TEXT NOT NULL REFERENCES platform_shop_reservations(shop_id) ON DELETE RESTRICT,
  sender_id TEXT NOT NULL
    CHECK(length(sender_id) BETWEEN 3 AND 11 AND sender_id NOT GLOB '*[^A-Za-z0-9]*'),
  sample_message TEXT NOT NULL CHECK(length(trim(sample_message)) BETWEEN 3 AND 500),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
  decision_note TEXT NOT NULL DEFAULT '' CHECK(length(decision_note) <= 500),
  decided_by_subject TEXT NOT NULL DEFAULT '' CHECK(length(decided_by_subject) <= 255),
  decided_at_ms INTEGER,
  created_at_ms INTEGER NOT NULL CHECK(created_at_ms > 0),
  updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)
) STRICT;
-- next statement
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_sms_sender_active_mask
  ON saas_sms_sender_requests(owner_account_id, upper(sender_id))
  WHERE status IN ('PENDING', 'APPROVED');
-- next statement
CREATE INDEX IF NOT EXISTS idx_saas_sms_sender_status_updated
  ON saas_sms_sender_requests(status, updated_at_ms DESC);
