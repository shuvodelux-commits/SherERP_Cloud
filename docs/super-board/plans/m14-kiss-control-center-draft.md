# M14 Draft Plan — Unified KISS Tenant Control Center & Tenant Portal (`SherERP_Cloud` + `hisabiq_ui`)

> **Status:** DRAFT for `/grill-me` review (do not start coding until open decisions in Section 8 are locked).
> **Base:** `shuvodelux-commits/SherERP_Cloud` `main@e329a17e` (`146 / 146` active backend `.ts` modules, zero `.js` shims).
> **Reference Source:** `shuvodelux-commits/hisabiq_ui` (PRs `#719`, `#721`, `#725`) + vendored `frontend/hisabiq-ui/src/magic-saas/`.

---

## 1. Objective & KISS Mandate

Replace the fragmented Admin / SaaS UI surfaces with **one** clean, fast, minimalist Tenant Control Center on `admin-hisabiq`, paired with a **single** lightweight Tenant Billing & Support view inside the Owner ERP (`shererp`).

- **Retire / Replace:**
  1. Vanilla SSR `src/ui/platform-control-mvp-page.ts` at `GET /control`.
  2. Prototype seed-only `frontend/hisabiq-ui/src/magic-saas/*` and `frontend/hisabiq-ui/src/saas/*` Admin routes currently bundled inside the Merchant ERP (`frontend/hisabiq-ui/src/App.tsx`).
- **Design Language:** Clean, minimalist white UI modeled after `gemini.google.com` — crisp whitespace, subtle teal accent, rounded buttons/pills, soft-wash active indicators, scrollbar-free horizontal scroll rails on mobile, English primary labels with concise Bangla helper text, minimal shadows.
- **KISS Rule:** Do **not** port `hisabiq_ui`'s 19 standalone SaaS routes, 5 sidebar groups, or 21+ tables. Build only what an active solo operator / small team needs to onboard shops, collect manual bKash/Nagad/Rocket/Bank payments, toggle plans/features, freeze/recover accounts, inspect live shop health, and audit every action.

---

## 2. Hard Architecture & Security Invariants (Non-Negotiable)

1. **Strict Origin & Bundle Separation:**
   - **Admin Control Center (`admin-hisabiq` / `PLATFORM_AUTH_ORIGIN`):** Serves Google+TOTP login at `/` (`frontend/platform-auth/*` unchanged) and the new React Control Center SPA at `/control` built into `dist-admin/`.
   - **Merchant ERP (`shererp` / `dist-owner/hisabiq/`):** Removes `/saas/*` Admin code completely from the merchant bundle; exposes only the Tenant Portal (`/app/subscription`, `/app/support`).
   - **Public Preview (`wrangler.preview.jsonc`) & Demo (`wrangler.demo.jsonc`):** Untouched (DB-free preview invariant preserved).
   - **Frozen Source (`legacy/source/`):** Untouched (`84/84` pinned files).
2. **One Auth Model (No JWT Duplication):**
   - Admin stays on existing Google + TOTP HttpOnly cookie (`__Host-shererp-platform-session`) verified in SQL via `CURRENT_PLATFORM_ADMIN_FROM`.
   - Do **not** port `hisabiq_ui`'s Bearer JWT `aud: 'saas-operator'`, `platform_refresh_tokens`, or `sessionStorage` operator refresh tokens.
3. **One Topology & Key Space (No `TenantDO`, No ULIDs):**
   - Key all new Control D1 tables on UUID `shop_id` referencing `platform_shop_reservations(shop_id)`.
   - Live shop diagnostics query the shop's isolated D1 (`SHOP_POOL_01..09` or `PLATFORM_PILOT_DB`) via existing `resolveVerifiedSupportShopScope` (`src/auth/m03-hosted-support-scope.ts`).
4. **Zero URL Query Strings:**
   - Respect `src/m03-platform-control-center-worker.js:84` and `src/m03-owner-redemption-worker.js` fail-closed `400 Query parameters are unsupported` rule. Every filtered read uses `POST` JSON bodies.
5. **Tightened CSP on `/control`:**
   - Replace `script-src 'unsafe-inline'` in `CONTROL_PAGE_CSP` (`src/m03-platform-control-center-worker.js`) with external hashed Vite assets (`script-src 'self'; style-src 'self'`).
