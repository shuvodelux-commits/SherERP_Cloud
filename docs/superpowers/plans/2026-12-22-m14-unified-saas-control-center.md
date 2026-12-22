# M14 Unified SaaS Control Center & Tenant Portal — Locked Master Specification

**Date:** 2026-12-22
**Status:** Locked architecture across 7 waves (W1–W7, Issues `#1176`–`#1182`)
**Base `main` SHA:** `e329a17e563c2cb7345832e7e72230a9b87962b4`
**Source of business truth:** `Mohim_ERP@29aa4a5c7a7062a49e6bf4758beda3a8d62d9ff2` (unmodified)

## 1. Origin & Bundle Separation

- **Two isolated Workers & origins:**
  - `admin-hisabiq` (`dist-admin/`): Private Platform Control Center (Google + TOTP Super Admin auth, SaaS Billing/Catalog/Support/Ops UI built via `frontend/hisabiq-ui/vite.admin.config.ts` -> `dist-admin/control/`, plus bundled `/support/erp` read-only `owner-erp.html`).
  - `shererp` (`dist-owner/hisabiq/`): Merchant ERP + lightweight Owner Tenant Portal (`/app/subscription`, `/app/support`, embedded `TenantSettingsPage.tsx` tabs, Multi-Shop Switcher). Zero `/saas/*` Admin routes or `magic-saas` code in the merchant bundle (cleaned in W4).
- **UI shell reuse & legacy removal:** Reuse the existing `magic-saas` UI shell and Light + Dark design rules inside `vite.admin.config.ts` across W3/W6/W7. Hard-replace legacy `src/ui/platform-control-mvp-page.ts` in W3.
- **Asset auth & hardened CSP:** `/control` enforces `script-src 'self'; style-src 'self'` (no `'unsafe-inline'`); `/control/assets/*` requires an active Super Admin session cookie, skips the 20/min ingress rate limiter so static asset fetches never burn API quota, and responds with `Cache-Control: private, max-age=31536000, immutable`.
- **Preview & demo isolation:** Public `wrangler.preview.jsonc` stays D1-free with empty `previews: {}`; `wrangler.demo.jsonc` stays untouched and preview-safe.

## 2. Owner-Account Subscriptions, Multi-Shop & Granular Quotas

- **Owner-account-scoped billing:** `saas_owner_accounts` holds the owner identity (`primary_email`, optional `google_subject`). `saas_subscriptions` is scoped 1:1 to `owner_account_id`, referencing `saas_plans` (`FREE`, `COUNTER`, `PRO`, `PLUS`) with `max_shops`, `max_users`, and `features_json`.
- **Per-shop isolation:** Every business remains in its own isolated Shop D1 database (`PLATFORM_PILOT_DB` or `SHOP_POOL_01..09`). Owners may self-create additional shops within `max_shops` (W2/W4).
- **Downgrade `PLAN_FROZEN` & monthly swap:** When downgrading below active shop count, excess shops enter `saas_shop_billing_state.billing_state = 'PLAN_FROZEN'` (Read-Only + R2 backups remain accessible to Owner; Staff logins are blocked). Owners may swap one frozen/active shop pair **once per Asia/Dhaka calendar month (`YYYY-MM`)**, enforced in SQL via `UNIQUE(owner_account_id, dhaka_year_month)` and immutable triggers on `saas_shop_freeze_swaps`.
- **Granular per-shop feature, report & receipt-print quota overrides:** `platform_shop_feature_grants` and `platform_shop_feature_grant_events` are rebuilt losslessly in `0019` to widen `feature_key` beyond `'invoices.premium'` (supporting `reports.*`, `pos.receipt_print`, `invoices.premium`, etc.), while per-shop usage quotas (`usage_limit`, `usage_used`, `usage_period`, `usage_period_key`) and immutable quota history live in additive `saas_shop_feature_quotas` / `saas_shop_feature_quota_events` so re-applying `0019` never loses quota state. Receipt print consumption is deduplicated via immutable `saas_feature_usage_receipts` (`UNIQUE(shop_id, feature_key, reference_id)` so **1 unique invoice = 1 print credit**).
- **Backfill & new signup trials:** Existing approved shops in `platform_shop_reservations` backfill cleanly to `PLUS` / `ACTIVE` with `ends_at_ms = NULL` and `legacy_full_access = 1` (zero disruption to existing shops). Newly approved signups auto-start a `TRIAL` using `saas_platform_settings.default_trial_days` (default `14` days, `legacy_full_access = 0`).

## 3. Security Freeze vs Billing Lock & `402 SUBSCRIPTION_EXPIRED` Guard

- **Strict separation of locks:**
  - **Security Freeze** (`platform_shop_owner_access.enabled = 0`): Immediate security containment; fences active Shop D1 write grants and blocks all Owner & Staff login.
  - **Billing Lock** (`EXPIRED`, `SUSPENDED`, or shop `PLAN_FROZEN`): ERP becomes read-only for mutations (`HTTP 402 SUBSCRIPTION_EXPIRED` / `402 SHOP_PLAN_FROZEN`) while the Owner can still sign in, view/export/backup data, and pay via `/app/subscription`.
- **Allowed routes under `402 SUBSCRIPTION_EXPIRED`:** All `GET` reads, `POST` read-only `view` queries (classified via `m04-staff-rbac-policy.ts`), auth/logout, `/api/owner/portal/*`, R2 backup download/verify, and `cash-session/close`.

