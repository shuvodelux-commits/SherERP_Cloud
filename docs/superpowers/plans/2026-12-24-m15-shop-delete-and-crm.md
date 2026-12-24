# M15-W1 Implementation Plan: Two-Stage Safe Shop Delete / Pool Recycle & Demo/Trial CRM + Notifications Backend

- **Workstream:** M15-W1 (Backend Core + Control D1 `0022`)
- **Issue:** #1195 (paired with locked API contract in #1196 `M15-W2`)
- **Base:** `origin/main` (`05959fce`, immediately atop `dbb5a37f`)
- **Branch:** `feat/m15-w1-shop-delete-and-crm-backend`
- **Parallel Safety:** Exclusive ownership of backend, migration `0022`, deploy scripts, tests, and plan. Zero touches to `frontend/**`, `qa/**`, `docs/reviews/**`, `legacy/source/**`, `wrangler.preview.jsonc`, or `wrangler.demo.jsonc`.

## Architecture & Security Invariants

1. **Control D1 Migration `0022_control_shop_delete_and_crm.sql`:**
   - Adds `saas_shop_lifecycle` (`ACTIVE` | `SOFT_DELETED` | `PURGED`, immutable `no_delete` trigger, one-way `PURGED` lock trigger).
   - Safely rebuilds `platform_shop_bindings` and `platform_shop_provisioning` (preserving all existing rows and child foreign keys) to add `released_at_ms` + `released_reason`, converting `database_id` / `binding_key` uniqueness into partial unique indexes (`WHERE released_at_ms IS NULL`) and permitting a single one-way release update only when `saas_shop_lifecycle.state = 'PURGED'`. `platform_shop_reservations`, invoices, payments, refunds, and `saas_audit_log` remain 100% immutable.
   - Adds `saas_crm_leads` (with unique partial indexes on `canonical_gmail` and `mobile_key`), append-only `saas_crm_activities` (`no_update` + `no_delete`), `saas_admin_notifications` (deduped via `dedupe_key`), and per-admin `saas_admin_notification_reads` (final sentinel table).
   - Seeds bilingual `crm_outreach_templates` in `saas_platform_settings`.

2. **Two-Stage Shop Delete, Restore & Pool D1 Recycle (`SUPER_ADMIN` only):**
   - `POST /api/platform/saas/shops/delete`: Requires `shops.delete`, revokes Owner sessions/devices/PINs/write-grant claims and Shop D1 staff sessions when reachable, disables `platform_shop_owner_access`, sets `saas_shop_lifecycle.state = 'SOFT_DELETED'`, preserves sibling shops and multi-shop owner subscriptions (cancelling `saas_subscriptions` only when 0 active sibling shops remain), and returns `409 BILLING_WARNING_ACK_REQUIRED` if active paid subscription or pending payment exists and `acknowledgeBillingWarning !== true`.
   - `POST /api/platform/saas/shops/restore`: Allowed while `SOFT_DELETED`; re-enables `platform_shop_owner_access`, transitions lifecycle to `ACTIVE`, and marks `PLAN_FROZEN` if owner's plan max-shop cap would be exceeded.
   - `POST /api/platform/saas/shops/purge`: Requires `shops.purge`, `SOFT_DELETED` state, exact `confirmShopName`, live 6-digit Super Admin TOTP cross-surface replay-fenced via `deriveAdminTotpStepAuditUuid` (`action = 'SHOP_PURGE_AND_RELEASE'`, `target_id = shopId`, checked on every batch statement), hard-blocks `PLATFORM_PILOT_DB` (`403 PILOT_SHOP_PURGE_FORBIDDEN`), drops all triggers and tables in the target `SHOP_POOL_01..09` D1 so `bootstrapPoolShopDatabase()` can re-bootstrap it cleanly, and marks `platform_shop_provisioning` / `platform_shop_bindings` released (`released_at_ms`).
   - Re-signup unblock: `platform-signup-requests.ts` and `m03-public-signup-routes.ts` ignore `APPROVED` signups whose `shop_id` is `SOFT_DELETED` or `PURGED` in `saas_shop_lifecycle`.
   - Pool slot discovery: `shop-provisioning-router.ts` filters `released_at_ms IS NULL` in `listAvailablePoolSlots`.

3. **Demo + Trial Auto-Collect, MVP CRM & Per-Admin Notifications:**
   - `POST /api/platform/saas/crm/sync` (`crm.manage`): Reads `DEMO_DB.demo_access_leads` (when `DEMO_DB` bound) + `CONTROL_DB.platform_signup_requests` (+ `platform_signup_funnel_metadata`) + `saas_subscriptions`/`saas_payments`, auto-merges by canonical Gmail or 11-digit BD mobile into `saas_crm_leads`, auto-converts to `CONVERTED_PAID` when paid, and inserts deduped in-app notifications (`NEW_DEMO_LEAD`, `NEW_TRIAL_SIGNUP`, `FOLLOWUP_DUE`) with zero email alerts.
   - Full CRM CRUD & activity endpoints (`leads/list`, `leads/detail`, `leads/create`, `leads/update`, `activities/create`, `templates`, `templates/update`) + notifications (`notifications/list`, `notifications/mark-read`).
   - Additive fields on `shops/list`, `shops/detail`, `inbox`, plus automatic CRM lead conversion to `CONVERTED_PAID` on payment approval in `m14-saas-commerce.ts`.

4. **RBAC & Transport Boundaries:**
   - `shops.delete`, `shops.purge`: `SUPER_ADMIN` only.
   - `crm.read`: all 5 roles (`SUPER_ADMIN`, `OPS_ADMIN`, `BILLING_ADMIN`, `SUPPORT_AGENT`, `READ_ONLY_AUDITOR`).
   - `crm.manage`: `SUPER_ADMIN`, `OPS_ADMIN`, `SUPPORT_AGENT`.
   - `settings.manage` for `crm/templates/update`: `SUPER_ADMIN` only.
   - Strict erasable `.ts`, zero `.js` shims, every D1 handle in `src/db/**` literally named `db` and directly awaited, zero URL query strings, same-origin enforcement, server `Date.now()` only.

## Verification & TDD Plan
1. Write RED tests first in `tests/m15-shop-lifecycle.test.mjs`, `tests/m15-crm.test.mjs`, and `tests/m15-routes.test.mjs` and observe expected failures.
2. Implement backend modules and routes to turn all tests GREEN.
3. Run:
   - `npm run typecheck:worker`
   - `node scripts/audit-m03-run2-acceptance.mjs --check`
   - `node scripts/port-p0-inventory.mjs --check`
   - `TZ=UTC node --test tests/m15-*.test.mjs tests/m14-*.test.mjs`