6. **M13 Engineering Rules:**
   - All new backend modules in strict erasable TypeScript (`.ts`) registered in root `tsconfig.json`, zero `.js` shims, passing `npm run typecheck:worker`, `node scripts/audit-m03-run2-acceptance.mjs --check`, `node scripts/port-p0-inventory.mjs --check`, GAS-ban AST audit, and TDD RED → GREEN cycles.

---

## 3. Simplified UI/UX Map (KISS Reduction: 19 Screens → 4 Views + 1 Drawer)

### 3.1 Admin Control Center (`admin-hisabiq` at `/control`)

Compact top bar / slim collapsible left rail (and horizontal scrollbar-free module rail on mobile `390px`) with **only 4 views**:

| View | Label (EN · BN) | Replaces in `hisabiq_ui` | Core User Actions (3-Second Clarity) |
|---|---|---|---|
| **1. `Inbox`** | Inbox · আজকের কাজ | `My Work`, `Payments` queue, `Refunds` queue, `Support Access`, `At-Risk Subs` | Single prioritized action list with filter pills (`All`, `Signups`, `Payments`, `Expiring`). One-click `Approve` / `Reject` for signups and `Verify` / `Reject` for bKash/Nagad/Rocket/Bank TrxID submissions. Empty state when queue is zero. |
| **2. `Shops`** | Shops · ব্যবসা | `Businesses`, `TenantWorkspace` (6 tabs), `Subscriptions`, `Support`, `Tickets` | Single searchable table (`Shop`, `Owner Gmail`, `Plan & Status`, `Users / SMS`, `Quick Action`). Clicking any row opens a **single Shop Slide-Over Drawer** with 4 tight sections:<br>• **Access & Health:** Freeze/Unfreeze, Recover Owner Gmail, Sync Pool D1, Live D1 counts (products, sales, cash sessions).<br>• **Plan & Features:** Change plan, set expiry/grace date, toggle `invoices.premium` (and future entitlements).<br>• **Billing & SMS:** Shop invoices, payment proofs, refund trigger, manual `+/-` SMS credit adjust.<br>• **Support & Log:** 1-click launch Read-Only Support ERP (`/support/erp` 5-min audited grant) + shop-scoped audit entries. |
| **3. `Billing`** | Billing · বিলিং ও প্ল্যান | `Invoices`, `Payments`, `Refunds`, `Plans`, `Add-ons`, `Offers`, `Reports` | Thin 4-KPI summary strip (`Active Shops`, `Pending Verification`, `Collected`, `Net After Refunds`) + 2 sub-tabs:<br>• **Ledger:** Filterable invoices, payments, and refunds (`POST` JSON filter).<br>• **Catalog:** Edit canonical plans (`FREE`, `COUNTER`, `PRO`, `PLUS`), SMS packs (`SMS_500`, `SMS_2000`), add-ons (`REPORTS_PLUS`), and promo codes. |
| **4. `Activity`** | Activity · লগ ও সেটিংস | `Audit Log`, `Platform Settings`, `Team` (deferred) | Unified immutable audit stream (signups, freezes, Gmail recoveries, feature grants, payment approvals, refunds, SMS adjustments, support reads) + compact Settings card (bKash/Nagad/Rocket/Bank payment instructions, default trial days, default grace days). |

### 3.2 Explicitly Cut / Deferred from MVP (Anti-Bloat List)