## 4. Commerce, Atomic CAS Payments, Refunds & SMS Credits

- **Atomic CAS payment verification:** `POST /api/platform/saas/payments/verify` uses SQL-atomic CAS guarded by `CURRENT_PLATFORM_ADMIN_FROM` and a unique per-attempt audit sentinel so concurrent double-verify succeeds at most once (`200` vs `409`).
- **Duplicate TrxID & rejected re-submission:** Partial unique index `UNIQUE(method, trx_id) WHERE status <> 'REJECTED'` blocks duplicate active submissions (`409`). Rejecting a payment flips `saas_invoices` back `VERIFICATION_PENDING -> UNPAID` and frees the TrxID so the Owner can re-submit corrected proof.
- **Early renewal stacking:** Approving a `PLAN_RENEWAL` / `PLAN_UPGRADE` stacks new days onto `ends_at_ms` whenever `ends_at_ms > nowMs`, computed atomically inside SQL.
- **Cumulative refund cap:** `saas_refunds` enforces at SQL insert and completion time that cumulative `REQUESTED + COMPLETED` refunds never exceed the approved `saas_payments.amount_minor` (`409` on breach).
- **Synchronous SMS credits:** `saas_sms_ledger` is append-only with immutable triggers and SQL-enforced `balance_after >= 0`. In W2, `mode='gateway'` SMS sends synchronously debit credits by segment count (`402` if insufficient) and atomically auto-refund on gateway failure.

## 5. Support Access, Owner Consent & Super Admin TOTP Emergency Override

- **Control D1 metadata only:** The Admin Shop Drawer (`POST /api/platform/saas/shops/detail`) reads **Control D1 metadata only** and never queries tenant Shop D1 databases directly.
- **Owner-approved support flow:** Support creates a request (`saas_support_access_requests`, 30-minute Owner approval window in `/app/support`, revocable at any time). Once `APPROVED`, support starts a session (`saas_support_sessions`, default **10 minutes**, extendable `+10` or `+15` minutes up to a **60-minute** hard cap from `started_at_ms`). Visible in the Owner support audit log (`owner_visible = 1`).
- **Super Admin TOTP emergency override:** Requires a live 6-digit TOTP code verified against the stored Admin factor (`readBrowserAdminFactorRecord` / `PLATFORM_TOTP_SECRET`) plus a mandatory audit reason. Works even on security-frozen shops. Marked `access_mode = 'SUPER_ADMIN_TOTP_OVERRIDE'`, `owner_visible = 0`, logged exclusively in immutable `saas_audit_log` and hidden from the Owner audit log.
- **W5 Assisted Non-Financial Edit boundary:** Strictly allowlisted non-financial Shop Settings, Invoice Studio/Profile, and Table Column View preferences only. Zero financial writes and zero delete operations even for Super Admin.

## 6. 7-Wave Rollout Roadmap (Issues `#1176`–`#1182`)

| Wave | Issue | Scope | Key Gate |
| --- | --- | --- | --- |
| **W1** | `#1176` | Control D1 `0019_control_saas_core.sql`, granular feature/quota grants, multi-shop accounts, Admin `/api/platform/saas/*` APIs behind `PLATFORM_SAAS_CONTROL_ENABLED` | Real SQLite/D1 tests, `typecheck:worker`, M03 Run2 await audit, owner review |
| **W2** | `#1177` | Owner Portal APIs (`/api/owner/portal/*`), multi-shop switcher & self-service create, downgrade freeze/monthly swap, `402` guard, report/print quotas, SMS sync debit/auto-refund | Depends on `#1176`; zero cross-shop leakage; owner review |
| **W3** | `#1178` | `dist-admin/control/` Vite bundle (`magic-saas` Light+Dark), live Admin UI wiring, authenticated `/control/assets/*`, CSP hardening, `/support/erp`, remove legacy `platform-control-mvp-page.ts` | Depends on `#1176`; Playwright 320–1440px visual review |
| **W4** | `#1179` | Lightweight Owner Tenant Portal UI (`/app/subscription`, `/app/support`), Multi-Shop Switcher/Create/Downgrade UI, strip `/saas/*` from merchant bundle | Depends on `#1177`, `#1178`; Playwright + `rehearse:private-bundles` |
| **W5** | `#1180` | TOTP-protected assisted non-financial Settings & Table Column View edit (hard `403` on all financial/delete routes even for Super Admin) | Depends on `#1178`; independent security review |
| **W6** | `#1181` | Migration `0020_control_saas_ops.sql` & live APIs/UI for 6 secondary Ops modules (Tickets, Announcements, Services, Data Requests, KB, SMS Sender IDs) | Depends on `#1176`, `#1178`; zero mock seeds |
| **W7** | `#1182` | Multi-Staff Admin Auth (`0021_platform_admin_team.sql`) with individual Google + TOTP sessions & SQL last-Super-Admin protection | Depends on `#1181`; human-gated security ADR sign-off |

## 7. Operational & Release Guardrails

- All new routes remain flag-gated (`PLATFORM_SAAS_CONTROL_ENABLED === 'true'`), returning `404` when off.
- Zero remote D1 migrations, zero secret edits, and zero production flag flips occur during code PRs.
- Rollback/roll-forward: `0019` is additive except for the row-preserving rebuild of `platform_shop_feature_grants` and `platform_shop_feature_grant_events`. Always capture a Cloudflare D1 Time Travel bookmark and SQLite export backup before owner-authorized staging/production application.