Do **not** build these until real operational demand justifies them:
- 9-role / 37-permission multi-operator Team RBAC (`platform_staff`, `platform_staff_assignments`, `GLOBAL_ONLY_AREAS`) — single `SUPER_ADMIN` TOTP cookie covers v1.
- Knowledge Base CMS (`knowledge_articles`).
- Announcements broadcast engine (`platform_announcements`).
- Concierge Service Requests (`service_requests`).
- GDPR Data Request queue (`data_requests`).
- Multi-threaded Support Ticket chat (`support_tickets` / `ticket_messages`) — use direct phone/WhatsApp link + optional single admin note field until ticket volume warrants threads.
- SMS Sender ID approval workflow (`sms_sender_requests`).
- Daily usage telemetry & free-tier alert graphs (`hisabiq_ui` PR #725).

### 3.3 Simplified Tenant Portal (`shererp` Owner Worker — `/app/subscription` & `/app/support`)

- **Lifecycle Banner** (shown only when `GRACE`, `PAST_DUE`, or `EXPIRED`): Thin alert strip indicating deadline or Read-Only mode with a `Renew now` link.
- **Tab 1 — `Plan & Billing` (`/app/subscription`):** Current plan card + usage bars (active users / SMS credits), `Renew / Upgrade` (plan + months + optional promo code), `Buy SMS Pack`, `Submit Payment Proof` modal (bKash/Nagad/Rocket/Bank + sender + TrxID), and invoices/payments history table.
- **Tab 2 — `Support & Access` (`/app/support`):** Immutable Support Access Audit History (backed by existing `GET /api/owner/support/audit`), optional Owner consent list (pending Decision #5), and direct WhatsApp/phone support contact card.

---

## 4. Minimal Control D1 Schema (`0019_control_saas_core.sql`)

Reuse all existing onboarding/security tables (`platform_shop_reservations`, `platform_shop_bindings`, `platform_shop_provisioning`, `platform_signup_requests`, `platform_shop_feature_grants`, `platform_shop_feature_grant_events`, `platform_owner_recovery_events`, `m03_local_support_grants`, `m03_local_support_events`).

Add **10 lean tables** (down from 21 in `hisabiq_ui`):

1. `saas_plans` (`id`, `code` UNIQUE, `name`, `price_minor`, `max_users`, `features_json`, `status`, `created_at`) — seeded with `FREE`, `COUNTER`, `PRO`, `PLUS`.
2. `saas_subscriptions` (`shop_id` PK FK → `platform_shop_reservations`, `plan_code`, `status` CHECK `TRIAL|ACTIVE|GRACE|PAST_DUE|EXPIRED|SUSPENDED|CANCELLED`, `starts_at_ms`, `ends_at_ms`, `grace_ends_at_ms`, `expiry_note`, `updated_at_ms`).
3. `saas_addons` (`id`, `code` UNIQUE, `name`, `kind` CHECK `FEATURE|SMS_PACK|USERS`, `price_minor`, `payload_json`, `status`).
4. `saas_offers` (`id`, `code` UNIQUE, `name`, `discount_type`, `discount_value`, `valid_from`, `valid_to`, `max_redemptions`, `redemptions_count`, `status`).
5. `saas_invoices` (`id`, `invoice_number` UNIQUE, `shop_id`, `kind`, `plan_code`, `addon_code`, `offer_code`, `description`, `amount_minor`, `currency`, `status` CHECK `UNPAID|VERIFICATION_PENDING|PAID|VOID|REFUNDED`, `due_date`, `paid_at_ms`, `meta_json`, `created_at_ms`, `updated_at_ms`).
6. `saas_payments` (`id`, `payment_number` UNIQUE, `invoice_id`, `shop_id`, `method` CHECK `BKASH|NAGAD|ROCKET|BANK|MANUAL`, `sender_number`, `trx_id`, `amount_minor`, `reference_note`, `status` CHECK `VERIFICATION_PENDING|APPROVED|REJECTED`, `verified_by_subject`, `verified_at_ms`, `rejection_reason`, `created_at_ms`) + **partial unique index** `UNIQUE(method, trx_id) WHERE status != 'REJECTED'`.
7. `saas_refunds` (`id`, `refund_number` UNIQUE, `payment_id`, `invoice_id`, `shop_id`, `amount_minor`, `method`, `reason`, `status` CHECK `REQUESTED|COMPLETED|REJECTED`, `processed_by_subject`, `processed_at_ms`, `created_at_ms`).
8. `saas_sms_ledger` (`id`, `shop_id`, `delta_credits`, `balance_after`, `kind` CHECK `PURCHASE|GRANT|USAGE|ADJUSTMENT|REFUND`, `reference_id`, `note`, `actor_id`, `created_at_ms`) — append-only; no mutable untracked balances.
9. `saas_platform_settings` (`key` PK, `value_json`, `updated_by_subject`, `updated_at_ms`) — seeded with payment channels, default trial days (`14`), default grace days (`7`).
10. `saas_audit_log` (`id`, `actor_type` CHECK `ADMIN|OWNER|SYSTEM`, `actor_id`, `shop_id`, `action`, `target_type`, `target_id`, `details_json`, `created_at_ms`).

---

## 5. Backend API Surface (Strict `.ts`, Zero Query Strings)

### 5.1 Reused As-Is (`/api/platform/*` on `admin-hisabiq`)
- Auth & Setup: `/api/platform/auth/*`, `/api/platform/wizard/*`, `/api/platform/setup*`
- Signups & Provisioning: `GET /api/platform/signups`, `POST /api/platform/signups/{list,approve,reject}`, `GET /api/platform/shops/list`, `POST /api/platform/shops/bootstrap-pool-db`
- Security & Grants: `POST /api/platform/shops/{freeze,unfreeze,recover-owner,recovery-events,feature-grants/list,feature-grants/set}`
- Support Mode: `POST /api/platform/support/{start,diagnostics,end}`, `GET /support/erp`, `GET /api/platform/support/erp/*`

### 5.2 New Admin Routes (flag-gated by `PLATFORM_SAAS_CONTROL_ENABLED === 'true'`)
- `POST /api/platform/saas/inbox` — aggregated pending signups + pending payments + expiring/grace shops + refund counts.
- `POST /api/platform/saas/shops/list` — searchable/filterable roster joining reservation, provisioning, subscription, SMS balance, and active feature grants.
- `POST /api/platform/saas/shops/detail` — full Shop Drawer payload + live Shop D1 diagnostics via `resolveVerifiedSupportShopScope`.
- `POST /api/platform/saas/subscriptions/update` — change plan, status, expiry/grace dates.
- `POST /api/platform/saas/catalog/list` & `POST /api/platform/saas/catalog/upsert` — plans, add-ons, offers.
- `POST /api/platform/saas/invoices/{list,create}`
- `POST /api/platform/saas/payments/{list,verify}` — atomic CAS claim (`WHERE status = 'VERIFICATION_PENDING'`), duplicate TrxID `409`, atomic activation (subscription / SMS credit ledger / feature grant / offer redemption counter).
- `POST /api/platform/saas/refunds/{list,create,process}` — atomic cumulative refund cap check against approved payment amount.
- `POST /api/platform/saas/sms/{ledger,adjust}` — append-only delta with non-negative balance guard.
- `GET /api/platform/saas/reports/summary`
- `POST /api/platform/saas/audit/list` — unified immutable log (with optional `shopId` filter).
- `GET /api/platform/saas/settings` & `POST /api/platform/saas/settings/update`

### 5.3 New Owner Portal Routes (`/api/owner/portal/*` on `shererp`)
Mounted once in `src/m03-owner-redemption-worker.js` (automatically inherited by `src/m03-owner-multi-shop-worker.js`; explicitly added to `OWNER_ONLY_PREFIXES` in `src/auth/m04-staff-rbac-policy.ts`):
- `GET /api/owner/portal/subscription` — active plan, status, grace/expiry, SMS balance, invoices, payments, catalog, payment channel instructions.
- `POST /api/owner/portal/invoices` — Owner-only create renewal/upgrade/SMS/add-on invoice (+ offer code validation).
- `POST /api/owner/portal/payments` — Owner-only submit manual payment proof (atomic invoice CAS `UNPAID → VERIFICATION_PENDING`, duplicate TrxID `409`).
- *(Reused)* `GET /api/owner/support/audit` — immutable Support Access audit log.

---

## 6. Build & Asset Wiring (`dist-admin/` vs. `dist-owner/`)

- Add `scripts/build-admin-frontend.mjs` producing `dist-admin/`:
  - Copies `frontend/platform-auth/{index.html,platform-auth.css,platform-auth.js}` verbatim to `dist-admin/` (zero regression to `/` TOTP login).
  - Builds a dedicated Admin Vite entrypoint (`frontend/admin-control/index.html` + React 18/Tailwind/Radix primitives reusing shared components) into `dist-admin/control/` with hashed external JS/CSS assets (`base: '/control/'`).
- Update `scripts/build-admin-control-deploy.mjs` to point `ASSETS.directory` to `../dist-admin` while keeping `keep_vars: true`, bundled `SHOP_BOOTSTRAP_MIGRATION_SQL`, and `PORT-00` checks intact.
- Serve `/control` assets through `src/m03-platform-control-center-worker.js` strictly gated behind an active Super Admin TOTP cookie (`302` → `/` when signed out) with `script-src 'self'; style-src 'self'`.
- Remove `/saas/*` routes and dead `magic-saas` / `src/saas` Admin code from `frontend/hisabiq-ui/src/App.tsx` (after `dist-admin/` cutover).

---

## 7. Incremental Delivery Waves (Strict RED → GREEN TDD + CI Gates)

| Wave | Branch / PR Scope | Primary Gate |
|---|---|---|
| **M14-W1** | `0019_control_saas_core.sql` + `src/db/m14-saas-{validation,audit,commerce}.ts` + `src/modules/m14-platform-saas-commerce-routes.ts` mounted behind `PLATFORM_SAAS_CONTROL_ENABLED` | Unit + Workerd D1 atomic CAS / refund cap / duplicate TrxID / `tsc --noEmit` / Run 2 D1 audit |
| **M14-W2** | `src/db/m14-tenant-portal.ts` + `src/modules/m14-owner-portal-routes.ts` + `EXPIRED`/past-grace write guard (`402 SUBSCRIPTION_EXPIRED`, portal writable) + explicit `'/api/owner/portal'` in `OWNER_ONLY_PREFIXES` | Workerd D1 Owner-only portal tests + staff denial + single- & multi-shop lifecycle enforcement tests |
| **M14-W3** | `frontend/admin-control/` (4 KISS views + Shop Drawer) + `scripts/build-admin-frontend.mjs` + `dist-admin/` wiring on `admin-hisabiq` + CSP hardening + legacy `/control` SSR removal | Vite build + offline decoder tests + GitHub Actions Playwright `1440px` / `390px` screenshot QA |
| **M14-W4** | `frontend/hisabiq-ui/` Tenant Portal (`SubscriptionLifecycleBanner`, `/app/subscription`, `/app/support`) + remove dead `/saas/*` Admin routes from merchant bundle | Vite build + offline contract tests + Playwright `1440px` / `390px` screenshot QA + `rehearse:private-bundles` |

---

## 8. Open Decisions for `/grill-me` to Tighten

Please challenge and lock every decision below before starting `M14-W1`:

1. **Legacy `/control` Cutover:** Hard-replace `src/ui/platform-control-mvp-page.ts` in M14-W3, or keep it behind a rollback flag (`ADMIN_LEGACY_CONTROL_UI=true`) for 1 release cycle?
2. **Existing Shops Backfill:** When `0019_control_saas_core.sql` runs on existing Control D1, should already-approved shops in `platform_shop_reservations` default to `ACTIVE` (no expiry) or `TRIAL` (14 days)?
3. **Single Source of Truth for Feature Grants:** Merge existing `platform_shop_feature_grants` (`invoices.premium`) into the new `saas_subscriptions` / entitlements view, or keep `platform_shop_feature_grants` as the authoritative table and only add `saas_subscriptions` for plan/expiry?
4. **EXPIRED / Past-Grace Write Enforcement:** Should `402 SUBSCRIPTION_EXPIRED` block *all* Owner Worker mutations immediately, or carve out safe exceptions (e.g., `POST /api/owner/cash-session/close`, logout, R2 backup download, offline outbox read/export)?
5. **Support Access Consent Model (KISS v1):** Is direct Super Admin 5-min Read-Only launch + immutable Owner Audit Log (`GET /api/owner/support/audit`) enough for v1, or do you require Owner-clicked `PENDING → APPROVED` consent before Support can read a shop's D1?
6. **Admin Bundle Code Reuse vs. Duplication:** Place the Admin Control Center inside `frontend/admin-control/` (importing shared UI primitives via Vite alias) or add a second Vite build entry inside `frontend/hisabiq-ui/` (`vite.admin.config.ts`) so zero UI components or `node_modules` are duplicated?
7. **Shop D1 SMS Credit Sync (`main@e329a17e` verified):**
   - **Verified codebase facts:** Zero SMS credit/balance tracking exists today across `src/db/m09-owner-sms.ts`, `src/modules/m09-owner-sms-routes.ts`, `src/notifications/sms-provider.ts`, or `0037_owner_sms_logs.sql`. Shop D1 stores only non-secret config (`settings` key `HisabIQ SMS Config v1`) and per-shop outbox rows (`owner_sms_logs`, which Owner-only `clearOwnerSmsLogs` soft-clears via `is_cleared = 1` — so never meter from Shop D1 logs). Segment counting already exists via `countOwnerSmsSegments()` (`GSM-7` 160/153 vs Bangla `UCS-2` 70/67, clamped `1..20`). Only `mode === 'gateway'` with `gateway.configured === true` invokes `sendBangladeshSmsMessage()` using shared global Worker secrets (`SMS_PROVIDER`, `SMS_API_KEY`, `SMS_SENDER_ID`, optional SSRF-guarded `SMS_API_URL`), currently braked only by `OWNER_SMS_LIMITER` (`20 req/60s`). `operationId` is currently optional (`null` when omitted) in `validateOwnerSmsRequestFields()`.
   - **Evidence-backed default to confirm:** Defer synchronous credit debiting while `SMS_PROVIDER=disabled` (rely on `OWNER_SMS_LIMITER` + manual `CONTROL_DB.saas_sms_ledger`). When live gateway SMS activates, require `operationId` on `mode === 'gateway'`, ignore `phone`/`copy`/`queue`, price by `countOwnerSmsSegments()`, and enforce **Reserve (`operationId`, segments) → Send → Commit / Compensating Refund** against `CONTROL_DB.saas_sms_ledger` so concurrent sends cannot race past `0` and `502`/`SMS_SEND_FAILED` never burns credits.
8. **Static Asset Auth on `/control/assets/*`:** Should hashed Vite JS/CSS bundles under `/control/assets/*` require the Super Admin cookie (maximum privacy, slightly slower cache edge case) or stay public static assets while `/control` HTML + all `/api/platform/*` APIs enforce the cookie?
9. **Payment Proof Race & Re-submission:** Confirm `UNIQUE(method, trx_id) WHERE status != 'REJECTED'` plus allowing an Owner to re-submit a corrected TrxID after rejection (invoice flips back `VERIFICATION_PENDING → UNPAID`).
10. **Theme & Dark Mode:** Ship light-only minimalist white UI (`gemini.google.com` style) for KISS v1, or include dark mode toggle from day 1?
11. **Multi-Shop Owner Route Mounting (`main@e329a17e` verified):**
    - **Verified codebase facts:** `src/m03-owner-multi-shop-worker.js` is a pure composing wrapper (selected by `scripts/build-shop-user-deploy.mjs` when `poolBindings.length > 0`) with zero business routes mounted directly inside it; it intercepts only `/api/owner/auth/{challenge,login,logout}`, `/api/owner/staff/{login,activate}`, and the post-response write-grant hook on `/api/owner/quick-login`, then delegates every other request to `ownerRedemptionWorker.fetch(forwardRequest, scopedEnv || env, ctx)`. `withScopedShop(env, row, shopDb)` preserves `env.CONTROL_DB` untouched while scoping `PLATFORM_PILOT_DB`, `PLATFORM_PILOT_SHOP_ID`, `PLATFORM_PILOT_D1_ID`, and `PLATFORM_PILOT_MARKER` to the authenticated shop (`resolveSessionScopedEnv` for Owner cookie; `resolveStaffShopScopedEnv` requiring `a.enabled IS NULL OR a.enabled = 1` for Staff cookies).
    - **Evidence-backed default to confirm:** Mount `/api/owner/portal/*` and the `EXPIRED` write-block middleware once in `src/m03-owner-redemption-worker.js` (covers single-shop and multi-shop workers automatically with zero duplication). Keep `platform_shop_owner_access.enabled = 1` for `EXPIRED` (reserve `enabled = 0` strictly for `SUSPENDED`/frozen) so expired Owners can still log in via Google/Quick-PIN and renew via `/api/owner/portal/*` and Staff read-only sessions are not prematurely ejected. Explicitly add `'/api/owner/portal'` to `OWNER_ONLY_PREFIXES` in `src/auth/m04-staff-rbac-policy.ts` alongside its existing fail-closed default.
12. **Deletion Scope in `frontend/hisabiq-ui/`:** Confirm whether `frontend/hisabiq-ui/src/magic-saas/*` and `frontend/hisabiq-ui/src/saas/*` should be deleted outright once `dist-admin/` + Tenant Portal ship, or archived to a branch/tag first.
